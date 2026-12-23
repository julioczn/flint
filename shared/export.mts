// A collection as a Postman file, which nearly every client reads. Secrets
// typed in it are left out: the caller passes publicDoc().
import type { Auth, Check, Collection, Doc, Environment, KV, Req } from './model.mts'
import { checkLabel } from './checks.mts'
import { splitUrl } from './importers.mts'

const pairs = (o: Record<string, string | undefined>) => Object.entries(o).filter(([, v]) => v).map(([key, value]) => ({ key, value, type: 'string' }))
const list = (l: KV[]) => l.map((x) => ({ key: x.key, value: x.value, ...(!x.on && { disabled: true }) }))

function auth(a: Auth): unknown {
  if (a.type === 'inherit') return undefined
  if (a.type === 'none') return { type: 'noauth' }
  if (a.type === 'bearer') return { type: 'bearer', bearer: pairs({ token: a.token }) }
  if (a.type === 'basic') return { type: 'basic', basic: pairs({ username: a.user, password: a.password }) }
  if (a.type === 'apikey') return { type: 'apikey', apikey: pairs({ key: a.key, value: a.value, in: a.in }) }
  return {
    type: 'oauth2', oauth2: pairs({
      grant_type: { client: 'client_credentials', code: 'authorization_code_with_pkce', password: 'password_credentials' }[a.grant!], accessTokenUrl: a.tokenUrl, authUrl: a.authUrl, clientId: a.clientId, clientSecret: a.clientSecret,
      scope: a.scope, username: a.user, password: a.password, client_authentication: a.clientIn, redirect_uri: a.redirect, addTokenTo: 'header',
    }),
  }
}
const js = (s: string) => JSON.stringify(s)
const at = (path: string) => `pm.response.json()${path.trim().replace(/^\$/, '').replace(/^(?=[^.[])/, '.').replace(/\.([^.[\]]*[^\w$.[\]][^.[\]]*|\d+)(?=[.[]|$)/g, (_m, k) => `[${/^\d+$/.test(k) ? k : js(k)}]`)}`
function check(c: Check): string {
  const got = c.of === 'status' ? 'pm.response.code' : c.of === 'time' ? 'pm.response.responseTime' : c.of === 'header' ? `pm.response.headers.get(${js(c.key)})` : c.of === 'body' ? 'pm.response.text()' : at(c.key)
  const text = `pm.variables.replaceIn(${js(c.value)})`
  const to = c.op === 'eq' ? `expect(String(${got})).to.eql(${text})` : c.op === 'ne' ? `expect(String(${got})).to.not.eql(${text})` : c.op === 'has' ? `expect(${got}).to.include(${text})`
    : c.op === 'exists' ? `expect(${got}).to.not.be.oneOf([undefined, null])` : `expect(Number(${got})).to.be.${c.op === 'lt' ? 'below' : 'above'}(Number(${text}))`
  return `pm.test(${js(checkLabel(c))}, () => pm.${to})`
}

function item(r: Req): unknown {
  // Rows on make the URL; the ones off only exist in the list.
  const on = r.params.filter((p) => p.on && p.key)
  const own = splitUrl(r.url)
  const raw = own.url + [...own.params, ...on].map((p, i) => `${i ? '&' : '?'}${p.key}=${p.value}`).join('')
  const lang = ({ json: 'json', xml: 'xml', text: 'text' } as Record<string, string>)[r.bodyType]
  const body = r.kind === 'graphql' ? { mode: 'graphql', graphql: { query: r.query, variables: r.variables } }
    : r.kind === 'jsonrpc' ? { mode: 'raw', raw: `{"jsonrpc":"2.0","id":1,"method":${js(r.rpcMethod)}${r.body.trim() ? `,"params":${r.body}` : ''}}`, options: { raw: { language: 'json' } } }
    : r.bodyType === 'form' ? { mode: 'urlencoded', urlencoded: list(r.fields) }
    : r.bodyType === 'multipart' ? { mode: 'formdata', formdata: r.fields.map((f) => ({ key: f.key, ...(f.file ? { type: 'file', src: f.value } : { type: 'text', value: f.value }), ...(!f.on && { disabled: true }) })) }
    : r.bodyType !== 'none' ? { mode: 'raw', raw: r.body, options: { raw: { language: lang } } } : undefined
  const test = [
    ...r.captures.filter((c) => c.on && c.key && c.value).map((c) => `pm.environment.set(${js(c.key)}, ${at(c.value)})`),
    ...r.checks.filter((c) => c.on).map(check),
  ]
  return {
    name: r.name, ...(test.length && { event: [{ listen: 'test', script: { type: 'text/javascript', exec: test } }] }),
    request: { method: r.kind === 'http' ? r.method : 'POST', header: list(r.headers), url: { raw, query: [...own.params, ...r.params].map((p) => list([p])[0]) }, ...(auth(r.auth) ? { auth: auth(r.auth) } : {}), ...(body && { body }), ...(r.description && { description: r.description }) },
  }
}

/** skipped: requests of protocols a Postman file can't hold. */
export function toPostman(doc: Doc, c: Collection): { json: unknown; skipped: number } {
  const all = doc.requests.filter((r) => r.collection === c.id)
  const kept = all.filter((r) => ['http', 'graphql', 'jsonrpc'].includes(r.kind))
  const root: { item: any[] } = { item: [] }
  const folders = new Map<string, { item: any[] }>([['', root]])
  const folder = (path: string): { item: any[] } => {
    if (!folders.has(path)) {
      const f = { name: path.split('/').pop(), item: [] }
      folder(path.split('/').slice(0, -1).join('/')).item.push(f)
      folders.set(path, f)
    }
    return folders.get(path)!
  }
  for (const r of kept) folder(r.folder).item.push(item(r))
  return { skipped: all.length - kept.length, json: { info: { name: c.name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, ...(auth(c.auth) ? { auth: auth(c.auth) } : {}), item: root.item } }
}
export const toPostmanEnv = (e: Environment): unknown => ({ name: e.name, values: e.vars.map((v) => ({ key: v.name, value: v.value, type: v.secret ? 'secret' : 'default', enabled: true })), _postman_variable_scope: 'environment' })
