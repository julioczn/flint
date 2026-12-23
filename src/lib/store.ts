// The window's state. The main process owns the workspace; this mirrors it and
// holds the one open request, whose edits save themselves.
import { computed, reactive, watch } from 'vue'
import { clone, effectiveAuth, emptyDoc, newRequest } from '../../shared/model.mts'
import type { Doc, Req, Variable } from '../../shared/model.mts'
import type { GitHubState, HistoryEntry, RunResult, WorkspaceState, WsEvent } from '../../shared/bridge.mts'
import { t } from '../../shared/i18n.mts'

export { t }
export const bridge = window.flint
/** Arguments go as plain copies: Vue's reactive objects can't cross to the main process. */
export const call: typeof bridge.call = (name, args) => bridge.call(name, args === undefined ? undefined : clone(args))
export const isMac = bridge.platform === 'darwin'
export const mod = isMac ? '⌘' : 'Ctrl+'

interface Toast { id: number; text: string; kind: 'info' | 'success' | 'error'; action?: { label: string; run: () => void } }
export type Dialog = null | { type: 'env'; focus?: string } | { type: 'github' } | { type: 'import' } | { type: 'network'; tab?: string } | { type: 'run'; collection: string; folder: string } | { type: 'collection'; id: string } | { type: 'shortcuts' }

export const store = reactive({
  doc: emptyDoc() as Doc,
  activeEnv: null as string | null,
  /** The open request: a draft of the saved one. */
  req: null as Req | null,
  /** Being sent now. */
  running: null as { runId: string; requestId: string; live: string; at: number } | null,
  result: null as RunResult | null,
  history: [] as HistoryEntry[],
  /** WebSocket log and state by request. */
  ws: {} as Record<string, { state: 'closed' | 'opening' | 'open'; log: WsEvent[] }>,
  github: null as GitHubState | null,
  panel: 'collections' as 'collections' | 'history' | null,
  dialog: null as Dialog,
  search: false,
  /** Request whose name is being edited in the sidebar. */
  renaming: null as string | null,
  toasts: [] as Toast[],
  back: [] as string[],
  forward: [] as string[],
})

export const activeEnv = computed(() => store.doc.environments.find((e) => e.id === store.activeEnv) || null)
export const vars = computed<Variable[]>(() => activeEnv.value?.vars || [])
export const inheritedAuth = computed(() => (store.req ? effectiveAuth({ ...store.req, auth: { type: 'inherit' } }, store.doc.collections.find((c) => c.id === store.req!.collection)) : { type: 'none' as const }))

let seq = 0
export function toast(text: string, kind: Toast['kind'] = 'info', ms = kind === 'error' ? 7000 : 2600, action?: Toast['action']) {
  const id = ++seq
  const close = () => { store.toasts = store.toasts.filter((x) => x.id !== id) }
  store.toasts.push({ id, text, kind, ...(action && { action: { label: action.label, run: () => { close(); action.run() } } }) })
  setTimeout(close, ms)
}
/** Runs a call and shows its error. */
export async function attempt<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p
  } catch (e) {
    toast(e.message, 'error')
  }
}
export const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast(t('Copiado'), 'info', 1400))

// --- the open request -------------------------------------------------------------

let savedText = '' // the open request as the main process has it
let saving = 0
let timer: ReturnType<typeof setTimeout> | undefined

export async function flush() {
  clearTimeout(timer)
  if (!store.req) return
  const text = JSON.stringify(store.req)
  if (text === savedText) return
  savedText = text
  saving++
  await attempt(call('request.save', JSON.parse(text)))
  saving--
}
watch(() => store.req && JSON.stringify(store.req), (text) => {
  clearTimeout(timer)
  if (text && text !== savedText) timer = setTimeout(flush, 300)
})
window.addEventListener('beforeunload', () => { flush() })

function show(r: Req | null) {
  savedText = r ? JSON.stringify(r) : ''
  store.req = r ? clone(r) : null
  localStorage.setItem('open', r?.id || '')
  call('ai.open', r?.id || null)
}

export async function openRequest(id: string, { result, nav }: { result?: string; nav?: boolean } = {}) {
  await flush()
  const r = store.doc.requests.find((x) => x.id === id)
  if (!r) return
  if (!nav && store.req && store.req.id !== id) {
    store.back = [...store.back.slice(-49), store.req.id]
    store.forward = []
  }
  if (store.req?.id !== id) show(r)
  const res = await (result ? call<RunResult | null>('history.result', result) : call<RunResult | null>('history.last', id))
  if (store.req?.id === id) store.result = res
}
export function go(dir: 'back' | 'forward') {
  const from = store[dir]
  let id: string | undefined
  while ((id = from.pop()) && !store.doc.requests.some((r) => r.id === id));
  if (!id) return
  if (store.req) store[dir === 'back' ? 'forward' : 'back'].push(store.req.id)
  openRequest(id, { nav: true })
}

