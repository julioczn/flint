// AI hub (main process): everything an agent can do in Flint goes through
// here, whether it is an MCP client (Claude Code, Cursor…) or the built-in
// assistant.
//
// - Reads (GET/HEAD/OPTIONS, GraphQL queries) run directly; anything that may
//   change something is shown to the user, who approves or rejects it.
// - Secrets never reach the agent: their values are masked in everything it
//   gets back, and a request that carries one to a server the user has never
//   used needs approval, reads included.
// - Every tool call lands in an activity log the UI shows.
import { EventEmitter } from 'node:events'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'graphql'
import { parseChecks } from '../../shared/checks.mts'
import { cleanRequest, clone, emptyDoc, inOrder, jsonSecrets, kv, newId, publicDoc, secretsOf } from '../../shared/model.mts'
import type { Req, Variable } from '../../shared/model.mts'
import type { RunResult } from '../../shared/bridge.mts'
import { t } from '../../shared/i18n.mts'
import type { Store } from '../lib/store.cts'
import type { History } from '../lib/history.cts'
import { decrypt, encrypt } from '../lib/secret.cts'
import type { Safe } from '../lib/secret.cts'
import { originsOf, prepare } from '../net/run.cts'
import type { Prepared, Runner } from '../net/run.cts'
import { wsExchange } from '../net/ws.cts'
import { runSuite } from '../net/suite.cts'
import { ioExchange } from '../net/socketio.cts'

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000
const MAX_RESULT_CHARS = 40000

// --- tool definitions (JSON Schema; MCP and the assistant both use these) ---

export interface ToolProperty {
  type: 'string' | 'integer' | 'boolean' | 'object'
  description?: string
  enum?: string[]
  minimum?: number
  maximum?: number
  additionalProperties?: { type: 'string' }
}
// A type alias (not an interface) so it fits the SDKs' index-signature schema types.
export type ToolSchema = {
  type: 'object'
  properties: Record<string, ToolProperty>
  required?: string[]
  additionalProperties: false
}
export interface ToolDef { name: string; title: string; description: string; readOnly: boolean; schema: ToolSchema }
export type ToolInput = Record<string, any>
export interface ToolContext { source?: string; signal?: AbortSignal }
export interface ToolResult { text: string; isError: boolean; status?: ActivityStatus }
type ActivityStatus = 'running' | 'pending' | 'ok' | 'approved' | 'rejected' | 'error'

export interface ActivityEntry { id: string; at: number; source: string; tool: string; target: string | null; status: ActivityStatus; detail?: string; ms?: number }

export interface ApprovalRequest {
  source: string
  /** send: goes over the network · edit: changes the workspace */
  kind: 'send' | 'edit'
  title: string
  target: string
  /** What will be sent or written, secrets masked. */
  detail: string
  reasons: string[]
  /** Offered as "don't ask again": what it covers. */
  remember?: string
}
export interface Decision { ok: boolean; remember?: boolean; reason?: string | null }
interface Approval { resolve(d: Decision): void; timer: NodeJS.Timeout; request: ApprovalRequest & { id: string; at: number } }

const map = (description: string): ToolProperty => ({ type: 'object', description, additionalProperties: { type: 'string' } })
const REQUEST_FIELDS: Record<string, ToolProperty> = {
  kind: { type: 'string', enum: ['http', 'graphql', 'jsonrpc', 'grpc', 'ws', 'socketio'], description: 'Protocol (default http)' },
  method: { type: 'string', description: 'HTTP method (kind http only; default GET)' },
  url: { type: 'string', description: 'URL; may use {{variables}} from the active environment. gRPC: grpc://host:port or grpcs://host' },
  params: map('Query string parameters (name → value)'),
  headers: map('Headers, or gRPC metadata (name → value). Use {{variables}} for credentials, e.g. {"Authorization": "Bearer {{token}}"}'),
  body: { type: 'string', description: 'HTTP body (JSON is detected) · JSON-RPC params (JSON) · gRPC message (JSON, or a JSON array when the client streams) · WebSocket message · Socket.IO arguments (JSON; an array sends one argument per item)' },
  query: { type: 'string', description: 'GraphQL document (kind graphql)' },
  variables: { type: 'string', description: 'GraphQL variables, as JSON (kind graphql)' },
  rpc_method: { type: 'string', description: 'JSON-RPC method, gRPC "package.Service/Method", or Socket.IO event name' },
  handshake: { type: 'string', description: 'Socket.IO: JSON object for socket.handshake.auth. Use {{variables}} for credentials' },
  socket_path: { type: 'string', description: 'Socket.IO: where the server listens (default /socket.io). The path in the URL is the namespace.' },
  ack: { type: 'boolean', description: 'Socket.IO: ask the server to acknowledge the event' },
  description: { type: 'string', description: 'What the request is for, for people and agents (saved with it)' },
  tests: { type: 'string', description: 'Tests of the response, one per line: "status = 200", "json data.id exists", "json items[0].name = Ana", "header content-type contains json", "body contains ok", "time < 500". Operators: = != < > contains exists' },
  proto: { type: 'string', description: 'gRPC: a .proto file of the workspace, by path. If omitted, server reflection is used.' },
}

