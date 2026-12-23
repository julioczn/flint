// The workspace: collections, requests, environments and .proto files, plus the
// pure logic on them that both processes need (variables, secrets, defaults).

export type Kind = 'http' | 'graphql' | 'jsonrpc' | 'grpc' | 'ws' | 'socketio'
export interface KV { key: string; value: string; on: boolean; /** multipart: value is a local file path */ file?: boolean }
export type AuthType = 'inherit' | 'none' | 'bearer' | 'basic' | 'apikey' | 'oauth2'
export interface Auth { type: AuthType; token?: string; user?: string; password?: string; key?: string; value?: string; in?: 'header' | 'query'
  /** OAuth 2: client credentials, authorization code (browser) or password. */
  grant?: 'client' | 'code' | 'password'; tokenUrl?: string; authUrl?: string; clientId?: string; clientSecret?: string; clientIn?: 'header' | 'body'; scope?: string; audience?: string; redirect?: string }
export type BodyType = 'none' | 'json' | 'text' | 'xml' | 'form' | 'multipart'

/** A test on the response. key: path in the JSON, or header name. */
export interface Check { on: boolean; of: 'status' | 'time' | 'json' | 'header' | 'body'; key: string; op: 'eq' | 'ne' | 'lt' | 'gt' | 'has' | 'exists'; value: string }

export interface Req {
  id: string
  name: string
  collection: string
  /** "auth/admin": folders are just a path on the request. */
  folder: string
  kind: Kind
  method: string
  url: string
  params: KV[]
  /** HTTP headers, or gRPC metadata. */
  headers: KV[]
  auth: Auth
  bodyType: BodyType
  /** HTTP body text · JSON-RPC params · gRPC message · WebSocket message · Socket.IO arguments. */
  body: string
  /** form / multipart fields */
  fields: KV[]
  /** GraphQL */
  query: string
  variables: string
  /** JSON-RPC method, or gRPC "package.Service/Method", or Socket.IO event */
  rpcMethod: string
  /** gRPC: id of a .proto file; '' = server reflection */
  proto: string
  /** Socket.IO: JSON for socket.handshake.auth, where the server listens ('' = /socket.io), and whether to ask for a reply. */
  handshake: string
  socketPath: string
  ack: boolean
  /** variable name ← path in the JSON response ("data.token") */
  captures: KV[]
  checks: Check[]
  /** Notes for whoever uses the request. */
  description: string
  timeout: number
  redirects: boolean
  verifyTls: boolean
  /** Sends and keeps cookies. */
  cookies: boolean
}

export interface Collection { id: string; name: string; auth: Auth }
export interface Variable { name: string; value: string; secret?: boolean }
export interface Environment { id: string; name: string; vars: Variable[] }
/** id: its path, as other files import it ("common/types.proto"). */
export interface Proto { id: string; text: string }
export interface Doc { collections: Collection[]; requests: Req[]; environments: Environment[]; protos: Proto[] }

export const KINDS: { id: Kind; label: string; short: string }[] = [
  { id: 'http', label: 'HTTP', short: 'HTTP' },
  { id: 'graphql', label: 'GraphQL', short: 'GQL' },
  { id: 'jsonrpc', label: 'JSON-RPC', short: 'RPC' },
  { id: 'grpc', label: 'gRPC', short: 'gRPC' },
  { id: 'ws', label: 'WebSocket', short: 'WS' },
  { id: 'socketio', label: 'Socket.IO', short: 'IO' },
]
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

export const emptyDoc = (): Doc => ({ collections: [], requests: [], environments: [], protos: [] })
export const newId = (): string => globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
export const kv = (key = '', value = '', on = true): KV => ({ key, value, on })

export function newRequest(patch: Partial<Req> = {}): Req {
  return {
    id: newId(), name: '', collection: '', folder: '', kind: 'http', method: 'GET', url: '',
    params: [], headers: [], auth: { type: 'inherit' }, bodyType: 'none', body: '', fields: [],
    query: '', variables: '', rpcMethod: '', proto: '', handshake: '', socketPath: '', ack: false, captures: [], checks: [], description: '',
    timeout: 30, redirects: true, verifyTls: true, cookies: true,
    ...patch,
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const list = (v: unknown): KV[] =>
  (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').map((x) => ({ key: str(x.key), value: str(x.value), on: x.on !== false, ...(x.file === true && { file: true }) }))
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or)

export function cleanAuth(v: any, or: AuthType): Auth {
  const type = oneOf<AuthType>(v?.type, ['inherit', 'none', 'bearer', 'basic', 'apikey', 'oauth2'], or)
  if (type === 'bearer') return { type, token: str(v.token) }
  if (type === 'basic') return { type, user: str(v.user), password: str(v.password) }
  if (type === 'apikey') return { type, key: str(v.key), value: str(v.value), in: v.in === 'query' ? 'query' : 'header' }
  if (type === 'oauth2') {
    const grant = oneOf(v.grant, ['client', 'code', 'password'] as const, 'client')
    return {
      type, grant, tokenUrl: str(v.tokenUrl), clientId: str(v.clientId), clientSecret: str(v.clientSecret), clientIn: v.clientIn === 'body' ? 'body' : 'header', scope: str(v.scope), audience: str(v.audience),
      ...(grant === 'code' && { authUrl: str(v.authUrl), redirect: str(v.redirect) }), ...(grant === 'password' && { user: str(v.user), password: str(v.password) }),
    }
  }
  return { type }
}
/** The texts of an auth, which may have {{variables}}. */
export const AUTH_TEXTS = ['token', 'user', 'password', 'key', 'value', 'tokenUrl', 'authUrl', 'clientId', 'clientSecret', 'scope', 'audience', 'redirect'] as const

const checks = (v: unknown): Check[] =>
  (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').map((x) => ({
    on: x.on !== false, of: oneOf(x.of, ['status', 'time', 'json', 'header', 'body'] as const, 'status'), key: str(x.key), op: oneOf(x.op, ['eq', 'ne', 'lt', 'gt', 'has', 'exists'] as const, 'eq'), value: str(x.value),
  }))

