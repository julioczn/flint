// Main process: the window, the workspace, the network and the agents.
import path from 'node:path'
import fs from 'node:fs'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, shell } from 'electron'
import { Store } from './lib/store.cts'
import { History } from './lib/history.cts'
import { Importer } from './lib/import.cts'
import { prepare, Runner } from './net/run.cts'
import { WsSessions } from './net/ws.cts'
import { IoSessions } from './net/socketio.cts'
import { AiHub } from './ai/hub.cts'
import type { AiSettingsPatch, Decision } from './ai/hub.cts'
import { McpHost } from './ai/mcp.cts'
import { Assistant } from './ai/assistant.cts'
import type { ModelsQuery } from './ai/assistant.cts'
import { GitHubSync } from './github-sync.cts'
import { cleanRequest } from '../shared/model.mts'
import { toCurl } from '../shared/importers.mts'
import { FILE_TYPES } from '../shared/import.mts'
import type { Sent } from '../shared/bridge.mts'
import { t } from '../shared/i18n.mts'

const isDev = !!process.env.VITE_DEV_SERVER_URL
// Separate profile for tests and development.
if (process.env.FLINT_PROFILE_DIR) app.setPath('userData', process.env.FLINT_PROFILE_DIR)
if (!app.requestSingleInstanceLock()) app.quit()

function broadcast(event: string, payload?: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('event', event, payload)
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 560,
    backgroundColor: '#0a0a0a', title: 'Flint', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (isDev) win.loadURL(process.env.VITE_DEV_SERVER_URL!)
  else win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'))
}

// An approval needs a window: bring one up.
function windowForApproval(): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return createWindow() // it loads the pending approvals itself
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (process.platform === 'darwin') app.dock?.bounce('critical')
  else win.flashFrame(true)
}