const TOOLS: ToolDef[] = [
  {
    name: 'list_workspace', title: 'List workspace', readOnly: true,
    description: 'Lists the saved requests by collection and folder (id, protocol, method, URL), the environments with their variables (secret values are hidden), and the .proto files. Start here.',
    schema: { type: 'object', properties: { search: { type: 'string', description: 'Only requests whose name, folder or URL contains this' } }, additionalProperties: false },
  },
  {
    name: 'get_request', title: 'Get request', readOnly: true,
    description: 'Everything about a saved request, and a summary of its latest response in this session. Credentials are hidden.',
    schema: { type: 'object', properties: { request_id: { type: 'string', description: 'Id or exact name' } }, required: ['request_id'], additionalProperties: false },
  },
  {
    name: 'get_last_response', title: 'Get last response', readOnly: true,
    description: 'The latest response of a saved request (status, headers, body), without sending it again. If request_id is omitted, the request open in the Flint window.',
    schema: { type: 'object', properties: { request_id: { type: 'string', description: 'Id or exact name' } }, additionalProperties: false },
  },
  {
    name: 'send_request', title: 'Send request', readOnly: false,
    description:
      'Sends a request over HTTP, GraphQL, JSON-RPC, gRPC or WebSocket and returns the response. Either a saved one (request_id, optionally changing fields for this send only) or a new one (url and the other fields). ' +
      'GET, HEAD, OPTIONS and GraphQL queries run directly. Anything else is shown to the user in Flint and only goes out if they approve it.',
    schema: {
      type: 'object', additionalProperties: false,
      properties: {
        request_id: { type: 'string', description: 'Saved request to send: id or exact name' },
        ...REQUEST_FIELDS,
        set_variables: map('Values for {{variables}}, for this send only'),
      },
    },
  },
  {
    name: 'save_request', title: 'Save request', readOnly: false,
    description: 'Saves a new request in a collection (created if it does not exist), or changes a saved one when request_id is given (the user approves changes). Never write credentials in it: use {{variables}}.',
    schema: {
      type: 'object', additionalProperties: false,
      properties: {
        request_id: { type: 'string', description: 'Saved request to change: id or exact name' },
        name: { type: 'string', description: 'Name shown in the sidebar' },
        collection: { type: 'string', description: 'Collection name' },
        folder: { type: 'string', description: 'Folder inside the collection, e.g. "auth/admin"' },
        ...REQUEST_FIELDS,
      },
    },
  },
  {
    name: 'run_collection', title: 'Run collection', readOnly: false,
    description: 'Sends the saved requests of a collection (or of one folder) one after the other, as the sidebar shows them, and reports which passed their tests. Values captured by one are available to the next. The user approves each request that may change data.',
    schema: {
      type: 'object', additionalProperties: false, required: ['collection'],
      properties: { collection: { type: 'string', description: 'Collection name' }, folder: { type: 'string', description: 'Only this folder, e.g. "auth/admin"' }, stop_on_failure: { type: 'boolean', description: 'Stop at the first failure (default false)' } },
    },
  },
  {
    name: 'set_variable', title: 'Set variable', readOnly: false,
    description: 'Creates or changes a variable of the active environment. The user approves it.',
    schema: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' } }, required: ['name', 'value'], additionalProperties: false },
  },
  {
    name: 'describe_api', title: 'Describe API', readOnly: true,
    description: 'The schema of a GraphQL server (SDL, by introspection) or the methods of a gRPC server (by reflection or .proto) with an example message for each. Give a saved request, or kind and url.',
    schema: {
      type: 'object', additionalProperties: false,
      properties: { request_id: { type: 'string', description: 'Saved GraphQL or gRPC request' }, kind: REQUEST_FIELDS.kind, url: REQUEST_FIELDS.url, headers: REQUEST_FIELDS.headers, proto: REQUEST_FIELDS.proto, search: { type: 'string', description: 'Only types or methods whose name contains this (large APIs)' } },
    },
  },
]

