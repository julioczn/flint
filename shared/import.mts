// Other apps' files → collections, requests and environments. Each format is
// read into the same tree (Source); build() turns it into Flint's model: what
// folders hand down (auth, headers, variables) goes to each request, since here
// a folder is only a path.
import { parse as parseYaml } from 'yaml'
import { AUTH_TEXTS, cleanDoc, isProtoPath, kv, newId, newRequest, SECRET_NAME } from './model.mts'
import type { Auth, Collection, Environment, KV, Proto, Req, Variable } from './model.mts'
import { splitUrl } from './importers.mts'
import { scriptCaptures } from './scripts.mts'
import { t } from './i18n.mts'

/** What could not be brought. */
export interface ImportNote { of?: string; text: string }
/** of: the collection an environment came with. */
export type ImportedEnv = Environment & { of?: string }
export interface Imported { collections: Collection[]; requests: Req[]; environments: ImportedEnv[]; protos: Proto[]; notes: ImportNote[] }
/** path: relative to what was picked, with "/". */
export interface SourceFile { path: string; text: string }

interface Node { name: string; auth?: Auth; headers?: KV[]; vars?: Variable[]; items?: Node[]; request?: Partial<Req>; /** Has scripts that can't come. */ scripts?: boolean; /** After-response code, which may be only captures. */ after?: string; description?: string; authLost?: string }
interface Source extends Node { items: Node[]; envs?: { name: string; vars: Variable[] }[]; protos?: Proto[]; notes?: string[] }

