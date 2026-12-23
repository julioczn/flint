// Finds what other API clients keep on this computer, reads picked files and
// folders, and Postman's API. Only reads: nothing of theirs is ever written.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { FILE_TYPES, fromFile, fromFolder, insomnia, join, yaak } from '../../shared/import.mts'
import type { Imported, SourceFile } from '../../shared/import.mts'
import { newId } from '../../shared/model.mts'
import type { ImportItem, ImportResult, ImportSource } from '../../shared/bridge.mts'
import { t } from '../../shared/i18n.mts'
import { fromFiles, OURS } from './files.cts'
import type { Files } from './files.cts'
import type { Store } from './store.cts'

const MAX_FILE = 64 * 1024 * 1024
const MAX_FILES = 5000
const POSTMAN = () => (process.env.FLINT_POSTMAN_API || 'https://api.getpostman.com').replace(/\/+$/, '')
const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory() } catch { return false } }
const readJson = (p: string): any => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }

/** The importable files below a folder. */
function walk(root: string, depth = 8): SourceFile[] {
  const out: SourceFile[] = []
  const visit = (dir: string, left: number) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (left && !e.name.startsWith('.') && e.name !== 'node_modules') try { visit(p, left - 1) } catch {} continue }
      if (!e.isFile() || !FILE_TYPES.includes(e.name.split('.').pop()!.toLowerCase())) continue
      if (fs.statSync(p).size > MAX_FILE) continue
      if (out.length >= MAX_FILES) throw new Error(t('Pasta grande demais. Escolha só a pasta da collection.'))
      out.push({ path: path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') })
    }
  }
  visit(root, depth)
  return out
}

/** Insomnia's NeDB files: one JSON per line, the last one of each id wins. */
function insomniaData(dir: string): Imported {
  const all: any[] = []
  for (const type of ['Workspace', 'RequestGroup', 'Request', 'GrpcRequest', 'WebSocketRequest', 'WebSocketPayload', 'SocketIORequest', 'SocketIOPayload', 'Environment', 'ProtoFile']) {
    const docs = new Map<string, any>()
    let text = ''
    try { text = fs.readFileSync(path.join(dir, `insomnia.${type}.db`), 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      let d: any
      try { d = JSON.parse(line) } catch { continue }
      if (d.$$deleted) docs.delete(d._id)
      else if (d._id) docs.set(d._id, { ...d, type })
    }
    all.push(...docs.values())
  }
  return insomnia(all)
}

/** A folder of Flint's own (exported, or a clone of the synced repository), as new items. */
function flintFolder(dir: string): Imported {
  const files: Files = {}
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const p = path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')
    if (e.isFile() && OURS.test(p)) files[p] = fs.readFileSync(path.join(dir, p), 'utf8')
  }
  const d = fromFiles(files)
  const ids = new Map(d.collections.map((c) => [c.id, newId()]))
  return {
    collections: d.collections.map((c) => ({ ...c, id: ids.get(c.id)! })), requests: d.requests.map((r) => ({ ...r, id: newId(), collection: ids.get(r.collection)! })),
    environments: d.environments.map((e) => ({ ...e, id: newId() })), protos: d.protos, notes: [],
  }
}

/** Bruno keeps the collections in folders of the user's; its preferences say which. */
function brunoData(dir: string): Imported {
  const prefs = readJson(path.join(dir, 'preferences.json')) || {}
  const folders = new Set<string>(prefs.lastOpenedCollections || [])
  const spaces = [...(prefs.workspaces?.lastOpenedWorkspaces || []), prefs.preferences?.general?.defaultWorkspacePath, ...fs.readdirSync(dir).filter((n) => /^default-workspace(-\d+)?$/.test(n)).map((n) => path.join(dir, n))]
  for (const w of new Set(spaces.filter((x) => typeof x === 'string' && x))) {
    try {
      for (const c of parseYaml(fs.readFileSync(path.join(w, 'workspace.yml'), 'utf8'))?.collections || []) if (c?.path) folders.add(path.resolve(w, c.path))
    } catch {}
  }
  return join([...folders].map((f) => path.normalize(f)).filter((f) => ['bruno.json', 'opencollection.yml'].some((n) => fs.existsSync(path.join(f, n)))).map((f) => fromFolder(walk(f), path.basename(f))))
}