// Minimal check of model-supplied input against the schemas above (the
// assistant streams tool input, so the API doesn't validate it for us).
function validate(tool: ToolDef, input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object'
  const { properties, required = [] } = tool.schema
  const fields = input as Record<string, unknown>
  for (const k of required) if (fields[k] === undefined || fields[k] === '') return `missing field: ${k}`
  for (const [k, v] of Object.entries(fields)) {
    const p = Object.hasOwn(properties, k) ? properties[k] : null
    if (!p) return `unknown field: ${k}`
    if (v === null || v === undefined) continue
    if (p.type === 'string' && typeof v !== 'string') return `${k} must be a string`
    if (p.type === 'integer' && !Number.isInteger(v)) return `${k} must be an integer`
    if (p.type === 'boolean' && typeof v !== 'boolean') return `${k} must be true or false`
    if (p.type === 'object' && (typeof v !== 'object' || Array.isArray(v) || Object.values(v).some((x) => typeof x !== 'string'))) return `${k} must be an object of strings`
    if (p.enum && !p.enum.includes(v as string)) return `${k} must be one of ${p.enum.join(', ')}`
  }
  return null
}

// --- settings ---------------------------------------------------------------

export interface AiData {
  mcp: { enabled: boolean; port: number; token: string }
  /** keys: encrypted, one per destination, so switching provider or URL never sends a key to a service it wasn't made for. */
  assistant: { provider: string; model: string; baseUrl: string; keys: Record<string, string> }
}
export interface AiSettingsPatch {
  mcp?: { enabled?: boolean; port?: number }
  assistant?: { provider?: string; model?: string; baseUrl?: string; apiKey?: unknown }
  regenerateToken?: boolean
}
const DEFAULTS: AiData = {
  mcp: { enabled: false, port: 7331, token: '' },
  assistant: { provider: 'anthropic', model: 'claude-opus-5-6', baseUrl: '', keys: {} },
}
const token = () => crypto.randomBytes(24).toString('base64url')

export function keyId(provider: string, baseUrl: string): string {
  if (provider === 'anthropic') return 'anthropic'
  try {
    return 'openai:' + new URL(baseUrl).origin
  } catch {
    return 'openai:' + String(baseUrl || '')
  }
}

export interface AiHubOptions { userData: string; safe: Safe; store: Store; runner: Runner; history: History }
type ToolMethod = (input: ToolInput, ctx: ToolContext, entry: ActivityEntry) => Promise<unknown>

export class AiHub extends EventEmitter {
  declare safe: Safe
  declare store: Store
  declare runner: Runner
  declare history: History
  declare file: string
  declare data: AiData
  declare approvals: Map<string, Approval>
  declare activity: ActivityEntry[]
  /** "Don't ask again" until the app closes. */
  declare allowed: Set<string>
  /** Request open in the window. */
  declare openId: string | null

  constructor({ userData, safe, store, runner, history }: AiHubOptions) {
    super()
    Object.assign(this, { safe, store, runner, history })
    this.file = path.join(userData, 'ai.json')
    this.approvals = new Map()
    this.activity = []
    this.allowed = new Set()
    this.openId = null
    this.data = this.load()
  }

  // --- settings -------------------------------------------------------------