const arr = (v: unknown): any[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
export const empty = (): Imported => ({ collections: [], requests: [], environments: [], protos: [], notes: [] })
export function join(list: Imported[]): Imported {
  const out = empty()
  for (const x of list) for (const k of Object.keys(out) as (keyof Imported)[]) (out[k] as unknown[]).push(...x[k])
  return out
}

// --- variables ----------------------------------------------------------------------

const varName = (s: string): string => s.trim().replace(/[^\w.-]+/g, '_')
const DYNAMIC: Record<string, string> = { guid: '$uuid', randomuuid: '$uuid', uuid: '$uuid', timestamp: '$timestamp', isotimestamp: '$isoDate', dateiso: '$isoDate', randomint: '$randomInt' }
/** {{base url}} → {{base_url}}, {{$guid}} → {{$uuid}}. */
const fixVars = (s: string): string =>
  s.replace(/\{\{([^{}\n]+)\}\}/g, (m, raw: string) => {
    const n = raw.trim()
    if (/^[$#]/.test(n)) return DYNAMIC[n.slice(1).toLowerCase()] ? `{{${DYNAMIC[n.slice(1).toLowerCase()]}}}` : m
    return `{{${varName(n)}}}`
  })
/** Every text of a request, through f. */
function mapText(r: Partial<Req>, f: (s: string) => string): void {
  for (const k of ['url', 'body', 'query', 'variables', 'rpcMethod', 'handshake', 'socketPath'] as const) if (r[k]) r[k] = f(r[k]!)
  for (const k of ['params', 'headers', 'fields'] as const) for (const x of r[k] || []) { x.key = f(x.key); x.value = f(x.value) }
  if (r.auth) for (const k of AUTH_TEXTS) if (r.auth[k]) r.auth[k] = f(r.auth[k]!)
}
const variable = (name: unknown, value: unknown, secret = false): Variable => ({ name: str(name), value: str(value), ...((secret || SECRET_NAME.test(str(name))) && { secret: true }) })
const over = (base: Variable[], top: Variable[]): Variable[] => [...new Map([...base, ...top].filter((v) => v.name).map((v) => [v.name, v])).values()]

// --- tree → model --------------------------------------------------------------------

function build(s: Source): Imported {
  const collection: Collection = { id: newId(), name: s.name || t('Importada'), auth: s.auth || { type: 'none' } }
  const requests: Req[] = []
  const clean = (l: Variable[] = []) => l.map((v) => ({ ...v, name: varName(v.name), value: fixVars(v.value) }))
  let base = clean(s.vars)
  const taken = new Map(base.map((v) => [v.name, v.value]))
  for (const e of s.envs || []) for (const v of clean(e.vars)) if (!taken.has(v.name)) taken.set(v.name, v.value)
  const lost = new Set<string>()
  let scripts = 0
  let noAuth = 0
  let docs = 0

  // Variables of a folder: environments here are flat, so a name already used
  // with another value gets the folder's name in front, in its requests too.
  const scope = (node: Node, names: Map<string, string>): Map<string, string> => {
    if (!node.vars?.length) return names
    const out = new Map(names)
    for (const v of clean(node.vars)) {
      let name = v.name
      if (taken.has(name) && taken.get(name) !== v.value) name = varName(`${node.name}_${name}`)
      for (let i = 2; taken.has(name) && taken.get(name) !== v.value; i++) name = varName(`${node.name}_${v.name}_${i}`)
      if (!taken.has(name)) { taken.set(name, v.value); base = [...base, { ...v, name }] }
      out.set(v.name, name)
    }
    return out
  }
  const walk = (nodes: Node[], folder: string, auth: Auth | null, headers: KV[], names: Map<string, string>) => {
    for (const n of nodes) {
      const sc = scope(n, names)
      const saves = n.request && n.after ? scriptCaptures(n.after) : null
      if (n.scripts || (n.after?.trim() && !saves)) scripts++
      if (n.items && n.description?.trim()) docs++
      if (n.authLost) { noAuth++; lost.add(n.authLost) }
      const hs = [...headers.filter((h) => !n.headers?.some((x) => x.key.toLowerCase() === h.key.toLowerCase())), ...(n.headers || [])]
      if (n.items) {
        const a = n.auth && n.auth.type !== 'inherit' ? n.auth : auth
        walk(n.items, `${folder}/${n.name.replace(/\//g, '-')}`, a, hs, sc)
        continue
      }
      if (!n.request) continue
      const own = n.request.headers || []
      const r = structuredClone({
        ...n.request, name: n.name, collection: collection.id, folder: folder.slice(1), description: (n.description || '').trim(),
        captures: [...(n.request.captures || []), ...(saves || []).map((c) => ({ ...c, key: varName(c.key) }))],
        headers: [...hs.filter((h) => !own.some((x) => x.key.toLowerCase() === h.key.toLowerCase())), ...own],
        auth: n.auth && n.auth.type !== 'inherit' ? n.auth : auth || { type: 'inherit' as const },
      })
      mapText(r, (x) => fixVars(x).replace(/\{\{([\w.-]+)\}\}/g, (m, v: string) => (sc.has(v) ? `{{${sc.get(v)}}}` : m)))
      // The body type sets these by itself.
      if (r.bodyType && !['none', 'text'].includes(r.bodyType)) r.headers = r.headers.filter((h) => h.key.toLowerCase() !== 'content-type' || (!/^(multipart\/form-data|application\/x-www-form-urlencoded)/i.test(h.value) && !/^application\/(json|xml)$/i.test(h.value.trim())))
      requests.push(newRequest(r))
    }
  }
  if (s.scripts || s.after?.trim()) scripts++
  if (s.description?.trim()) docs++
  if (s.authLost) { noAuth++; lost.add(s.authLost) }
  walk(s.items, '', null, s.headers || [], new Map())
  const auths = { auth: collection.auth }
  mapText(auths, fixVars)

  const envs = (s.envs || []).map((e) => ({ name: s.envs!.length > 1 || e.name !== s.name ? `${s.name} · ${e.name}` : e.name, vars: over(base, clean(e.vars)) }))
  if (!envs.length && base.length) envs.push({ name: collection.name, vars: base })
  const notes = [...(s.notes || [])]
  if (scripts) notes.push(t('{name}: {n} script não veio|{name}: {n} scripts não vieram', { name: collection.name, n: scripts }))
  if (noAuth) notes.push(t('{name}: configure de novo a autenticação {types}', { name: collection.name, types: [...lost].join(', ') }))
  if (docs) notes.push(t('{name}: a descrição de {n} pasta ou collection não veio|{name}: a descrição de {n} pastas ou collections não veio', { name: collection.name, n: docs }))
  const text = JSON.stringify(requests.map((r) => ({ ...r, description: '' })))
  if (/\{%|\$\{\[/.test(text)) notes.push(t('{name}: há funções de modelo que o Flint não executa; procure por {what}', { name: collection.name, what: text.includes('{%') ? '{%' : '${[' }))
  const doc = cleanDoc({ collections: [collection], requests, environments: envs.map((e) => ({ id: newId(), ...e })), protos: s.protos })
  return { ...doc, environments: doc.environments.map((e) => ({ ...e, of: collection.id })), notes: notes.map((text) => ({ of: collection.id, text })) }
}
const loose = (envs: { name: string; vars: Variable[] }[]): Imported => ({
  ...empty(),
  environments: envs.map((e) => ({ id: newId(), name: e.name || t('Importado'), vars: over([], e.vars.map((v) => ({ ...v, name: varName(v.name), value: fixVars(v.value) }))) })),
})

// --- pieces shared by the formats ------------------------------------------------------

/** Rows of { name | key, value, disabled | enabled | active | isDisabled }. */
const rows = (l: unknown): KV[] =>
  arr(l).filter((h) => h && typeof h === 'object').map((h) => kv(str(h.key ?? h.name), str(h.value), !(h.disabled || h.isDisabled || h.enabled === false || h.active === false))).filter((h) => h.key || h.value)
const file = (key: unknown, path: unknown, on = true): KV => ({ ...kv(str(key), str(path), on), file: true })
/** /users/:id and /users/{id} → the value, or {{id}}. */
function pathVars(url: string, list: { name: string; value: string }[]): string {
  for (const { name, value } of list) {
    const n = name.replace(/[^\w]/g, '\\$&')
    const by = () => value || `{{${varName(name)}}}`
    url = url.replace(new RegExp(`(?<=/):${n}(?=[/?#.]|$)`, 'g'), by).replace(new RegExp(`(?<!\\{)\\{${n}\\}(?!\\})`, 'g'), by)
  }
  return url
}
const isJson = (s: string): boolean => /^\s*[{[]/.test(s)
function rawBody(text: unknown, type = ''): Partial<Req> {
  const body = str(text)
  if (!body.trim()) return {}
  return { body, bodyType: /json/i.test(type) || (!type && isJson(body)) ? 'json' : /xml/i.test(type) || (!type && /^\s*</.test(body)) ? 'xml' : 'text' }
}
function gql(v: any): Partial<Req> {
  if (typeof v === 'string') try { v = JSON.parse(v) } catch { v = { query: v } }
  const vars = v?.variables
  return { kind: 'graphql', query: str(v?.query), variables: typeof vars === 'string' ? vars : vars && Object.keys(vars).length ? JSON.stringify(vars, null, 2) : '' }
}
/** The URL and its query: rows given by the app win over what the URL repeats. */
function address(raw: string, params: KV[]): Partial<Req> {
  const s = splitUrl(raw)
  return { url: s.url, params: [...s.params.filter((p) => !params.some((x) => x.key === p.key)), ...params] }
}
/** Auth by type and fields. Unknown types can't be kept: said in the notes. */
function auth(type: unknown, a: any): Pick<Node, 'auth' | 'authLost'> {
  const k = str(type).toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!k || k === 'inherit') return {}
  if (k === 'none' || k === 'noauth') return { auth: { type: 'none' } }
  if (k === 'bearer') return { auth: { type: 'bearer', token: str(typeof a === 'object' ? a?.token : a) } }
  if (k === 'basic') return { auth: { type: 'basic', user: str(a?.username), password: str(a?.password) } }
  if (k === 'apikey') return { auth: { type: 'apikey', key: str(a?.key), value: str(a?.value), in: /query/i.test(str(a?.in ?? a?.addTo ?? a?.placement ?? a?.location)) ? 'query' : 'header' } }
  if (k === 'oauth2') return oauth2(a) || { auth: { type: 'none' }, authLost: 'OAuth 2' }
  return { auth: { type: 'none' }, authLost: str(type) }
}
/** Each app names the same fields its own way. */
function oauth2(a: any): Pick<Node, 'auth'> | null {
  const v: Record<string, string> = {}
  for (const [k, x] of Object.entries({ ...a, ...a?.grantTypeInfo })) if (typeof x === 'string') v[k.toLowerCase().replace(/[^a-z0-9]/g, '')] = x
  const kind = (v.granttype || '').toLowerCase().replace(/[^a-z]/g, '')
  const grant = /^clientcredentials/.test(kind) ? 'client' : /^authorizationcode/.test(kind) || (!kind && (v.authurl || v.authorizationurl)) ? 'code' : /^password/.test(kind) ? 'password' : null
  if (!grant) return null
  const place = v.clientauthentication || v.credentialsplacement || v.credentials || ''
  const back = v.redirecturl || v.redirecturi || v.callbackurl || ''
  return {
    auth: {
      type: 'oauth2', grant, tokenUrl: v.accesstokenurl || v.tokenendpoint || v.tokenurl || '', authUrl: v.authurl || v.authorizationurl || v.authendpoint || '',
      clientId: v.clientid || '', clientSecret: v.clientsecret || '', clientIn: a?.credentialsInBody === true || /body/i.test(place) ? 'body' : 'header',
      scope: v.scope || v.scopes || '', audience: v.audience || '', user: v.username || '', password: v.password || '',
      // Another app's page can't bring the answer here.
      ...(/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(back) && { redirect: back }),
    },
  }
}

// --- Postman -----------------------------------------------------------------------------

function postmanAuth(a: any): Pick<Node, 'auth' | 'authLost'> {
  const src = a?.[a?.type]
  return auth(a?.type, Array.isArray(src) ? Object.fromEntries(src.map((x: any) => [x.key, x.value])) : src)
}
const postmanVars = (l: unknown): Variable[] => arr(l).filter((v) => v?.key && v.enabled !== false && !v.disabled).map((v) => variable(v.key, v.value, v.type === 'secret'))
const postmanCode = (events: unknown, which: RegExp): string => arr(events).filter((e) => which.test(str(e?.listen))).map((e) => (Array.isArray(e?.script?.exec) ? e.script.exec.join('\n') : str(e?.script?.exec))).join('\n').trim()
const postmanScripts = (events: unknown): Pick<Node, 'scripts' | 'after'> => ({ scripts: !!postmanCode(events, /^(?!test$)/), after: postmanCode(events, /^test$/) })
const docOf = (d: any): string => str(typeof d === 'object' ? d?.content : d)

function postman(json: any): Imported {
  const node = (it: any): Node => {
    const base = { name: str(it.name), ...postmanScripts(it.event), description: docOf(it.description) }
    if (Array.isArray(it.item)) return { ...base, ...postmanAuth(it.auth), items: it.item.map(node) }
    const r = typeof it.request === 'string' ? { url: it.request, method: 'GET' } : it.request || {}
    const raw = typeof r.url === 'string' ? r.url : str(r.url?.raw)
    const b = r.body
    const lang = b?.options?.raw?.language
    const body: Partial<Req> =
      b?.mode === 'raw' ? rawBody(b.raw, lang === 'text' ? '' : lang)
      : b?.mode === 'urlencoded' ? { bodyType: 'form', fields: rows(b.urlencoded) }
      : b?.mode === 'formdata' ? { bodyType: 'multipart', fields: arr(b.formdata).map((f) => (f.type === 'file' ? file(f.key, [f.src].flat()[0], !f.disabled) : rows([f])[0])).filter(Boolean) }
      : b?.mode === 'graphql' ? gql(b.graphql) : {}
    const a = address(raw, rows(r.url?.query))
    return {
      ...base, name: base.name || raw, ...postmanAuth(r.auth), description: docOf(r.description) || base.description,
      request: { method: str(r.method || 'GET').toUpperCase(), ...a, url: pathVars(a.url!, arr(r.url?.variable).map((v) => ({ name: str(v.key), value: str(v.value) }))), headers: rows(r.header), ...body },
    }
  }
  return build({ name: str(json.info?.name) || 'Postman', ...postmanAuth(json.auth), ...postmanScripts(json.event), description: docOf(json.info?.description), vars: postmanVars(json.variable), items: json.item.map(node) })
}
const postmanEnv = (json: any): Imported => loose([{ name: str(json.name) || 'Postman', vars: postmanVars(json.values) }])

// --- Insomnia ------------------------------------------------------------------------------
// The same records in the app's own files, in exports up to v4 and, nested, in v5.

/** {{ _.a.b }}, {{ _['a'] }} and {{ vault.a }} → {{a.b}}; {% uuid %} → {{$uuid}}. */
const nunjucks = (s: string): string =>
  s.replace(/\{\{\s*(?:_|vault)?((?:\.?[\w-]+|\[\s*['"]?[^\]'"]+['"]?\s*\])+)\s*\}\}/g, (_m, p: string) => `{{${varName(p.replace(/\[\s*['"]?([^\]'"]+)['"]?\s*\]/g, '.$1').replace(/^\./, ''))}}}`)
    .replace(/\{%\s*uuid\b[^%]*%\}/g, '{{$uuid}}')
    .replace(/\{%\s*(now|timestamp)\b([^%]*)%\}/g, (m, _n, args: string) => (/unix/.test(args) ? '{{$timestamp}}' : /millis|custom/.test(args) ? m : '{{$isoDate}}'))
function flat(v: any, prefix = ''): [string, string][] {
  return Object.entries(v || {}).flatMap(([k, x]) => (x && typeof x === 'object' ? flat(x, `${prefix}${k}.`) : [[prefix + k, nunjucks(str(x))] as [string, string]]))
}
function insomniaVars(e: any): Variable[] {
  const { __insomnia_vault: _v, ...data } = e?.data || e?.environment || {}
  const pairs = arr(e?.kvPairData ?? e?.environmentKeyValueData)
  const off = new Set(pairs.filter((p) => p.enabled === false).map((p) => p.name))
  return [
    ...flat(data).filter(([k]) => !off.has(k)).map(([k, v]) => variable(k, v, arr(e?.confidentialKeys).includes(k))),
    // Vault secrets are encrypted with a key only Insomnia has: the name comes, the value doesn't.
    ...pairs.filter((p) => p.type === 'secret' && p.enabled !== false).map((p) => variable(p.name, '', true)),
  ]
}

export function insomnia(resources: any[]): Imported {
  const kids = new Map<string, any[]>()
  const kind = (r: any): string => str(r._type || r.type).toLowerCase().replace(/_/g, '')
  for (const r of resources) kids.set(str(r.parentId), [...(kids.get(str(r.parentId)) || []), r])
  const of = (id: string, ...kinds: string[]) => (kids.get(id) || []).filter((r) => kinds.includes(kind(r))).sort((a, b) => (a.metaSortKey ?? 0) - (b.metaSortKey ?? 0))
  const protoName = (p: any) => str(p.name).replace(/[^\w.-]/g, '_').replace(/(\.proto)?$/, '.proto')
  const protos = new Map(resources.filter((r) => kind(r) === 'protofile').map((p) => [p._id, p]))
  const seen = new Set<string>()
  const code = (r: any) => ({ scripts: !!str(r.preRequestScript).trim(), after: str(r.afterResponseScript), description: str(r.description) })
  const authOf = (a: any) => (a?.disabled ? {} : auth(a?.type, a))

  const node = (r: any): Node[] => {
    if (seen.has(r._id)) return []
    seen.add(r._id)
    const common = { name: str(r.name) || str(r.url), ...authOf(r.authentication), ...code(r) }
    const k = kind(r)
    if (k === 'requestgroup') return [{ ...common, headers: rows(r.headers), vars: insomniaVars(r), items: children(r._id) }]
    const params = rows(r.parameters)
    const url = pathVars(str(r.url), arr(r.pathParameters).map((p) => ({ name: str(p.name), value: str(p.value) })))
    if (k === 'socketiorequest') {
      const p = r.payload ?? of(r._id, 'socketiopayload')[0] ?? {}
      const args = arr(p.args).map((a) => str(a?.value)).filter((v) => v.trim()).map((v) => (/^\s*([[{"]|\{\{|-?\d+(\.\d+)?\s*$|(true|false|null)\s*$)/.test(v) ? v.trim() : JSON.stringify(v)))
      // A list is one argument per item: one that is itself a list needs the brackets around it.
      return [{ ...common, request: { kind: 'socketio', ...address(url, params), headers: rows(r.headers), rpcMethod: str(p.eventName), ack: p.ack === true, socketPath: str(r.settingPath), body: args.length === 1 && !args[0].startsWith('[') ? args[0] : args.length ? `[${args.join(', ')}]` : '' } }]
    }
    if (k === 'websocketrequest') return [{ ...common, request: { kind: 'ws', ...address(url, params), headers: rows(r.headers), body: str(r.payload ?? of(r._id, 'websocketpayload')[0]?.value) } }]
    if (k === 'grpcrequest') {
      const p = protos.get(r.protoFileId)
      return [{ ...common, request: { kind: 'grpc', url, rpcMethod: str(r.protoMethodName).replace(/^\//, ''), body: str(r.body?.text), headers: rows(r.metadata), proto: p ? protoName(p) : '' } }]
    }
    const b = r.body || {}
    const type = str(b.mimeType)
    const body: Partial<Req> =
      /graphql/.test(type) ? gql(b.text)
      : /x-www-form-urlencoded/.test(type) && b.params ? { bodyType: 'form', fields: rows(b.params) }
      : /^multipart/.test(type) ? { bodyType: 'multipart', fields: arr(b.params).map((f) => (f.type === 'file' ? file(f.name, f.fileName, !f.disabled) : rows([f])[0])).filter(Boolean) }
      : rawBody(b.text, type)
    return [{ ...common, request: { method: str(r.method || 'GET').toUpperCase(), ...address(url, params), headers: rows(r.headers), ...body, ...(r.settingFollowRedirects === 'off' && { redirects: false }) } }]
  }
  const children = (id: string): Node[] => of(id, 'requestgroup', 'request', 'grpcrequest', 'websocketrequest', 'socketiorequest').flatMap(node)
  const texts = (s: Source): Source => {
    const each = (n: Node) => {
      if (n.request) mapText(n.request, nunjucks)
      const own = { auth: n.auth, headers: n.headers }
      mapText(own, nunjucks)
      n.items?.forEach(each)
    }
    each(s)
    return s
  }

  return join(resources.filter((r) => kind(r) === 'workspace').map((w) => {
    const base = of(w._id, 'environment')
    const subs = base.flatMap((b) => of(b._id, 'environment'))
    const vars = base.flatMap(insomniaVars)
    const envs = subs.map((e) => ({ name: str(e.name), vars: insomniaVars(e) }))
    if (w.scope === 'environment') return loose((envs.length ? envs : [{ name: '', vars: [] }]).map((e) => ({ name: [str(w.name), e.name].filter(Boolean).join(' · '), vars: over(vars, e.vars) })))
    const items = children(w._id)
    // Design documents, mock servers and workspaces never used.
    if (!items.length) return empty()
    return build(texts({
      name: str(w.name) || 'Insomnia', ...authOf(w.authentication), headers: rows(w.headers), ...code(w), vars, envs, items,
      protos: of(w._id, 'protofile').map((p) => ({ id: protoName(p), text: str(p.protoText) })).filter((p) => isProtoPath(p.id)),
    }))
  }))
}

function insomniaV5(d: any): Imported {
  const out: any[] = []
  let n = 0
  const wrk = d.meta?.id || 'wrk'
  const add = (r: any, parentId: string, type: string) => {
    const _id = r.meta?.id || `${type}${++n}`
    out.push({ ...r, _id, parentId, type, metaSortKey: r.meta?.sortKey ?? ++n, preRequestScript: r.scripts?.preRequest, afterResponseScript: r.scripts?.afterResponse, description: r.description ?? r.meta?.description, settingFollowRedirects: r.settings?.followRedirects })
    return _id
  }
  const walk = (l: unknown, parent: string) => {
    for (const r of arr(l)) {
      const id = str(r.meta?.id)
      if (Array.isArray(r.children) || id.startsWith('fld')) walk(r.children, add(r, parent, 'RequestGroup'))
      else if (id.startsWith('ws-req')) add({ ...r, payload: r.body?.value }, parent, 'WebSocketRequest')
      else if (id.startsWith('greq') || r.protoMethodName !== undefined) add(r, parent, 'GrpcRequest')
      else if (id.startsWith('socketio')) add({ ...r, payload: r.body, settingPath: r.settings?.path }, parent, 'SocketIORequest')
      else add(r, parent, 'Request')
    }
  }
  out.push({ ...d, _id: wrk, type: 'Workspace', scope: str(d.type).startsWith('environment') ? 'environment' : 'collection', preRequestScript: d.scripts?.preRequest, afterResponseScript: d.scripts?.afterResponse, description: d.description ?? d.meta?.description })
  walk(d.collection, wrk)
  if (d.environments) {
    const base = add(d.environments, wrk, 'Environment')
    for (const e of arr(d.environments.subEnvironments)) add(e, base, 'Environment')
  }
  return insomnia(out)
}

// --- Bruno --------------------------------------------------------------------------------------
// .bru and OpenCollection (.yml) files become what Bruno's own JSON export holds.

type Pair = { name: string; value: string; enabled: boolean }
/** The blocks of a .bru file: "headers", "body:json", "vars:secret"… */
export function bru(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let name = ''
  let lines: string[] = []
  let end = ''
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (!end) {
      const m = /^([\w:-]+)\s*([{[])\s*$/.exec(line)
      if (m) { name = m[1]; lines = []; end = m[2] === '{' ? '}' : ']' }
    } else if (line.trimEnd() === end) { out.set(name, lines); end = '' } else lines.push(line.replace(/^ {2}/, ''))
  }
  return out
}
function bruPairs(lines: string[] = []): Pair[] {
  const out: Pair[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(~?)(?:"((?:\\.|[^"\\])*)"|([^:]*?))\s*:\s?(.*)$/.exec(lines[i])
    if (!m) continue // blank, or an annotation
    let value = m[4].trim()
    if (value.startsWith("'''")) {
      const block = [value.slice(3)]
      while (!block[block.length - 1].includes("'''") && i + 1 < lines.length) block.push(lines[++i].replace(/^ {2}/, ''))
      value = block.join('\n').replace(/'''[^\n]*$/, '').replace(/^\n|\n\s*$/g, '')
    } else if (value === '[') while (i + 1 < lines.length && lines[++i].trim() !== ']');
    out.push({ name: m[2] !== undefined ? m[2].replace(/\\"/g, '"') : m[3].trim(), value, enabled: !m[1] })
  }
  return out
}
const dict = (lines?: string[]): Record<string, string> => Object.fromEntries(bruPairs(lines).map((p) => [p.name, p.value]))
const METHOD_BLOCKS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'connect', 'trace', 'http']

function bruRequest(text: string): any {
  const b = bru(text)
  const meta = dict(b.get('meta'))
  const body = (k: string) => (b.get(`body:${k}`) || []).join('\n')
  const block = METHOD_BLOCKS.find((m) => b.has(m))
  const head = dict(b.get(block || (b.has('grpc') ? 'grpc' : 'ws')))
  const mode = head.auth || dict(b.get('auth')).mode || (block ? 'none' : 'inherit')
  const files = (l: Pair[]) => l.map((p) => { const m = /^@file\((.*?)\)/.exec(p.value); return m ? { ...p, type: 'file', value: m[1].split('|')[0] } : p })
  return {
    type: b.has('grpc') ? 'grpc' : b.has('ws') ? 'ws' : meta.type === 'graphql' ? 'graphql' : 'http', name: meta.name, seq: Number(meta.seq) || 0,
    request: {
      url: head.url, method: b.has('grpc') ? head.method : block === 'http' ? head.method : block,
      headers: bruPairs(b.get(b.has('metadata') ? 'metadata' : 'headers')),
      params: [...bruPairs(b.get('params:query') || b.get('query')).map((p) => ({ ...p, type: 'query' })), ...bruPairs(b.get('params:path')).map((p) => ({ ...p, type: 'path' }))],
      auth: { mode, [mode]: dict(b.get(`auth:${mode}`)) },
      body: {
        mode: head.body, json: body('json') || (b.get('body') || []).join('\n'), text: body('text'), xml: body('xml'), sparql: body('sparql'),
        formUrlEncoded: bruPairs(b.get('body:form-urlencoded')), multipartForm: files(bruPairs(b.get('body:multipart-form'))),
        graphql: { query: body('graphql'), variables: body('graphql:vars') },
        grpc: [{ content: dict(b.get('body:grpc')).content }], ws: [{ content: dict(b.get('body:ws')).content }],
      },
      vars: { req: bruPairs(b.get('vars:pre-request')), res: bruPairs(b.get('vars:post-response')) },
      script: { req: (b.get('script:pre-request') || []).join('\n'), res: (b.get('script:post-response') || []).join('\n') },
      tests: (b.get('tests') || []).join('\n'), docs: (b.get('docs') || []).join('\n'),
    },
  }
}
function bruEnv(name: string, text: string): any {
  const b = bru(text)
  return { name, variables: [...bruPairs(b.get('vars')), ...(b.get('vars:secret') || []).map((l) => l.trim().replace(/,$/, '')).filter(Boolean).map((n) => ({ name: n.replace(/^~/, ''), value: '', enabled: !n.startsWith('~'), secret: true }))] }
}
const ocCode = (l: unknown) => {
  const of = (after: boolean) => arr(l).filter((s) => (s.type === 'after-response') === after).map((s) => str(s.code)).join('\n')
  return { req: of(false), res: of(true) }
}
/** An OpenCollection item: { info, http | graphql | grpc | websocket, runtime }. */
function ocItem(d: any): any {
  const type = str(d.info?.type) || (d.graphql ? 'graphql' : d.grpc ? 'grpc' : d.websocket ? 'websocket' : d.http ? 'http' : 'folder')
  const h = d.http || d.graphql || d.grpc || d.websocket || d.request || {}
  const list = (l: unknown) => arr(l).map((x) => ({ ...x, value: Array.isArray(x.value) ? str(x.value[0]) : str(x.value?.data ?? x.value), enabled: x.disabled !== true }))
  const b = h.body || {}
  const message = (m: any) => [{ content: str(Array.isArray(m) ? (m[0]?.message?.data ?? m[0]?.message) : (m?.data ?? m)) }]
  const mode = ({ 'form-urlencoded': 'formUrlEncoded', 'multipart-form': 'multipartForm' } as Record<string, string>)[b.type] || b.type
  const a = typeof h.auth === 'string' ? { type: h.auth } : h.auth
  return {
    type: type === 'websocket' ? 'ws' : type, name: d.info?.name, seq: d.info?.seq || 0, ...(Array.isArray(d.items) && { items: d.items.map(ocItem) }),
    request: {
      url: h.url, method: h.method || (type === 'graphql' ? 'POST' : 'GET'), headers: list(h.headers || h.metadata), params: list(h.params),
      auth: a && { mode: a.type, [a.type]: a },
      body: { mode: type === 'graphql' ? 'graphql' : mode, [mode]: Array.isArray(b.data) ? list(b.data) : b.data, graphql: Array.isArray(b) ? b[0]?.body : b, grpc: message(h.message), ws: message(h.message) },
      vars: { req: list(h.variables || d.runtime?.variables), res: [] },
      script: ocCode(d.runtime?.scripts || h.scripts), docs: str(typeof d.docs === 'object' ? d.docs?.content : d.docs),
    },
  }
}
const ocEnv = (d: any): any => ({ name: str(d.name), variables: arr(d.variables).map((v) => ({ name: v.name, value: v.secret ? '' : str(v.value?.data ?? v.value), enabled: v.disabled !== true, secret: v.secret === true })) })

function brunoJson(d: any): Imported {
  const vars = (l: unknown) => arr(l).filter((v) => v.enabled !== false).map((v) => variable(v.name, v.value, v.secret === true))
  const shared = (r: any): Pick<Node, 'auth' | 'authLost' | 'vars' | 'scripts' | 'after' | 'description'> => ({
    ...auth(r?.auth?.mode, r?.auth?.[r?.auth?.mode]), vars: vars(r?.vars?.req),
    scripts: !!(str(r?.script?.req) + str(r?.tests)).trim(), after: str(r?.script?.res), description: str(r?.docs),
  })
  const sorted = (l: any[]) => [...l].sort((a, b) => Number(!!b.items) - Number(!!a.items) || (a.seq || 0) - (b.seq || 0))
  const node = (it: any): Node[] => {
    if (Array.isArray(it.items) && (it.type === 'folder' || !it.request?.url)) {
      const r = it.root?.request || it.request
      return [{ name: str(it.name), ...shared(r), headers: rows(r?.headers), items: sorted(it.items).flatMap(node) }]
    }
    const type = str(it.type).replace(/-request$/, '')
    if (!['http', 'graphql', 'grpc', 'ws'].includes(type)) return []
    const r = it.request || {}
    const b = r.body || {}
    const query = arr(r.params).filter((p) => p.type !== 'path')
    const a = address(str(r.url), rows(query))
    a.url = pathVars(a.url!, arr(r.params).filter((p) => p.type === 'path').map((p) => ({ name: str(p.name), value: str(p.value) })))
    const body: Partial<Req> =
      type === 'grpc' ? { kind: 'grpc', rpcMethod: str(r.method).replace(/^\//, ''), body: str(b.grpc?.[0]?.content) }
      : type === 'ws' ? { kind: 'ws', body: str(b.ws?.[0]?.content) }
      : type === 'graphql' || b.mode === 'graphql' ? gql(b.graphql)
      : b.mode === 'formUrlEncoded' || b.mode === 'form-urlencoded' ? { bodyType: 'form', fields: rows(b.formUrlEncoded) }
      : b.mode === 'multipartForm' || b.mode === 'multipart-form' ? { bodyType: 'multipart', fields: arr(b.multipartForm).map((f) => (f.type === 'file' ? file(f.name, [f.value].flat()[0], f.enabled !== false) : rows([f])[0])).filter(Boolean) }
      : ['json', 'text', 'xml', 'sparql'].includes(b.mode) ? rawBody(b[b.mode], b.mode === 'sparql' ? 'text' : b.mode) : {}
    // "token: res.body.data.token" runs after the response: a capture.
    const captures = arr(r.vars?.res).flatMap((v) => { const m = /^\$?res\.body\.([\w.[\]]+)$/.exec(str(v.value)); return m ? [kv(varName(str(v.name).replace(/^@/, '')), m[1], v.enabled !== false)] : [] })
    return [{ name: str(it.name) || a.url, ...shared(r), request: { ...(type === 'http' || type === 'graphql' ? { method: str(r.method || 'GET').toUpperCase() } : {}), ...a, headers: rows(r.headers), captures, ...body } }]
  }
  const root = d.root?.request
  return build({ name: str(d.name) || 'Bruno', ...shared(root), headers: rows(root?.headers), envs: arr(d.environments).map((e) => ({ name: str(e.name), vars: vars(e.variables) })), items: sorted(arr(d.items)).flatMap(node) })
}

/** A Bruno collection's folder, bruno.json or opencollection.yml at its root. */
function brunoFolder(files: SourceFile[], fallback: string): Imported {
  const yml = files.some((f) => f.path === 'opencollection.yml')
  const read = (p: string) => files.find((f) => f.path === p)?.text
  const oc = yml ? parseYaml(read('opencollection.yml')!) : null
  const root: any = { items: [] }
  const folders = new Map<string, any>([['', root]])
  const folder = (dir: string): any => {
    if (!folders.has(dir)) {
      const f = { type: 'folder', name: dir.split('/').pop(), seq: 0, items: [] }
      folders.set(dir, f)
      folder(dir.split('/').slice(0, -1).join('/')).items.push(f)
    }
    return folders.get(dir)
  }
  const environments: any[] = arr(oc?.config?.environments).map(ocEnv)
  const bad: string[] = []
  for (const { path, text } of files) {
    const parts = path.split('/')
    const name = parts.pop()!
    const dir = parts.join('/')
    if (path === 'opencollection.yml' || !(yml ? /\.ya?ml$/ : /\.bru$/).test(name) || name === 'workspace.yml') continue
    const stem = name.replace(/\.\w+$/, '')
    try {
      if (dir === 'environments') environments.push(yml ? { ...ocEnv(parseYaml(text)), name: stem } : bruEnv(stem, text))
      else if (name === 'collection.bru') root.root = bruRequest(text)
      else if (stem === 'folder') {
        const f = yml ? ocItem(parseYaml(text)) : bruRequest(text)
        const at = folder(dir)
        Object.assign(at, { name: f.name || at.name, seq: f.seq, request: { ...f.request, url: undefined } })
      } else {
        const it = yml ? ocItem(parseYaml(text)) : bruRequest(text)
        folder(dir).items.push({ ...it, name: it.name || stem })
      }
    } catch { bad.push(path) }
  }
  if (oc) { root.root = ocItem({ ...oc, info: { type: 'folder' } }); root.items.push(...arr(oc.items).map(ocItem)) }
  // {{process.env.X}} reads the collection's .env file.
  const env = Object.fromEntries((read('.env') || '').split(/\r?\n/).flatMap((l) => { const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$/.exec(l); return m ? [[m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]] : [] }))
  const used = [...new Set([...files.map((f) => f.text).join('\n').matchAll(/\{\{\s*process\.env\.([\w.-]+)\s*\}\}/g)].map((m) => m[1]))]
  if (used.length) {
    root.root ??= { request: {} }
    root.root.request.vars = { ...root.root.request.vars, req: [...arr(root.root.request.vars?.req), ...used.map((n) => ({ name: `process.env.${n}`, value: env[n] ?? '', secret: true }))] }
  }
  let name = str(oc?.info?.name)
  if (!name) try { name = str(JSON.parse(read('bruno.json') || '{}').name) } catch {}
  const out = brunoJson({ ...root, name: name || fallback, environments })
  if (bad.length) out.notes.push({ of: out.collections[0].id, text: t('{name}: não consegui ler {files}', { name: name || fallback, files: bad.slice(0, 5).join(', ') + (bad.length > 5 ? '…' : '') }) })
  return out
}

// --- Thunder Client --------------------------------------------------------------------------------

function thunder(cols: any[], requests: any[] | null): Imported {
  return join(cols.map((c) => {
    const list = arr(requests ? requests.filter((r) => r.colId === c._id) : c.requests)
    const folders = arr(c.folders)
    const seen = new Set<string>()
    const byOrder = (a: any, b: any) => (a.sortNum || 0) - (b.sortNum || 0)
    const shared = (s: any): Partial<Node> => ({ ...auth(s?.auth?.type, s?.auth?.[s?.auth?.type]), headers: rows(s?.headers) })
    const base = str(c.settings?.options?.baseUrl)
    const request = (r: any): Node => {
      const b = r.body || {}
      const raw = base && !/^(\w+:\/\/|\{\{)/.test(str(r.url)) ? `${base.replace(/\/$/, '')}/${str(r.url).replace(/^\//, '')}` : str(r.url)
      const a = address(raw, rows(arr(r.params).filter((p) => !p.isPath)))
      const body: Partial<Req> =
        b.type === 'graphql' ? gql(b.graphql) : b.type === 'formencoded' ? { bodyType: 'form', fields: rows(b.form) }
        : b.type === 'formdata' ? { bodyType: 'multipart', fields: [...rows(b.form), ...arr(b.files).map((f) => file(f.name, f.value, !f.isDisabled))] }
        : b.type === 'binary' ? {} : rawBody(b.raw, b.type)
      return { name: str(r.name) || raw, ...auth(r.auth?.type, r.auth?.[r.auth?.type]), scripts: !!(str(r.preReq?.script) + str(r.postReq?.script)).trim(), description: str(r.docs), request: { method: str(r.method || 'GET').toUpperCase(), ...a, url: pathVars(a.url!, arr(r.params).filter((p) => p.isPath).map((p) => ({ name: str(p.name), value: str(p.value) }))), headers: rows(r.headers), ...body } }
    }
    const level = (parent: string): Node[] => [
      ...folders.filter((f) => str(f.containerId) === parent && !seen.has(f._id)).sort(byOrder).map((f) => { seen.add(f._id); return { name: str(f.name), ...shared(f.settings), items: level(f._id) } }),
      ...list.filter((r) => str(r.containerId) === parent).sort(byOrder).map(request),
    ]
    return build({ name: str(c.colName || c.collectionName) || 'Thunder Client', ...shared(c.settings), items: level('') })
  }))
}
const thunderEnvs = (l: any[]): Imported => loose(l.filter((e) => arr(e.data).length).map((e) => ({ name: str(e.name), vars: arr(e.data).filter((v) => !v.isDisabled).map((v) => variable(v.name, v.value)) })))

// --- Yaak ---------------------------------------------------------------------------------------------

/** resources: as in Yaak's export; the app's database gives the same (electron/lib/apps.cts). */
export function yaak(d: any): Imported {
  const tpl = (v: any): any => JSON.parse(JSON.stringify(v ?? null).replace(/\$\{\[\s*([\w.-]+)\s*\]\}/g, '{{$1}}'))
  const at = (r: any) => str(r.folderId)
  const by = (a: any, b: any) => (a.sortPriority || 0) - (b.sortPriority || 0)
  const all = Object.fromEntries(['workspaces', 'environments', 'folders', 'httpRequests', 'grpcRequests', 'websocketRequests'].map((k) => [k, arr(d[k]).filter((x) => !x.deletedAt).map(tpl).sort(by)])) as Record<string, any[]>
  const vars = (e: any) => arr(e.variables).filter((v) => v.enabled !== false && v.name).map((v) => (/\$\{\[\s*secure\(/.test(str(v.value)) ? variable(v.name, '', true) : variable(v.name, v.value)))
  const shared = (r: any): Partial<Node> => ({ ...auth(r.authenticationType, r.authentication), description: str(r.description) })
  return join(all.workspaces.map((w) => {
    const mine = (k: string) => all[k].filter((x) => x.workspaceId === w.id)
    const envs = mine('environments')
    const isBase = (e: any) => (e.parentModel ? e.parentModel === 'workspace' || e.base === true : e.base ?? !e.environmentId)
    const seen = new Set<string>()
    const http = (r: any): Node => {
      const b = r.body || {}
      const type = str(r.bodyType)
      const body: Partial<Req> =
        type === 'graphql' ? gql(b) : /x-www-form-urlencoded/.test(type) ? { bodyType: 'form', fields: rows(b.form) }
        : /^multipart/.test(type) ? { bodyType: 'multipart', fields: arr(b.form).map((f) => (f.file ? file(f.name, f.file, f.enabled !== false) : rows([f])[0])).filter(Boolean) }
        : type === 'binary' ? {} : rawBody(b.text, type === 'other' ? '' : type)
      // Yaak keeps path values among the parameters, as ":id".
      const path = arr(r.urlParameters).filter((p) => str(p.name).startsWith(':'))
      const a = address(str(r.url), rows(arr(r.urlParameters).filter((p) => !path.includes(p))))
      return { name: str(r.name) || str(r.url), ...shared(r), request: { method: str(r.method || 'GET').toUpperCase(), ...a, url: pathVars(a.url!, path.map((p) => ({ name: p.name.slice(1), value: str(p.value) }))), headers: rows(r.headers), ...body } }
    }
    const level = (id: string): Node[] => [
      ...mine('folders').filter((f) => at(f) === id && !seen.has(f.id)).map((f) => { seen.add(f.id); return { name: str(f.name), ...shared(f), headers: rows(f.headers), vars: envs.filter((e) => e.parentModel === 'folder' && e.parentId === f.id).flatMap(vars), items: level(f.id) } }),
      ...mine('httpRequests').filter((r) => at(r) === id).map(http),
      ...mine('websocketRequests').filter((r) => at(r) === id).map((r): Node => ({ name: str(r.name) || str(r.url), ...shared(r), request: { kind: 'ws', ...address(str(r.url), rows(r.urlParameters)), headers: rows(r.headers), body: str(r.message) } })),
      ...mine('grpcRequests').filter((r) => at(r) === id).map((r): Node => ({ name: str(r.name) || str(r.url), ...shared(r), request: { kind: 'grpc', url: str(r.url), rpcMethod: r.service ? `${r.service}/${str(r.method)}` : '', headers: rows(r.metadata), body: str(r.message) } })),
    ]
    return build({ name: str(w.name) || 'Yaak', ...shared(w), headers: rows(w.headers), vars: envs.filter(isBase).flatMap(vars), envs: envs.filter((e) => !isBase(e) && e.parentModel !== 'folder').map((e) => ({ name: str(e.name), vars: vars(e) })), items: level('') })
  }))
}

// --- Hoppscotch ------------------------------------------------------------------------------------------

function hoppscotch(list: any[]): Imported {
  const tpl = (v: any): any => JSON.parse(JSON.stringify(v ?? null).replace(/<<\s*([\w.$-]+)\s*>>/g, '{{$1}}'))
  const authOf = (a: any) => (!a || a.authActive === false || a.authType === 'inherit' ? {} : auth(a.authType, a))
  const hvars = (l: unknown) => arr(l).filter((v) => v.key).map((v) => variable(v.key, v.currentValue || v.initialValue || v.value, v.secret === true))
  const request = (r: any): Node => {
    const base = { name: str(r.name) || str(r.endpoint || r.url), ...authOf(r.auth), scripts: !!str(r.preRequestScript).trim(), after: str(r.testScript), description: str(r.description) }
    if (r.query !== undefined && r.endpoint === undefined) return { ...base, request: { method: 'POST', url: str(r.url), headers: rows(r.headers), ...gql(r) } }
    const b = r.body || {}
    const type = str(b.contentType)
    const body: Partial<Req> =
      /^multipart/.test(type) ? { bodyType: 'multipart', fields: arr(b.body).map((f) => (f.isFile ? file(f.key, '', f.active !== false) : rows([f])[0])).filter(Boolean) }
      : /x-www-form-urlencoded/.test(type) ? { bodyType: 'form', fields: str(b.body).split('\n').filter((l) => l.trim()).map((l) => { const [, off, k, v] = /^\s*(#?)\s*([^:]*?)\s*:\s?(.*)$/.exec(l) || ['', '', l, '']; return kv(k, v, !off) }) }
      : /octet-stream|binary/.test(type) ? {} : rawBody(b.body, type)
    return { ...base, request: { method: str(r.method || 'GET').toUpperCase(), ...address(str(r.endpoint), rows(r.params)), url: pathVars(splitUrl(str(r.endpoint)).url.replace(/\{\{/g, '\0').replace(/\}\}/g, '\x01'), hvars(r.requestVariables)).replace(/\0/g, '{{').replace(/\x01/g, '}}'), headers: rows(r.headers), ...body } }
  }
  const node = (c: any): Node & { items: Node[] } => ({ name: str(c.name), ...authOf(c.auth), description: str(c.description), headers: rows(c.headers), vars: hvars(c.variables), items: [...arr(c.folders).map(node), ...arr(c.requests).map(request)] })
  return join(list.map((c) => build(node(tpl(c)))))
}

// --- OpenAPI / Swagger -------------------------------------------------------------------------------------

function openapi(d: any): Imported {
  const ref = (x: any): any => { for (let i = 0; x?.$ref && i < 20; i++) x = str(x.$ref).startsWith('#/') ? str(x.$ref).slice(2).split('/').reduce((o: any, k) => o?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], d) : {}; return x || {} }
  const example = (schema: any, depth = 0): any => {
    const s = ref(schema)
    const given = s.example ?? s.examples?.[0] ?? s.default ?? s.const ?? s.enum?.[0]
    if (given !== undefined) return given
    if (depth > 6) return null
    if (s.allOf) return Object.assign({}, ...s.allOf.map((x: any) => example(x, depth + 1)))
    if (s.oneOf || s.anyOf) return example((s.oneOf || s.anyOf)[0], depth + 1)
    const type = [s.type].flat()[0]
    if (type === 'object' || s.properties) return Object.fromEntries(Object.entries(s.properties || {}).filter(([, p]) => !ref(p).readOnly).map(([k, p]) => [k, example(p, depth + 1)]))
    if (type === 'array') return s.items && depth < 5 ? [example(s.items, depth + 1)] : []
    if (type === 'integer' || type === 'number') return s.minimum ?? 0
    if (type === 'boolean') return false
    return ({ 'date-time': '2025-01-01T00:00:00Z', date: '2025-01-01', uuid: '{{$uuid}}', email: 'user@example.com' } as Record<string, string>)[s.format] ?? ''
  }
  const server = d.swagger ? (d.host ? `${arr(d.schemes)[0] || 'https'}://${d.host}` : '') + str(d.basePath).replace(/\/$/, '') : str(d.servers?.[0]?.url).replace(/\{(\w+)\}/g, (_m, k) => str(d.servers[0].variables?.[k]?.default)).replace(/\/$/, '')
  const schemes = d.components?.securitySchemes || d.securityDefinitions || {}
  const vars = [variable('baseUrl', server)]
  const authOf = (sec: any): Pick<Node, 'auth' | 'authLost'> => {
    if (!sec) return {}
    if (!sec.length) return { auth: { type: 'none' } }
    const name = Object.keys(sec[0])[0]
    if (!name) return { auth: { type: 'none' } }
    const s = ref(schemes[name])
    const v = (n: string) => { if (!vars.some((x) => x.name === n)) vars.push(variable(n, '', n !== 'user' && n !== 'clientId')); return `{{${n}}}` }
    if (s.type === 'basic' || (s.type === 'http' && /basic/i.test(s.scheme))) return { auth: { type: 'basic', user: v('user'), password: v('password') } }
    if (s.type === 'apiKey' && s.in !== 'cookie') return { auth: { type: 'apikey', key: str(s.name), value: v(varName(name)), in: s.in === 'query' ? 'query' : 'header' } }
    const flows = s.type === 'oauth2' ? s.flows || { [str(s.flow)]: s } : {}
    const flow = flows.clientCredentials || flows.application
    const web = flows.authorizationCode || flows.accessCode
    if (flow || web) {
      const scope = arr(sec[0][name]).join(' ')
      return { auth: { type: 'oauth2', grant: web ? 'code' : 'client', tokenUrl: str((web || flow).tokenUrl), authUrl: str(web?.authorizationUrl), clientId: v('clientId'), clientSecret: v('clientSecret'), scope } }
    }
    // The other kinds of OAuth, and OpenID, end in a bearer token too.
    return { auth: { type: 'bearer', token: v('token') } }
  }
  const root = authOf(d.security)
  const tags = new Map<string, Node[]>()
  const items: Node[] = []
  for (const [path, raw] of Object.entries(d.paths || {})) {
    const p = ref(raw)
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
      const op = p[method]
      if (!op) continue
      const params = [...new Map([...arr(p.parameters), ...arr(op.parameters)].map(ref).map((x) => [`${x.in}/${x.name}`, x])).values()]
      const row = (x: any) => kv(str(x.name), str(x.example ?? example(x.schema || x)), x.required === true)
      const body: Partial<Req> = {}
      const content = ref(op.requestBody).content || {}
      const type = Object.keys(content).find((k) => /json/.test(k)) || Object.keys(content)[0]
      const media = content[type] || {}
      const sample = () => media.example ?? ref(Object.values(media.examples || {})[0]).value ?? example(media.schema)
      const form = (o: any, schema: any) => Object.entries(o || {}).map(([k, v]) => (ref(ref(schema).properties?.[k]).format === 'binary' ? file(k, '') : kv(k, str(v))))
      const inBody = params.find((x) => x.in === 'body')
      const fields = params.filter((x) => x.in === 'formData')
      if (type && /x-www-form-urlencoded/.test(type)) Object.assign(body, { bodyType: 'form', fields: form(sample(), media.schema) })
      else if (type && /^multipart/.test(type)) Object.assign(body, { bodyType: 'multipart', fields: form(sample(), media.schema) })
      else if (type) { const s = sample(); Object.assign(body, rawBody(typeof s === 'string' ? s : JSON.stringify(s, null, 2), type)) }
      else if (inBody) Object.assign(body, rawBody(JSON.stringify(example(inBody.schema), null, 2), 'json'))
      else if (fields.length) Object.assign(body, { bodyType: fields.some((f) => f.type === 'file') ? 'multipart' : 'form', fields: fields.map((f) => (f.type === 'file' ? file(f.name, '') : row(f))) })
      const n: Node = {
        name: str(op.summary || op.operationId) || `${method.toUpperCase()} ${path}`, ...authOf(op.security), description: str(op.description),
        request: { method: method.toUpperCase(), url: `{{baseUrl}}${path.replace(/\{([^{}]+)\}/g, (_m, k) => `{{${varName(k)}}}`)}`, params: params.filter((x) => x.in === 'query').map(row), headers: params.filter((x) => x.in === 'header').map(row), ...body },
      }
      const tag = str(op.tags?.[0])
      if (!tag) items.push(n)
      else tags.set(tag, [...(tags.get(tag) || []), n])
    }
  }
  return build({ name: str(d.info?.title) || 'OpenAPI', ...root, vars, items: [...[...tags].map(([name, l]) => ({ name, items: l })), ...items] })
}

// --- HAR (saved from a browser) and .http files ---------------------------------------------------------------

const NOISE = /^(:|host$|content-length$|connection$|accept-encoding$|sec-|priority$|te$|upgrade-insecure-requests$)/i
function har(d: any, name: string): Imported {
  const seen = new Set<string>()
  const items = arr(d.log.entries).flatMap((e): Node[] => {
    const r = e.request || {}
    if (/^(image|font|stylesheet|script|media|document|manifest)$/.test(str(e._resourceType)) || !/^https?:/.test(str(r.url)) || r.method === 'OPTIONS') return []
    const p = r.postData
    const key = `${r.method} ${r.url} ${str(p?.text)}`
    if (seen.has(key)) return []
    seen.add(key)
    const type = str(p?.mimeType)
    const a = splitUrl(r.url)
    const body: Partial<Req> = /x-www-form-urlencoded/.test(type) ? { bodyType: 'form', fields: splitUrl('?' + str(p.text)).params } : /^multipart/.test(type) ? { bodyType: 'multipart', fields: rows(p.params) } : /graphql/.test(a.url) && isJson(str(p?.text)) ? gql(p.text) : rawBody(p?.text, type)
    return [{ name: new URL(a.url).pathname, request: { method: str(r.method), ...a, headers: rows(r.headers).filter((h) => !NOISE.test(h.key)), ...body } }]
  })
  return build({ name, items })
}
function httpFile(text: string, name: string): Imported {
  const vars: Variable[] = []
  const items = text.replace(/\r/g, '').split(/^###/m).flatMap((part, i): Node[] => {
    const lines = part.split('\n')
    let title = i ? lines.shift()!.trim() : ''
    while (lines.length) {
      const l = lines[0].trim()
      const v = /^@([\w.-]+)\s*=\s*(.*)$/.exec(l)
      const n = /^(?:#|\/\/)\s*@name\s+(.+)$/.exec(l)
      if (v) vars.push(variable(v[1], v[2]))
      else if (n) title = n[1]
      else if (l && !/^(#|\/\/|<|>)/.test(l)) break
      lines.shift()
    }
    const first = /^(?:([A-Z]+)\s+)?(\S.*?)(?:\s+HTTP\/[\d.]+)?$/.exec((lines.shift() || '').trim())
    if (!first || !/^(https?:|\{\{|\/|[\w.-]+[:/.])/.test(first[2])) return []
    let url = first[2]
    while (/^\s+[?&]/.test(lines[0] || '')) url += lines.shift()!.trim()
    const headers: KV[] = []
    while (lines.length && lines[0].trim()) {
      const l = lines.shift()!
      const c = l.indexOf(':')
      if (c > 0 && !/^\s*(#|\/\/)/.test(l)) headers.push(kv(l.slice(0, c).trim(), l.slice(c + 1).trim()))
    }
    const body = lines.join('\n').replace(/^\s*[<>] (\{%[\s\S]*?%\}|.*)$/gm, '').trim()
    const type = str(headers.find((h) => h.key.toLowerCase() === 'content-type')?.value)
    const method = first[1] || 'GET'
    return [{
      name: title || `${method} ${url.replace(/^\w+:\/\/|\?.*$/g, '')}`, scripts: /\{%/.test(part),
      request: { ...(method === 'WEBSOCKET' ? { kind: 'ws' as const } : { method: method === 'GRAPHQL' ? 'POST' : method }), ...splitUrl(url), headers, ...(method === 'GRAPHQL' ? gql(body) : /x-www-form-urlencoded/.test(type) ? { bodyType: 'form' as const, fields: splitUrl('?' + body.replace(/\n/g, '')).params } : rawBody(body, type)) },
    }]
  })
  return build({ name, vars, items })
}

// --- which one is it? ----------------------------------------------------------------------------------------------

export const FILE_TYPES = ['json', 'yaml', 'yml', 'har', 'http', 'rest', 'bru', 'env']
const stemOf = (p: string): string => p.split('/').pop()!.replace(/\.\w+$/, '')

/** One file by its content; null when it is not something Flint knows. */
export function fromFile({ path, text }: SourceFile): Imported | null {
  if (/\.(http|rest)$/i.test(path)) return httpFile(text, stemOf(path))
  if (/\.bru$/i.test(path)) return brunoJson({ name: 'Bruno', items: [bruRequest(text)] })
  let d: any
  try { d = JSON.parse(text.replace(/^\uFEFF/, '')) } catch {
    try { d = parseYaml(text) } catch { return null }
  }
  if (!d || typeof d !== 'object') return null
  if (d.collection?.info && d.collection.item) d = d.collection // as Postman's API answers
  if (d.environment?.values) d = d.environment
  if (Array.isArray(d.item) && d.info) return postman(d)
  if (Array.isArray(d.values) && d.name !== undefined) return postmanEnv(d)
  // Postman's "export data" (one file, in older versions).
  if (Array.isArray(d.collections) && Array.isArray(d.environments) && d.version) return join([...d.collections.filter((c: any) => c.item && c.info).map(postman), ...d.environments.map(postmanEnv)])
  if (Array.isArray(d.resources) && (d.__export_format || d._type === 'export')) return insomnia(d.resources)
  if (/\.insomnia\.rest\/5/.test(str(d.type))) return insomniaV5(d)
  if (d.resources?.workspaces && (d.yaakSchema || d.yaakVersion)) return yaak(d.resources)
  if (d.openapi || d.swagger) return openapi(d)
  if (Array.isArray(d.log?.entries)) return har(d, stemOf(path))
  if (d.opencollection) return brunoFolder([{ path: 'opencollection.yml', text }], stemOf(path))
  if (/thunder client/i.test(str(d.clientName || d.client))) return d.collectionName !== undefined || d.requests ? thunder([d], null) : thunderEnvs([{ name: d.environmentName, data: d.variables || d.data }])
  if (d._id && d.colName && Array.isArray(d.requests)) return thunder([d], null)
  if (Array.isArray(d.items) && d.name && (d.version !== undefined || d.environments)) return brunoJson(d)
  const list = Array.isArray(d) ? d : [d]
  if (list.length && list.every((c) => c && Array.isArray(c.requests) && Array.isArray(c.folders) && c.name !== undefined)) return hoppscotch(list)
  if (list.length && list.every((e) => e && e.name !== undefined && Array.isArray(e.variables) && !e.info)) return loose(list.map((e) => ({ name: str(e.name), vars: e.variables.map((v: any) => variable(v.key ?? v.name, v.currentValue || v.initialValue || v.value, v.secret === true)) })))
  return null
}

/** A folder: Bruno collections, Thunder Client data and any file fromFile() knows. */
export function fromFolder(files: SourceFile[], name: string): Imported {
  const out: Imported[] = []
  let rest = files
  const under = (dir: string) => rest.filter((f) => f.path.startsWith(dir)).map((f) => ({ ...f, path: f.path.slice(dir.length) }))
  const roots = files.filter((f) => /(^|\/)(bruno\.json|opencollection\.yml)$/.test(f.path)).map((f) => f.path.slice(0, f.path.lastIndexOf('/') + 1)).sort((a, b) => b.length - a.length)
  for (const dir of new Set(roots)) {
    out.push(brunoFolder(under(dir), dir.split('/').at(-2) || name))
    rest = rest.filter((f) => !f.path.startsWith(dir))
  }
  const json = (f: SourceFile): any[] => { try { return arr(JSON.parse(f.text)) } catch { return [] } }
  for (const f of rest.filter((x) => /(^|\/)thunderCollection\.json$/.test(x.path))) {
    const dir = f.path.slice(0, -'thunderCollection.json'.length)
    const at = (n: string) => rest.filter((x) => x.path === dir + n).flatMap(json)
    out.push(thunder(json(f), at('thunderclient.json')), thunderEnvs(at('thunderEnvironment.json')))
  }
  rest = rest.filter((f) => !/(^|\/)thunder\w*\.json$/i.test(f.path))
  for (const f of rest) {
    if (/(^|\/)tc_env_[^/]*\.json$/.test(f.path)) { try { out.push(thunderEnvs([JSON.parse(f.text)])) } catch {} continue }
    if (/\.(env|bru)$/.test(f.path)) continue
    const r = fromFile(f)
    if (r) out.push(r)
  }
  return join(out)
}