/** A new request, saved from the start, next to the open one unless told otherwise. */
export async function createRequest(patch: Partial<Req> = {}, { rename = false } = {}) {
  await flush()
  const near = store.req
  const collection = patch.collection ?? near?.collection ?? store.doc.collections[0]?.id ?? ''
  const folder = patch.folder ?? (patch.collection === undefined ? near?.folder : '') ?? ''
  const r = await attempt(call<Req>('request.save', newRequest({ name: t('Nova requisição'), ...clone(patch), collection, folder })))
  if (!r) return
  await openRequest(r.id)
  if (rename) store.renaming = r.id
  return r
}
export async function deleteRequests(ids: string[]) {
  const gone = store.doc.requests.filter((r) => ids.includes(r.id)).map((r) => clone(r))
  if (store.req && ids.includes(store.req.id)) await flush()
  await attempt(call('request.delete', ids))
  toast(t('{n} requisição excluída|{n} requisições excluídas', { n: gone.length }), 'info', 6000, {
    label: t('Desfazer'),
    run: async () => { for (const r of gone) await attempt(call('request.save', r)) },
  })
}

// --- sending ------------------------------------------------------------------------

export async function send() {
  const r = store.req
  if (!r) return
  if (r.kind === 'ws' || r.kind === 'socketio') return wsSend()
  if (store.running) return
  await flush()
  const runId = crypto.randomUUID()
  store.running = { runId, requestId: r.id, live: '', at: Date.now() }
  try {
    const res = await call<RunResult>('send', { runId, request: clone(r) })
    if (store.req?.id === r.id) store.result = res
    if (res.captured?.length) toast(t('Salvo no ambiente: {names}', { names: res.captured.join(', ') }), 'success')
  } catch (e) {
    toast(e.message, 'error')
  } finally {
    store.running = null
  }
}
export function cancel() {
  if (store.running) call('cancel', store.running.runId)
}

export const wsOf = (id: string) => (store.ws[id] ||= { state: 'closed', log: [] })
export async function wsToggle() {
  const r = store.req!
  const s = wsOf(r.id)
  if (s.state !== 'closed') return call('ws.close', r.id)
  await flush()
  s.state = 'opening'
  try {
    await call('ws.connect', clone(r))
  } catch (e) {
    s.state = 'closed'
    toast(e.message, 'error')
  }
}
async function wsSend() {
  const r = store.req!
  if (wsOf(r.id).state === 'closed') return wsToggle()
  if (wsOf(r.id).state === 'open') await attempt(call('ws.send', clone(r)))
}

// --- mirror of the main process ----------------------------------------------------------

function apply(s: WorkspaceState) {
  store.doc = s.doc
  store.activeEnv = s.activeEnv
  if (!store.req) return
  const now = s.doc.requests.find((r) => r.id === store.req!.id)
  if (!now) {
    clearTimeout(timer)
    show(null)
    store.result = null
    const next = s.doc.requests[0]
    if (next) openRequest(next.id, { nav: true })
    return
  }
  const text = JSON.stringify(now)
  // Edits not saved yet (or being saved) win; otherwise follow what changed (sync, an agent).
  if (!saving && JSON.stringify(store.req) === savedText && text !== savedText) show(now)
}

export async function init() {
  bridge.on('workspace', apply)
  bridge.on('github', (s: GitHubState) => { store.github = s })
  bridge.on('chunk', ({ runId, text }: { runId: string; text: string }) => { if (store.running?.runId === runId) store.running.live = (store.running.live + text).slice(-2_000_000) })
  bridge.on('run', ({ entry, result }: { entry: HistoryEntry; result: RunResult }) => {
    store.history = [entry, ...store.history].slice(0, 200)
    // An agent sent the request that is open: show it here too.
    if (store.req?.id === result.requestId) store.result = result
  })
  bridge.on('ws', (e: WsEvent) => {
    const s = wsOf(e.id)
    s.log.push(e)
    if (s.log.length > 1000) s.log.splice(0, s.log.length - 1000)
    if (e.type === 'open') s.state = 'open'
    if (e.type === 'retry') s.state = 'opening'
    if (e.type === 'close') s.state = 'closed'
  })
  const [ws, github, history] = await Promise.all([call<WorkspaceState>('workspace'), call<GitHubState>('github'), call<HistoryEntry[]>('history')])
  Object.assign(store, { github, history })
  apply(ws)
  const last = localStorage.getItem('open')
  const first = ws.doc.requests.find((r) => r.id === last) || ws.doc.requests[0]
  if (first) await openRequest(first.id, { nav: true })
}