  load(): AiData {
    let saved: any = {}
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch {}
    const data: AiData = { mcp: { ...DEFAULTS.mcp, ...saved.mcp }, assistant: { ...DEFAULTS.assistant, ...saved.assistant, keys: { ...saved.assistant?.keys } } }
    if (!data.mcp.token) {
      data.mcp.token = token()
      this.data = data
      this.save()
    }
    return data
  }
  save(): void {
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 })
  }
  // What the window may see: never a key, only which destinations have one.
  publicSettings() {
    const { keys, ...assistant } = this.data.assistant
    return { mcp: { ...this.data.mcp }, assistant: { ...assistant, keyIds: Object.keys(keys).filter((k) => keys[k]) } }
  }
  update(patch: AiSettingsPatch = {}): void {
    const { mcp, assistant: a } = this.data
    if (patch.mcp?.enabled !== undefined) mcp.enabled = !!patch.mcp.enabled
    if (patch.mcp?.port !== undefined) mcp.port = Math.min(65535, Math.max(1024, Number(patch.mcp.port) || DEFAULTS.mcp.port))
    if (patch.assistant) {
      for (const k of ['provider', 'model', 'baseUrl'] as const) if (typeof patch.assistant[k] === 'string') a[k] = patch.assistant[k]
      if (typeof patch.assistant.apiKey === 'string') {
        const id = keyId(a.provider, a.baseUrl)
        if (patch.assistant.apiKey) a.keys[id] = encrypt(this.safe, patch.assistant.apiKey)
        else delete a.keys[id]
      }
    }
    if (patch.regenerateToken) mcp.token = token()
    this.save()
  }
  apiKey(provider: string = this.data.assistant.provider, baseUrl: string = this.data.assistant.baseUrl): string {
    return decrypt(this.safe, this.data.assistant.keys[keyId(provider, baseUrl)])
  }

  // --- approvals --------------------------------------------------------------

  requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<Decision> {
    if (signal?.aborted) return Promise.resolve({ ok: false, reason: t('interrompido') })
    const id = crypto.randomUUID()
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(() => this.decide(id, { ok: false, reason: t('tempo esgotado') }), APPROVAL_TIMEOUT_MS)
      this.approvals.set(id, { resolve, timer, request: { id, ...request, at: Date.now() } })
      signal?.addEventListener('abort', () => this.decide(id, { ok: false, reason: t('interrompido') }), { once: true })
      this.emit('approval', this.approvals.get(id)!.request)
    })
  }
  decide(id: string, d: Decision): void {
    const a = this.approvals.get(id)
    if (!a) return
    this.approvals.delete(id)
    clearTimeout(a.timer)
    this.emit('approvalDone', { id })
    a.resolve({ ...d, ok: d.ok === true })
  }
  pendingApprovals(): Approval['request'][] {
    return [...this.approvals.values()].map((a) => a.request)
  }

  // --- activity log -------------------------------------------------------------

  log(entry: Omit<ActivityEntry, 'id' | 'at'>): ActivityEntry {
    const e: ActivityEntry = { id: crypto.randomUUID(), at: Date.now(), ...entry }
    this.activity.unshift(e)
    this.activity.length = Math.min(this.activity.length, 200)
    this.emit('activity', e)
    return e
  }
  updateLog(e: ActivityEntry, patch: Partial<ActivityEntry>): void {
    Object.assign(e, patch)
    this.emit('activity', e)
  }

  // --- secrets -------------------------------------------------------------------

  /** Hides every secret of the workspace, however it may be written. */
  mask(text: string): string {
    const values = new Set<string>()
    const doc = this.store.doc
    for (const v of Object.values(secretsOf(doc))) values.add(v.replace(/^(Bearer|Basic|Token)\s+/i, ''))
    for (const r of doc.requests) for (const v of jsonSecrets(r.handshake)) values.add(v)
    for (const v of [...this.runner.oauth.values(), ...this.runner.net.cookies().map((c) => c.value).filter((x) => x.length >= 8)]) values.add(v)
    // Basic credentials travel as base64(user:password).
    for (const [r, c] of [...doc.requests.map((x) => [x.auth, x.collection] as const), ...doc.collections.map((x) => [x.auth, ''] as const)]) {
      if (r.type !== 'basic' || !r.password) continue
      try {
        const p = prepare(this.store, cleanRequest({ url: 'http://x', auth: r, collection: c }))
        const h = p.headers.find(([k]) => k === 'Authorization')
        if (h) values.add(h[1].slice(6))
      } catch {}
    }
    const all = [...values].filter((v) => v.length >= 4).flatMap((v) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v)])
    for (const v of [...new Set(all)].sort((a, b) => b.length - a.length)) text = text.split(v).join('••••••')
    return text
  }

  /** What the assistant gets along with each message: the open request and its latest response. */
  async context(): Promise<{ request?: string; response?: string }> {
    const r = this.openId ? this.store.request(this.openId) : null
    if (!r) return {}
    const last = this.history.last(r.id)
    return { request: this.mask(JSON.stringify(await this.tool_get_request({ request_id: r.id }), null, 1)), ...(last && { response: this.mask(formatResult(last)) }) }
  }

  // --- tools ----------------------------------------------------------------------

  get tools(): ToolDef[] {
    return TOOLS
  }

  async callTool(name: string, input: ToolInput = {}, ctx: ToolContext = {}): Promise<ToolResult> {
    const tool = TOOLS.find((x) => x.name === name)
    if (!tool) return { text: `Unknown tool: ${name}`, isError: true, status: 'error' }
    const invalid = validate(tool, input)
    if (invalid) return { text: `Invalid input for ${name}: ${invalid}`, isError: true, status: 'error' }
    const entry = this.log({ source: ctx.source || t('Agente'), tool: name, target: this.mask(input.url || input.name || input.request_id || input.collection || '') || null, status: 'running' })
    const t0 = Date.now()
    try {
      const out = await (this as unknown as Record<string, ToolMethod>)[`tool_${name}`](input, ctx, entry)
      const text = clip(this.mask(typeof out === 'string' ? out : JSON.stringify(out, null, 1)))
      if (entry.status === 'running') this.updateLog(entry, { status: 'ok' })
      this.updateLog(entry, { ms: Date.now() - t0 })
      return { text, isError: entry.status === 'error', status: entry.status }
    } catch (e) {
      const message = this.mask(e.message)
      this.updateLog(entry, { status: 'error', detail: message, ms: Date.now() - t0 })
      return { text: `Error: ${message}`, isError: true, status: 'error' }
    }
  }

  private find(ref: string): Req {
    const { requests } = this.store.doc
    const named = requests.filter((r) => r.name.toLowerCase() === ref.trim().toLowerCase())
    const hit = this.store.request(ref.trim()) || (named.length === 1 ? named[0] : null)
    if (hit) return hit
    throw new Error(named.length ? `More than one request is called "${ref}": use the id (${named.map((r) => r.id).join(', ')})` : `Request "${ref}" not found. Call list_workspace.`)
  }

  // The agent's fields over a saved request (or a blank one).
  private build(base: Req | null, i: ToolInput): Req {
    const r: any = base ? clone(base) : { id: newId(), auth: { type: 'inherit' } }
    if (i.kind) r.kind = i.kind
    for (const [from, to] of [['method', 'method'], ['url', 'url'], ['query', 'query'], ['variables', 'variables'], ['rpc_method', 'rpcMethod'], ['proto', 'proto'], ['description', 'description'], ['handshake', 'handshake'], ['socket_path', 'socketPath'], ['name', 'name'], ['folder', 'folder']]) if (typeof i[from] === 'string') r[to] = i[from]
    for (const k of ['params', 'headers']) if (i[k]) r[k] = Object.entries(i[k] as Record<string, string>).map(([a, b]) => kv(a, b))
    if (typeof i.ack === 'boolean') r.ack = i.ack
    if (typeof i.tests === 'string') r.checks = parseChecks(i.tests)
    if (typeof i.body === 'string') {
      r.body = i.body
      if ((r.kind || 'http') === 'http') r.bodyType = !i.body ? 'none' : /^\s*[{[]/.test(i.body) ? 'json' : base && !['none', 'form', 'multipart'].includes(base.bodyType) ? base.bodyType : 'text'
    }
    return cleanRequest(r)
  }

  /** Why this needs the user's yes; empty when it doesn't. */
  private reasons(p: Prepared): { change: string | null; secret: string | null } {
    const r = p.req
    let change: string | null = null
    if (r.kind === 'http' && !['GET', 'HEAD', 'OPTIONS'].includes(p.method)) change = t('{method} pode alterar dados no servidor', { method: p.method })
    if (r.kind === 'graphql' && !onlyQueries(r.query)) change = t('mutation ou subscription GraphQL')
    if (r.kind === 'jsonrpc' || r.kind === 'grpc') change = t('uma chamada RPC pode alterar dados no servidor')
    if (r.kind === 'ws') change = t('uma mensagem WebSocket pode alterar dados no servidor')
    if (r.kind === 'socketio') change = t('um evento Socket.IO pode alterar dados no servidor')
    if (p.fields?.some((f) => f.file)) change = t('envia um arquivo deste computador')
    const own = secretsOf({ ...emptyDoc(), requests: [r], collections: this.store.doc.collections.filter((c) => c.id === r.collection) })
    const strange = originsOf(p).find((o) => !this.store.trusted.has(o))
    const secret = (p.secrets.length || Object.keys(own).length || p.oauth) && strange ? t('leva um segredo para {origin}, um servidor que você ainda não usou', { origin: strange }) : null
    return { change, secret }
  }

  /** null when it may go; otherwise what to tell the agent. */
  private async clear(p: Prepared, ctx: ToolContext, entry: ActivityEntry): Promise<string | null> {
    const { change, secret } = this.reasons(p)
    const source = ctx.source || t('Agente')
    const label = p.req.kind === 'http' ? p.method : p.req.kind === 'grpc' ? p.method : p.req.kind === 'socketio' ? `Socket.IO ${p.method}`.trim() : p.req.kind === 'jsonrpc' ? this.rpcName(p) : p.req.kind
    const file = p.fields?.some((f) => f.file)
    const key = `${source}|${p.origin}|${label}`
    if ((!change || (this.allowed.has(key) && !file)) && !secret) return null
    this.updateLog(entry, { status: 'pending' })
    const d = await this.requestApproval({
      source, kind: 'send', title: p.req.name || t('Nova requisição'), target: this.mask(`${label} ${p.url}`),
      detail: this.mask(describeSend(p)), reasons: [change, secret].filter((x): x is string => !!x),
      ...(change && !file && { remember: t('{label} em {origin}', { label, origin: p.origin }) }),
    }, ctx.signal)
    if (!d.ok) {
      this.updateLog(entry, { status: 'rejected', detail: d.reason || t('recusado por você') })
      return `The user REJECTED sending this in Flint${d.reason ? ` (${d.reason})` : ''}. Nothing was sent. Do not try again without asking the user.`
    }
    if (d.remember && change && !file) this.allowed.add(key)
    if (secret) for (const o of originsOf(p)) this.store.trust(o)
    this.updateLog(entry, { status: 'approved' })
    return null
  }
  private rpcName(p: Prepared): string {
    try { return JSON.parse(p.body).method || 'JSON-RPC' } catch { return 'JSON-RPC' }
  }

  async tool_list_workspace({ search }: ToolInput): Promise<unknown> {
    const doc = publicDoc(this.store.doc)
    const q = (search || '').toLowerCase()
    return {
      collections: doc.collections.map((c) => ({
        name: c.name,
        requests: doc.requests.filter((r) => r.collection === c.id && (!q || `${r.name} ${r.folder} ${r.url} ${r.rpcMethod}`.toLowerCase().includes(q)))
          .map((r) => `${r.id} · ${r.folder ? r.folder + '/' : ''}${r.name} · ${r.kind === 'http' ? r.method : r.kind}${r.rpcMethod ? ' ' + r.rpcMethod : ''} ${r.url}`),
      })),
      open_in_window: this.openId,
      active_environment: this.store.env()?.name || null,
      environments: doc.environments.map((e) => ({ name: e.name, variables: Object.fromEntries(e.vars.map((v) => [v.name, v.secret ? '(secret)' : v.value])) })),
      protos: doc.protos.map((p) => p.id),
    }
  }

  async tool_get_request({ request_id }: ToolInput): Promise<unknown> {
    const { id } = this.find(request_id)
    const doc = publicDoc(this.store.doc)
    const r = doc.requests.find((x) => x.id === id)!
    const last = this.history.last(id)
    return { ...r, collection: doc.collections.find((c) => c.id === r.collection)?.name, last_response: last ? `${last.status ?? ''} ${last.statusText} ${last.error || ''} · ${last.ms} ms · ${new Date(last.at).toISOString()}` : null }
  }

  async tool_get_last_response({ request_id }: ToolInput): Promise<string> {
    const id = request_id ? this.find(request_id).id : this.openId
    if (!id) return 'No request is open in the Flint window.'
    const r = this.history.last(id)
    return r ? formatResult(r) : 'This request has not been sent since Flint was opened.'
  }

  async tool_send_request(i: ToolInput, ctx: ToolContext, entry: ActivityEntry): Promise<string> {
    const saved = i.request_id ? this.find(i.request_id) : null
    if (!saved && !i.url) throw new Error('Give request_id, or url for a new request')
    const req = this.build(saved, i)
    if (saved) this.updateLog(entry, { target: saved.name })
    const over: Variable[] = Object.entries((i.set_variables || {}) as Record<string, string>).map(([name, value]) => ({ name, value }))
    const p = prepare(this.store, req, over)
    const no = await this.clear(p, ctx, entry)
    if (no) return no
    if (req.kind === 'ws') {
      const got = await wsExchange(await this.runner.wsTarget(p), p.body, 4000)
      return got.length ? `${got.length} message(s) received:\n${got.join('\n')}` : 'Sent. No message came back in 4 seconds.'
    }
    if (req.kind === 'socketio') {
      const got = await ioExchange(await this.runner.ioTarget(p), this.runner.ioMessage(p), 4000)
      return got.length ? `${got.length} event(s) received:\n${got.join('\n')}` : 'Connected. No event came back in 4 seconds.'
    }
    const r = await this.runner.run(p, { runId: crypto.randomUUID(), source: ctx.source || t('Agente'), signal: ctx.signal })
    this.history.add(req, r)
    if (r.status === null) this.updateLog(entry, { status: 'error', detail: r.error && this.mask(r.error) })
    else this.updateLog(entry, { detail: `${r.status} ${r.statusText}` })
    return formatResult(r)
  }

  async tool_run_collection(i: ToolInput, ctx: ToolContext, entry: ActivityEntry): Promise<string> {
    const { collections, requests } = this.store.doc
    const c = collections.find((x) => x.name.toLowerCase() === i.collection.trim().toLowerCase())
    if (!c) throw new Error(`Collection "${i.collection}" not found. There are: ${collections.map((x) => x.name).join(', ')}`)
    const list = inOrder(requests, c.id, (i.folder || '').replace(/^\/+|\/+$/g, ''))
    if (!list.length) throw new Error('No requests there. Call list_workspace.')
    let refused = false
    const lines: string[] = []
    const steps = await runSuite(this.runner, list, {
      source: ctx.source || t('Agente'), bail: i.stop_on_failure === true, signal: ctx.signal,
      // Once the user says no, the rest doesn't go either.
      allow: async (p) => {
        if (refused) return 'Not sent: the user rejected an earlier request.'
        const no = await this.clear(p, ctx, entry)
        refused = !!no
        return no
      },
      onStep: (s, r, result) => {
        if (result) this.history.add(r, result)
        lines.push(`${s.state === 'ok' ? 'PASS' : s.state === 'failed' ? 'FAIL' : 'SKIP'} ${r.folder ? r.folder + '/' : ''}${r.name} · ${s.status ?? 'no response'} · ${s.ms} ms`)
        if (s.error) lines.push(`  ${s.error}`)
        for (const x of s.checks) lines.push(`  ${x.ok ? 'ok' : 'NOT OK'} ${x.label}${x.ok ? '' : ` (got ${x.got})`}`)
      },
    })
    const n = (state: string) => steps.filter((s) => s.state === state).length
    const sum = `${n('ok')} passed, ${n('failed')} failed, ${n('skipped')} skipped, ${list.length - steps.length} not run`
    if (!refused) this.updateLog(entry, { status: 'ok', detail: sum })
    return `${sum}\n\n${lines.join('\n')}`
  }

  async tool_save_request(i: ToolInput, ctx: ToolContext, entry: ActivityEntry): Promise<string> {
    const saved = i.request_id ? this.find(i.request_id) : null
    if (!saved && (!i.url || !i.name)) throw new Error('A new request needs name and url')
    const req = this.build(saved, i)
    const known = i.collection && this.store.doc.collections.find((c) => c.name.toLowerCase() === i.collection.trim().toLowerCase())
    const pub = (r: Req) => publicDoc({ ...emptyDoc(), requests: [r] }).requests[0]
    if (saved) {
      const [a, b] = [pub(saved), pub(req)] as any[]
      const lines = Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => `${k}\n- ${show(a[k])}\n+ ${show(b[k])}`)
      if (i.collection && known?.id !== saved.collection) lines.push(`collection\n+ ${i.collection}`)
      if (!lines.length) return 'Nothing to change.'
      this.updateLog(entry, { status: 'pending', target: saved.name })
      const d = await this.requestApproval({ source: ctx.source || t('Agente'), kind: 'edit', title: t('Alterar "{name}"', { name: saved.name }), target: '', detail: this.mask(lines.join('\n\n')), reasons: [t('muda uma requisição salva')] }, ctx.signal)
      if (!d.ok) {
        this.updateLog(entry, { status: 'rejected', detail: d.reason || t('recusado por você') })
        return 'The user REJECTED this change in Flint. Nothing was saved. Do not try again without asking the user.'
      }
      this.updateLog(entry, { status: 'approved' })
    }
    if (i.collection) req.collection = (known || this.store.saveCollection({ name: i.collection.trim() })).id
    const r = this.store.saveRequest(req)
    return `Saved "${r.name}" (id ${r.id}) in "${this.store.collection(r.collection)!.name}".`
  }

  async tool_set_variable({ name, value }: ToolInput, ctx: ToolContext, entry: ActivityEntry): Promise<string> {
    if (!/^[\w.-]+$/.test(name)) throw new Error('A variable name has only letters, digits, "_", "." and "-"')
    const env = this.store.env()?.name || t('Padrão')
    this.updateLog(entry, { status: 'pending' })
    const d = await this.requestApproval({ source: ctx.source || t('Agente'), kind: 'edit', title: t('Definir {{{name}}} no ambiente {env}', { name, env }), target: '', detail: `${name} = ${value}`, reasons: [t('muda uma variável de ambiente')] }, ctx.signal)
    if (!d.ok) {
      this.updateLog(entry, { status: 'rejected', detail: d.reason || t('recusado por você') })
      return 'The user REJECTED this in Flint. Nothing was changed.'
    }
    this.store.setVar(name, value)
    this.updateLog(entry, { status: 'approved' })
    return `{{${name}}} set in "${this.store.env()!.name}".`
  }

  async tool_describe_api(i: ToolInput, ctx: ToolContext, entry: ActivityEntry): Promise<string> {
    const saved = i.request_id ? this.find(i.request_id) : null
    if (!saved && !i.url) throw new Error('Give request_id, or kind and url')
    const req = this.build(saved, i)
    if (req.kind !== 'graphql' && req.kind !== 'grpc') throw new Error('Only GraphQL and gRPC servers describe themselves')
    const q = (i.search || '').toLowerCase()
    // Introspection only reads: just the "secret to a new server" rule applies.
    const p = prepare(this.store, { ...req, query: '{ __typename }', variables: '', body: '' })
    const no = this.reasons(p).secret && (await this.clear(p, ctx, entry))
    if (no) return no
    if (req.kind === 'graphql') {
      const sdl = await this.runner.graphqlSchema(p)
      return q ? sdl.split(/\n\n(?=\S)/).filter((b) => b.toLowerCase().includes(q)).join('\n\n') || 'Nothing matches.' : sdl
    }
    const list = (await this.runner.grpcMethods(p)).filter((m) => !q || m.path.toLowerCase().includes(q))
    return list.map((m) => `${m.path} (${m.type})\n${m.template}`).join('\n\n') || 'No methods found.'
  }
}