function setup(): void {
  const userData = app.getPath('userData')
  fs.mkdirSync(userData, { recursive: true })
  const store = new Store(userData, safeStorage)
  const history = new History(userData)
  const importer = new Importer(store)
  const runner = new Runner(store)
  const ws = new WsSessions((e) => broadcast('ws', e))
  const io = new IoSessions((e) => broadcast('ws', e))
  const sync = new GitHubSync(userData, store, safeStorage)
  const hub = new AiHub({ userData, safe: safeStorage, store, runner, history })
  const mcp = new McpHost(hub, app.getVersion())
  const assistant = new Assistant(hub)
  const running = new Map<string, AbortController>()

  store.on('changed', ({ state }) => broadcast('workspace', state))
  history.on('add', (entry, result) => broadcast('run', { entry, result }))
  sync.on('state', (s) => broadcast('github', s))
  hub.on('approval', (r) => { broadcast('ai:approval', r); windowForApproval() })
  hub.on('approvalDone', (d) => broadcast('ai:approvalDone', d))
  hub.on('activity', (e) => broadcast('ai:activity', e))
  hub.on('mcp', (s) => broadcast('ai:mcp', s))

  const aiState = () => ({ settings: hub.publicSettings(), mcp: mcp.status() })
  const applyMcp = async () => {
    const { enabled, port, token } = hub.data.mcp
    if (enabled) await mcp.start({ port, token })
    else await mcp.stop()
  }
  const win = () => BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
  const pick = async (filters?: Electron.FileFilter[], multi = false) => {
    const r = await dialog.showOpenDialog(win(), { properties: ['openFile', ...(multi ? (['multiSelections'] as const) : [])], filters })
    return r.canceled ? [] : r.filePaths
  }

  const handlers: Record<string, (a: any) => unknown> = {
    'workspace': () => store.state(),
    'request.save': (r) => store.saveRequest(r),
    'request.delete': (ids: string[]) => store.deleteRequests(ids),
    'collection.save': (c) => store.saveCollection(c),
    'collection.delete': (id: string) => store.deleteCollection(id),
    'env.save': (e) => store.saveEnv(e),
    'env.delete': (id: string) => store.deleteEnv(id),
    'env.activate': (id: string | null) => store.setActiveEnv(id),
    'proto.delete': (id: string) => store.deleteProto(id),
    'proto.add': async () => {
      const files = await pick([{ name: 'Protocol Buffers', extensions: ['proto'] }], true)
      if (!files.length) return []
      // Keep the folders below what the files have in common: imports use them.
      let root = path.dirname(files[0])
      while (!files.every((f) => f.startsWith(root + path.sep))) root = path.dirname(root)
      return files.map((f) => store.saveProto({ id: path.relative(root, f).split(path.sep).join('/').replace(/ /g, '_'), text: fs.readFileSync(f, 'utf8') }).id)
    },

    'send': async ({ runId, request }: { runId: string; request: unknown }) => {
      const req = cleanRequest(request)
      const p = prepare(store, req)
      store.trust(p.origin)
      const ac = new AbortController()
      running.set(runId, ac)
      try {
        const r = await runner.run(p, { runId, source: t('Você'), signal: ac.signal, onChunk: (text) => broadcast('chunk', { runId, text }) })
        history.add(req, r)
        return r
      } finally {
        running.delete(runId)
      }
    },
    'cancel': (runId: string) => running.get(runId)?.abort(),
    'ws.connect': (request) => {
      const p = prepare(store, cleanRequest(request))
      store.trust(p.origin)
      if (p.req.kind === 'socketio') {
        ws.close(p.req.id)
        io.connect(p.req.id, runner.ioTarget(p))
      } else {
        io.close(p.req.id)
        ws.connect(p.req.id, runner.wsTarget(p))
      }
    },
    'ws.send': (request) => {
      const p = prepare(store, cleanRequest(request))
      if (p.req.kind === 'socketio') io.send(p.req.id, runner.ioMessage(p))
      else ws.send(p.req.id, p.body)
    },
    'ws.close': (id: string) => { ws.close(id); io.close(id) },
    'graphql.schema': (request) => {
      const p = prepare(store, { ...cleanRequest(request), query: '', variables: '' })
      return runner.graphqlSchema(p)
    },
    'grpc.methods': (request) => runner.grpcMethods(prepare(store, { ...cleanRequest(request), body: '' })),
    'response.save': async ({ runId, name }: { runId: string; name: string }) => {
      const body = runner.bodies.get(runId)
      if (!body) throw new Error(t('Esta resposta não está mais na memória. Envie de novo.'))
      const r = await dialog.showSaveDialog(win(), { defaultPath: path.join(app.getPath('downloads'), path.basename(name)) })
      if (r.canceled || !r.filePath) return null
      fs.writeFileSync(r.filePath, body)
      return r.filePath
    },
    'curl': (request) => {
      const p = prepare(store, cleanRequest(request))
      if (['grpc', 'ws', 'socketio'].includes(p.req.kind)) throw new Error(t('cURL só serve para requisições HTTP'))
      return toCurl({ method: p.method, url: p.url, headers: p.headers, body: p.body, fields: p.fields } satisfies Sent)
    },
    'pickFile': async () => (await pick())[0] || null,
    'import.apps': () => importer.apps(app.getPath('appData')),
    'import.files': async () => importer.files(await pick([{ name: t('Collections e APIs'), extensions: FILE_TYPES }], true)),
    'import.folder': async () => {
      const r = await dialog.showOpenDialog(win(), { properties: ['openDirectory'] })
      return r.canceled ? null : importer.folder(r.filePaths[0])
    },
    'import.postman': (key: string) => importer.postman(key),
    'import.add': (ids: string[]) => importer.add(ids),
    'open': (url: string) => { if (/^https:\/\//.test(url)) return shell.openExternal(url) },

    'history': () => history.entries,
    'history.result': (id: string) => history.results.get(id) || null,
    'history.last': (requestId: string) => history.last(requestId) || null,
    'history.clear': () => history.clear(),

    'github': () => sync.state(),
    'github.gh': () => sync.useGh(),
    'github.token': (token: string) => sync.useToken(token),
    'github.logout': () => sync.logout(),
    'github.repos': () => sync.repos(),
    'github.create': (name: string) => sync.createRepo(name),
    'github.link': ({ repo, dir }: { repo: string; dir: string }) => sync.link(repo, dir),
    'github.unlink': () => sync.unlink(),
    'github.auto': (on: boolean) => sync.setAuto(on),
    'github.sync': () => sync.sync(),

    'ai': () => ({ ...aiState(), approvals: hub.pendingApprovals(), activity: hub.activity }),
    'ai.update': async (patch: AiSettingsPatch) => {
      const before = JSON.stringify(hub.data.mcp)
      hub.update(patch)
      if (JSON.stringify(hub.data.mcp) !== before) await applyMcp()
      return aiState()
    },
    'ai.open': (id: string | null) => { hub.openId = id },
    'ai.decide': ({ id, ...d }: { id: string } & Decision) => hub.decide(id, d),
    'ai.test': () => assistant.test(),
    'ai.models': (q: ModelsQuery) => assistant.models(q),
    'ai.send': async ({ convId, text }: { convId: string; text: string }) =>
      assistant.send(convId, { text, context: await hub.context() }, (ev) => broadcast('ai:chat', { convId, ...ev })),
    'ai.stop': (id: string) => assistant.stop(id),
    'ai.reset': (id: string) => assistant.reset(id),
  }

  ipcMain.handle('call', async (_e, name: string, args: unknown) => {
    try {
      if (!Object.hasOwn(handlers, name)) throw new Error(`unknown call: ${name}`)
      return { value: await handlers[name](args) }
    } catch (e) {
      return { error: e.message || String(e) }
    }
  })

  sync.start()
  applyMcp().catch((e) => console.error('[main] MCP server', e))
  app.on('before-quit', () => {
    history.flush()
    ws.closeAll()
    io.closeAll()
    mcp.stop().catch(() => {})
  })
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark'
  if (process.platform === 'darwin') {
    // Without an app menu Cmd+C/V/X/A/Z and Cmd+Q stop working.
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, ...(isDev ? [{ role: 'viewMenu' as const }] : [])]))
  } else if (!isDev) Menu.setApplicationMenu(null)
  setup()
  createWindow()
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow() })
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w) { w.restore(); w.focus() } else createWindow()
  })
})

// On macOS the app stays open, so agents can keep using it.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