/** Yaak's SQLite database, read from a copy: the app may be using it. */
function yaakData(dir: string): Imported {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-import-'))
  try {
    for (const f of ['db.sqlite', 'db.sqlite-wal']) if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(tmp, f))
    const db = new DatabaseSync(path.join(tmp, 'db.sqlite'))
    try {
      const table = (name: string): any[] => {
        if (!db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(name)) return []
        return db.prepare(`select * from ${name}`).all().map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => {
          const key = k.replace(/_(\w)/g, (_m, c: string) => c.toUpperCase())
          if (['authentication', 'body', 'headers', 'metadata', 'urlParameters', 'variables'].includes(key)) try { return [key, JSON.parse(String(v))] } catch { return [key, null] }
          return [key, key === 'base' ? !!v : v]
        })))
      }
      return yaak({ workspaces: table('workspaces'), environments: table('environments'), folders: table('folders'), httpRequests: table('http_requests'), grpcRequests: table('grpc_requests'), websocketRequests: table('websocket_requests') })
    } finally { db.close() }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
}

interface Pending { name: string; load: () => Promise<Imported> | Imported }

export class Importer {
  declare store: Store
  /** What the window was offered, until it chooses. */
  declare pending: Map<string, Pending>
  constructor(store: Store) {
    this.store = store
    this.pending = new Map()
  }

  private offer(name: string, requests: number | null, environments: number, load: Pending['load']): ImportItem {
    const id = newId()
    this.pending.set(id, { name, load })
    const { collections, environments: envs } = this.store.doc
    return { id, name, requests, environments, exists: (requests === null || requests > 0 ? collections : envs).some((x) => x.name === name) }
  }
  private source(app: string, detail: string, d: Imported): ImportSource {
    const items = d.collections.map((c) => {
      const requests = d.requests.filter((r) => r.collection === c.id)
      const part: Imported = { collections: [c], requests, environments: d.environments.filter((e) => e.of === c.id), protos: requests.some((r) => r.proto) ? d.protos : [], notes: d.notes.filter((n) => n.of === c.id) }
      return { part, n: requests.length }
    }).filter((x) => x.n).map(({ part, n }) => this.offer(part.collections[0].name, n, part.environments.length, () => part))
    const alone = d.environments.filter((e) => !e.of).map((e) => this.offer(e.name, 0, 1, () => ({ collections: [], requests: [], environments: [e], protos: [], notes: [] })))
    return { app, detail, items: [...items, ...alone] }
  }

  /** appData: ~/Library/Application Support, %APPDATA% or ~/.config. */
  apps(appData: string, home = os.homedir()): ImportSource[] {
    this.pending.clear()
    const out: ImportSource[] = []
    const add = (app: string, dir: string, read: (dir: string) => Imported) => {
      if (!isDir(dir)) return
      try {
        const s = this.source(app, dir.replace(home, '~'), read(dir))
        if (s.items.length) out.push(s)
      } catch (e) {
        out.push({ app, detail: dir.replace(home, '~'), items: [], error: e.message })
      }
    }
    for (const name of ['Insomnia', 'Insomnium']) add(name, path.join(appData, name), insomniaData)
    add('Bruno', path.join(appData, 'bruno'), brunoData)
    add('Yaak', path.join(process.platform === 'linux' ? process.env.XDG_DATA_HOME || path.join(home, '.local/share') : appData, 'app.yaak.desktop'), yaakData)
    for (const [editor, dir] of [['VS Code', 'Code'], ['VS Code Insiders', 'Code - Insiders'], ['VSCodium', 'VSCodium'], ['Cursor', 'Cursor'], ['Windsurf', 'Windsurf']]) {
      add(`Thunder Client (${editor})`, path.join(appData, dir, 'User', 'globalStorage', 'rangav.vscode-thunder-client'), (d) => fromFolder(walk(d), 'Thunder Client'))
    }
    if (isDir(path.join(appData, 'Postman'))) out.push({ app: 'Postman', detail: '', items: [], account: true })
    return out
  }