/** Anything (a file from the repository, an agent's input) → a well-formed request. */
export function cleanRequest(v: any): Req {
  const d = newRequest()
  const timeout = Number(v?.timeout)
  return {
    id: /^[\w-]{1,64}$/.test(str(v?.id)) ? str(v.id) : d.id,
    name: str(v?.name), collection: str(v?.collection), folder: cleanFolder(str(v?.folder)),
    kind: oneOf(v?.kind, KINDS.map((k) => k.id), 'http'),
    method: (str(v?.method) || 'GET').toUpperCase(), url: str(v?.url),
    params: list(v?.params), headers: list(v?.headers), auth: cleanAuth(v?.auth, 'inherit'),
    bodyType: oneOf(v?.bodyType, ['none', 'json', 'text', 'xml', 'form', 'multipart'], 'none'),
    body: str(v?.body), fields: list(v?.fields), query: str(v?.query), variables: str(v?.variables),
    rpcMethod: str(v?.rpcMethod), proto: str(v?.proto), handshake: str(v?.handshake), socketPath: str(v?.socketPath), ack: v?.ack === true, captures: list(v?.captures), checks: checks(v?.checks), description: str(v?.description),
    timeout: timeout > 0 ? Math.min(600, timeout) : d.timeout,
    redirects: v?.redirects !== false, verifyTls: v?.verifyTls !== false, cookies: v?.cookies !== false,
  }
}

/** Relative, no "..": these become files, here and in the repository. */
export const isProtoPath = (p: string): boolean => /^[\w-][\w.-]*(\/[\w-][\w.-]*)*\.proto$/.test(p)
export const cleanFolder = (s: string): string => s.split('/').map((x) => x.trim()).filter(Boolean).join('/')
export const cleanVars = (v: unknown): Variable[] =>
  (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').map((x) => ({ name: str(x.name), value: str(x.value), ...(x.secret === true && { secret: true }) }))

export function cleanDoc(v: any): Doc {
  const id = (x: any) => (/^[\w-]{1,64}$/.test(str(x?.id)) ? str(x.id) : newId())
  const arr = (x: unknown): any[] => (Array.isArray(x) ? x : [])
  return {
    collections: arr(v?.collections).map((c) => ({ id: id(c), name: str(c.name), auth: cleanAuth(c.auth, 'none') })),
    requests: arr(v?.requests).map(cleanRequest),
    environments: arr(v?.environments).map((e) => ({ id: id(e), name: str(e.name), vars: cleanVars(e.vars) })),
    protos: arr(v?.protos).filter((p) => isProtoPath(str(p?.id))).map((p) => ({ id: str(p.id), text: str(p.text) })),
  }
}

// --- variables ---------------------------------------------------------------------

export const VAR = /\{\{\s*([$\w.-]+)\s*\}\}/g
const DYNAMIC: Record<string, () => string> = {
  $uuid: () => globalThis.crypto.randomUUID(),
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoDate: () => new Date().toISOString(),
  $randomInt: () => String(Math.floor(Math.random() * 1000)),
}
export const DYNAMIC_NAMES = Object.keys(DYNAMIC)

/** Replaces {{name}}; values may use other variables. Collects unknown and used names. */
export class Resolver {
  vars: Map<string, Variable>
  missing = new Set<string>()
  used = new Set<string>()
  constructor(vars: Variable[]) {
    this.vars = new Map(vars.filter((v) => v.name).map((v) => [v.name, v]))
  }
  text(s: string, depth = 0): string {
    return (s || '').replace(VAR, (m, name: string) => {
      if (DYNAMIC[name]) return DYNAMIC[name]()
      const v = this.vars.get(name)
      if (!v || (v.secret && !v.value)) {
        this.missing.add(name)
        return m
      }
      this.used.add(name)
      return depth < 6 ? this.text(v.value, depth + 1) : v.value
    })
  }
  usedSecrets(): string[] {
    return [...this.used].filter((n) => this.vars.get(n)?.secret)
  }
}

const byName = (a: string, b: string) => a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' })
/** A collection's requests, or a folder's, from top to bottom as the sidebar shows them. */
export function inOrder(all: Req[], collection: string, folder = ''): Req[] {
  const mine = all.filter((r) => r.collection === collection)
  const walk = (path: string): Req[] => {
    const under = path ? path + '/' : ''
    const subs = [...new Set(mine.filter((r) => r.folder.startsWith(under) && r.folder !== path).map((r) => r.folder.slice(under.length).split('/')[0]))].sort(byName)
    return [...subs.flatMap((s) => walk(under + s)), ...mine.filter((r) => r.folder === path).sort((a, b) => byName(a.name, b.name))]
  }
  return walk(folder)
}

/** The auth that applies: the request's own, or its collection's. */
export function effectiveAuth(r: Req, c?: Collection | null): Auth {
  return r.auth.type === 'inherit' ? (c?.auth.type === 'inherit' ? { type: 'none' } : c?.auth || { type: 'none' }) : r.auth
}

/** "data.items[0].token" (or "$.data…") in a parsed JSON value. */
export function jsonPath(value: unknown, path: string): unknown {
  const keys = path.trim().replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1').replace(/\[["']([^"']+)["']\]/g, '.$1').split('.').filter(Boolean)
  let v: any = value
  for (const k of keys) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, k)) return undefined
    v = v[k]
  }
  return v
}