function onlyQueries(doc: string): boolean {
  try {
    const ops = parse(doc).definitions.filter((d) => d.kind === 'OperationDefinition')
    return ops.length > 0 && ops.every((d) => d.operation === 'query')
  } catch {
    return false // {{variables}} or a syntax error: ask
  }
}
const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
const clip = (s: string) => (s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + `\n… (cut at ${MAX_RESULT_CHARS} characters of ${s.length})` : s)

function describeSend(p: Prepared): string {
  const head = p.headers.map(([k, v]) => `${k}: ${v}`).join('\n')
  const body = p.fields ? p.fields.map((f) => `${f.key} = ${f.file ? '@' : ''}${f.value}`).join('\n') : p.body
  return [head, p.handshake && `handshake: ${p.handshake}`, body].filter(Boolean).join('\n\n')
}

function formatResult(r: RunResult): string {
  if (r.status === null) return `Failed: ${r.error}`
  const heads = r.headers.map(([k, v]) => `${k}: ${v}`).join('\n')
  const body = r.image ? `(image, ${r.size} bytes)` : r.binary ? `(binary, ${r.size} bytes)` : r.body
  return [
    `${r.status} ${r.statusText} · ${r.ms} ms · ${r.size} bytes${r.error ? `\nError: ${r.error}` : ''}${r.captured ? `\nSaved from the response: ${r.captured.join(', ')}` : ''}${r.missing ? `\nVariables without a value in the body: ${r.missing.join(', ')}` : ''}`,
    r.checks && `Tests:\n${r.checks.map((c) => `${c.ok ? 'ok' : 'NOT OK'} ${c.label}${c.ok ? '' : ` (got ${c.got})`}`).join('\n')}`,
    heads, body,
    ...(r.trailers?.length ? [`Trailers:\n${r.trailers.map(([k, v]) => `${k}: ${v}`).join('\n')}`] : []),
  ].filter(Boolean).join('\n\n')
}