  files(paths: string[]): ImportSource | null {
    if (!paths.length) return null
    this.pending.clear()
    const list = paths.map((p) => {
      if (fs.statSync(p).size > MAX_FILE) throw new Error(t('{file} é grande demais para importar', { file: path.basename(p) }))
      const text = fs.readFileSync(p, 'utf8')
      const name = path.basename(p)
      const d = name === 'flint.yml' ? flintFolder(path.dirname(p)) : /^(bruno\.json|opencollection\.yml|thunder\w+\.json|thunderclient\.json)$/.test(name) ? fromFolder(walk(path.dirname(p)), path.basename(path.dirname(p))) : fromFile({ path: name, text })
      if (!d) throw new Error(t('Não reconheci {file}. Veja a lista de formatos.', { file: name }))
      return d
    })
    return this.checked(this.source(paths.length > 1 ? t('{n} arquivo|{n} arquivos', { n: paths.length }) : path.basename(paths[0]), '', join(list)))
  }
  folder(dir: string): ImportSource {
    this.pending.clear()
    return this.checked(this.source(path.basename(dir), dir.replace(os.homedir(), '~'), fs.existsSync(path.join(dir, 'flint.yml')) ? flintFolder(dir) : fromFolder(walk(dir), path.basename(dir))))
  }
  private checked(s: ImportSource): ImportSource {
    if (!s.items.length) throw new Error(t('Não encontrei requisições nem ambientes em {file}', { file: s.app }))
    return s
  }

  /** The key is used for this import and never saved. */
  async postman(key: string): Promise<ImportSource> {
    this.pending.clear()
    const get = async (p: string): Promise<any> => {
      let r: Response
      try {
        r = await fetch(POSTMAN() + p, { headers: { 'X-Api-Key': key.trim() }, signal: AbortSignal.timeout(60000) })
      } catch { throw new Error(t('Não consegui falar com o Postman. Confira a conexão.')) }
      if (r.status === 401) throw new Error(t('O Postman recusou a chave. Confira se copiou inteira.'))
      if (r.status === 429) throw new Error(t('O Postman limitou as chamadas desta chave. Tente mais tarde.'))
      if (!r.ok) throw new Error(t('O Postman respondeu com o erro {status}', { status: String(r.status) }))
      return r.json()
    }
    const [c, e] = await Promise.all([get('/collections'), get('/environments')])
    const load = (kind: string, uid: string, name: string) => async () => {
      const d = fromFile({ path: name, text: JSON.stringify(await get(`/${kind}/${encodeURIComponent(uid)}`)) })
      if (!d) throw new Error(t('Não consegui ler {file} do Postman', { file: name }))
      return d
    }
    const items = [
      ...(c.collections || []).map((x: any) => this.offer(String(x.name), null, 0, load('collections', x.uid || x.id, x.name))),
      ...(e.environments || []).map((x: any) => this.offer(String(x.name), 0, 1, load('environments', x.uid || x.id, x.name))),
    ]
    return this.checked({ app: 'Postman', detail: '', items })
  }

  /** All or nothing: a failed download imports none of them. */
  async add(ids: string[]): Promise<ImportResult> {
    const chosen = ids.map((id) => this.pending.get(id)).filter((p) => !!p)
    const parts: Imported[] = []
    for (let i = 0; i < chosen.length; i += 5) parts.push(...(await Promise.all(chosen.slice(i, i + 5).map((p) => p.load()))))
    const all = join(parts)
    all.protos = [...new Map(all.protos.map((p) => [p.id, p])).values()]
    for (const id of ids) this.pending.delete(id)
    if (all.collections.length || all.environments.length) this.store.importAll(all)
    // The first imported request is opened next: its variables should have values.
    const env = all.environments.find((e) => e.of && e.of === all.requests[0]?.collection)
    if (env) this.store.setActiveEnv(env.id)
    return { requests: all.requests.length, environments: all.environments.length, first: all.requests[0]?.id || null, notes: all.notes.map((n) => n.text) }
  }
}