// --- secrets -------------------------------------------------------------------------
// Secret environment values, and credentials typed straight into a request, stay
// on this computer: publicDoc() blanks them for the repository and for agents,
// restoreSecrets() puts the local ones back after a merge.

export const SECRET_NAME = /(pass(word|wd|phrase)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|^key$|^auth$)/i
// "Bearer {{token}}" holds no secret; "Bearer abc" does.
const literal = (s: string | undefined): boolean => !!s && s.replace(VAR, '').replace(/^\s*(bearer|basic|token)\b/i, '').trim() !== ''

/** The credentials typed in a JSON text: values under a telling name that aren't just {{variables}}. */
export const jsonSecrets = (text: string): string[] =>
  [...text.matchAll(/"([^"\\]+)"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|([^\s",{}[\]]+))/g)].filter((m) => SECRET_NAME.test(m[1])).map((m) => m[2] ?? m[3]).filter((v) => literal(v))

/** Every field that may hold a secret: [key, object, field, whether this text is one]. */
type Place = [key: string, o: any, field: string, secret: (text: string) => boolean]
function places(d: Doc): Place[] {
  const out: Place[] = []
  const auth = (id: string, a: Auth) => {
    if (a.type === 'bearer') out.push([`${id}/auth.token`, a, 'token', literal])
    if (a.type === 'oauth2') out.push([`${id}/auth.clientSecret`, a, 'clientSecret', literal], [`${id}/auth.password`, a, 'password', literal])
    if (a.type === 'basic') out.push([`${id}/auth.password`, a, 'password', literal])
    if (a.type === 'apikey') out.push([`${id}/auth.value`, a, 'value', literal])
  }
  for (const c of d.collections) auth(c.id, c.auth)
  for (const r of d.requests) {
    auth(r.id, r.auth)
    for (const f of ['params', 'headers', 'fields'] as const) for (const x of r[f]) if (SECRET_NAME.test(x.key)) out.push([`${r.id}/${f}.${x.key}`, x, 'value', literal])
    out.push([`${r.id}/handshake`, r, 'handshake', (text) => jsonSecrets(text).length > 0])
  }
  for (const e of d.environments) for (const v of e.vars) if (v.secret) out.push([`${e.id}/${v.name}`, v, 'value', Boolean])
  return out
}
const held = (d: Doc): Place[] => places(d).filter(([, o, f, secret]) => secret(o[f]))

export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

export function publicDoc(d: Doc): Doc {
  const out = clone(d)
  for (const [, o, f] of held(out)) o[f] = ''
  return out
}
export function secretsOf(d: Doc): Record<string, string> {
  return Object.fromEntries(held(d).map(([k, o, f]) => [k, o[f]]))
}
export function restoreSecrets(d: Doc, secrets: Record<string, string>): Doc {
  const out = clone(d)
  for (const [k, o, f] of places(out)) if (!o[f] && Object.hasOwn(secrets, k)) o[f] = secrets[k]
  return out
}

// --- JSON text --------------------------------------------------------------------------

/** Re-indents JSON without parsing numbers (big ids keep every digit) and tolerating {{variables}}. */
export function formatJson(text: string): string {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|\{\{[^{}]*\}\}|[{}[\],:]|[^\s{}[\],:"]+/g)
  if (!tokens) return text
  let out = ''
  let depth = 0
  const nl = () => '\n' + '  '.repeat(Math.max(0, depth))
  tokens.forEach((tk, i) => {
    if (tk === '{' || tk === '[') {
      const close = tk === '{' ? '}' : ']'
      out += tk
      if (tokens[i + 1] === close) return
      depth++
      out += nl()
    } else if (tk === '}' || tk === ']') {
      const open = tk === '}' ? '{' : '['
      if (tokens[i - 1] !== open) {
        depth--
        out += nl()
      }
      out += tk
    } else if (tk === ',') out += ',' + nl()
    else if (tk === ':') out += ': '
    else out += tk
  })
  return out
}
