// A saved request → what goes over the wire → the result the window shows.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { buildClientSchema, getIntrospectionQuery, printSchema } from 'graphql'
import { AUTH_TEXTS, effectiveAuth, jsonPath, kv, Resolver } from '../../shared/model.mts'
import type { Auth, KV, Req, Variable } from '../../shared/model.mts'
import type { GrpcMethod, RunResult, Sent } from '../../shared/bridge.mts'
import { runChecks } from '../../shared/checks.mts'
import { t } from '../../shared/i18n.mts'
import type { Store } from '../lib/store.cts'
import { sendHttp } from './http.cts'
import { describeGrpc, sendGrpc, target } from './grpc.cts'
import { Network } from './network.cts'
import { OAuth } from './oauth.cts'
import type { OAuthConfig } from './oauth.cts'
import type { WsTarget } from './ws.cts'
import type { IoMessage, IoTarget } from './socketio.cts'

/** A request with its variables filled in. */
export interface Prepared {
  req: Req
  method: string
  url: string
  /** scheme://host:port */
  origin: string
  headers: [string, string][]
  /** Body text (GraphQL and JSON-RPC envelopes included). */
  body: string
  /** Its token is only asked for when sending: see Runner.ready. */
  oauth?: OAuthConfig
  /** Socket.IO */
  handshake?: string
  fields?: KV[]
  missing: string[]
  /** Names of the secret variables in use. */
  secrets: string[]
}

/** An auth with its variables filled in. */
export function resolveAuth(auth: Auth, r: Resolver): Auth {
  const out = { ...auth }
  for (const k of AUTH_TEXTS) if (out[k]) out[k] = r.text(out[k]).trim()
  return out
}

const LOCAL = /^(localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.)/i
const MAX_TEXT = 5 * 1024 * 1024
const CONTENT_TYPE: Partial<Record<Req['bodyType'], string>> = { json: 'application/json', xml: 'application/xml', text: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded' }

export function prepare(store: Pick<Store, 'vars' | 'collection'>, req: Req, overrides: Variable[] = []): Prepared {
  const vars = [...store.vars(), ...overrides]
  const head = new Resolver(vars)
  const inBody = new Resolver(vars)
  const rows = (l: KV[], r = head) => l.filter((x) => x.on && x.key.trim()).map((x) => ({ ...x, key: r.text(x.key).trim(), value: r.text(x.value) }))

  let url = head.text(req.url).trim()
  if (!url) throw new Error(t('Informe a URL'))
  const headers = rows(req.headers).map((h): [string, string] => [h.key, h.value])
  const params = rows(req.params)
  const has = (n: string) => headers.some(([k]) => k.toLowerCase() === n)

  const auth = effectiveAuth(req, store.collection(req.collection))
  if (auth.type === 'bearer' && auth.token && !has('authorization')) headers.push(['Authorization', `Bearer ${head.text(auth.token)}`])
  if (auth.type === 'basic' && !has('authorization')) headers.push(['Authorization', 'Basic ' + Buffer.from(`${head.text(auth.user || '')}:${head.text(auth.password || '')}`).toString('base64')])
  if (auth.type === 'apikey' && auth.key) {
    if (auth.in === 'query') params.push(kv(head.text(auth.key), head.text(auth.value || '')))
    else headers.push([head.text(auth.key), head.text(auth.value || '')])
  }
  const oauth = auth.type === 'oauth2' && !has('authorization') ? resolveAuth(auth, head) : undefined
  const handshake = req.kind === 'socketio' ? head.text(req.handshake) : undefined
  if (head.missing.size) throw new Error(t('Variável sem valor: {names}|Variáveis sem valor: {names}', { n: head.missing.size, names: [...head.missing].map((n) => `{{${n}}}`).join(', ') }))

  let origin: string
  if (req.kind === 'grpc') {
    const to = target(url)
    origin = `${to.tls ? 'grpcs' : 'grpc'}://${to.address}`
  } else {
    const ws = req.kind === 'ws'
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = (LOCAL.test(url) ? (ws ? 'ws://' : 'http://') : ws ? 'wss://' : 'https://') + url
    if (ws) url = url.replace(/^http/i, 'ws')
    if (req.kind === 'socketio') url = url.replace(/^ws/i, 'http')
    let u: URL
    try {
      u = new URL(url)
    } catch {
      throw new Error(t('URL inválida: {url}', { url }))
    }
    const extra = params.map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`).join('&')
    if (extra) u.search = (u.search ? u.search + '&' : '?') + extra
    url = u.href
    origin = `${u.protocol}//${u.host}`
  }

  let method = req.method
  let body = ''
  let fields: KV[] | undefined
  if (req.kind === 'http') {
    if (req.bodyType === 'form') {
      body = rows(req.fields, inBody).map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`).join('&')
    } else if (req.bodyType === 'multipart') fields = rows(req.fields, inBody)
    else if (req.bodyType !== 'none') body = inBody.text(req.body)
    if (CONTENT_TYPE[req.bodyType] && !has('content-type')) headers.push(['Content-Type', CONTENT_TYPE[req.bodyType]!])
  } else if (req.kind === 'graphql' || req.kind === 'jsonrpc') {
    method = 'POST'
    const gql = req.kind === 'graphql'
    const json = inBody.text(gql ? req.variables : req.body).trim()
    try {
      if (json) JSON.parse(json)
    } catch (e) {
      throw new Error(gql ? t('As variáveis não são um JSON válido: {error}', { error: e.message }) : t('Os parâmetros não são um JSON válido: {error}', { error: e.message }))
    }
    // The user's own JSON text goes in as it is: big numbers keep every digit.
    body = gql
      ? `{"query":${JSON.stringify(inBody.text(req.query))}${json ? `,"variables":${json}` : ''}}`
      : `{"jsonrpc":"2.0","id":${JSON.stringify(crypto.randomUUID())},"method":${JSON.stringify(inBody.text(req.rpcMethod))}${json ? `,"params":${json}` : ''}}`
    if (!has('content-type')) headers.push(['Content-Type', 'application/json'])
    if (!has('accept')) headers.push(['Accept', gql ? 'application/graphql-response+json, application/json' : 'application/json'])
  } else {
    method = req.kind === 'grpc' || req.kind === 'socketio' ? inBody.text(req.rpcMethod) : ''
    body = inBody.text(req.body)
  }
  return { req, method, url, origin, headers, body, ...(oauth && { oauth }), ...(handshake && { handshake }), ...(fields && { fields }), missing: [...inBody.missing], secrets: [...new Set([...head.usedSecrets(), ...inBody.usedSecrets()])] }
}

function multipart(fields: KV[]): { type: string; body: Buffer } {
  const boundary = '----flint' + crypto.randomBytes(12).toString('hex')
  const esc = (s: string) => s.replace(/"/g, '%22').replace(/\r?\n/g, '%0A')
  const parts: Buffer[] = []
  for (const f of fields) {
    if (f.file) {
      let data: Buffer
      try {
        data = fs.readFileSync(f.value)
      } catch {
        throw new Error(t('Não consegui ler o arquivo {file}', { file: f.value || f.key }))
      }
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(f.key)}"; filename="${esc(path.basename(f.value))}"\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from('\r\n'))
    } else parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(f.key)}"\r\n\r\n${f.value}\r\n`))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { type: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(parts) }
}

export interface RunOptions { runId: string; source: string; signal?: AbortSignal; onChunk?: (text: string) => void; /** Over the environment's. */ vars?: Variable[] }

/** Where its secrets would go: the server and, with OAuth, the one that gives the token. */
export function originsOf(p: Prepared): string[] {
  const login = p.oauth?.tokenUrl
  return [p.origin, ...(login && URL.canParse(login) ? [new URL(login).origin] : [])]
}

/** What sending needs from the workspace (the command line has no Store). */
export type Workspace = Pick<Store, 'doc' | 'vars' | 'collection' | 'request' | 'setVar'>

export class Runner {
  declare store: Workspace
  /** Whole bodies of the latest runs, to save to a file. */
  declare bodies: Map<string, Buffer>
  declare net: Network
  declare oauth: OAuth
  constructor(store: Workspace, net = new Network(), oauth = new OAuth(net)) {
    this.store = store
    this.net = net
    this.oauth = oauth
    this.bodies = new Map()
  }

  /** The last step before the wire: the OAuth token. */
  async ready(p: Prepared, signal?: AbortSignal): Promise<Prepared> {
    if (p.oauth) p.headers.push(['Authorization', `Bearer ${await this.oauth.token(p.oauth, signal)}`])
    delete p.oauth
    return p
  }
  async grpcSource(p: Prepared) {
    await this.ready(p)
    return { route: await this.net.route(p.origin), url: p.url, proto: p.req.proto, protos: this.store.doc.protos, verifyTls: p.req.verifyTls, metadata: p.headers, timeoutMs: p.req.timeout * 1000 }
  }
  async wsTarget(p: Prepared): Promise<WsTarget> {
    await this.ready(p)
    return { ...(await this.net.route(p.url)), url: p.url, headers: p.req.cookies ? this.net.withCookies(p.url, p.headers) : p.headers, verifyTls: p.req.verifyTls, timeoutMs: p.req.timeout * 1000 }
  }

  async ioTarget(p: Prepared): Promise<IoTarget> {
    return { ...(await this.wsTarget(p)), path: p.req.socketPath, handshake: p.handshake || '' }
  }
  ioMessage(p: Prepared): IoMessage {
    return { event: p.method, args: p.body, ack: p.req.ack }
  }

  async run(p: Prepared, o: RunOptions): Promise<RunResult> {
    const { req } = p
    const sent: Sent = { method: p.method, url: p.url, headers: p.headers, ...(p.fields ? { fields: p.fields } : p.body && { body: p.body }) }
    const base: RunResult = { runId: o.runId, requestId: req.id, kind: req.kind, at: Date.now(), source: o.source, ok: false, status: null, statusText: '', headers: [], body: '', contentType: '', size: 0, ms: 0, sent, ...(p.missing.length && { missing: p.missing }) }
    const t0 = performance.now()
    try {
      await this.ready(p, o.signal)
      if (req.kind === 'ws' || req.kind === 'socketio') throw new Error(req.kind)
      if (req.kind === 'grpc') {
        const r = await sendGrpc({ ...(await this.grpcSource(p)), method: p.method, message: p.body, signal: o.signal, onChunk: o.onChunk })
        const text = r.body
        this.keep(o.runId, Buffer.from(text))
        const res: RunResult = { ...base, ok: r.status === 0, status: r.status, statusText: r.statusText, headers: r.headers, trailers: r.trailers, body: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT, contentType: 'application/json', size: Buffer.byteLength(text), ms: r.ms, ...(r.details && { error: r.details }) }
        this.after(req, res, text, o)
        return res
      }
      let headers = p.headers
      let body: Buffer | undefined = p.body ? Buffer.from(p.body) : undefined
      if (p.fields) {
        const m = multipart(p.fields)
        headers = [...headers.filter(([k]) => k.toLowerCase() !== 'content-type'), ['Content-Type', m.type]]
        body = m.body
      }
      const r = await sendHttp({ method: p.method, url: p.url, headers, body, timeoutMs: req.timeout * 1000, redirects: req.redirects, verifyTls: req.verifyTls, net: this.net, cookies: req.cookies, signal: o.signal, onChunk: o.onChunk })
      this.keep(o.runId, r.body)
      const contentType = r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] || ''
      const res: RunResult = { ...base, ok: r.status < 400, status: r.status, statusText: r.statusText, headers: r.headers, contentType, size: r.body.length, ms: r.ms, truncated: r.partial }
      if (/^image\//i.test(contentType) && r.body.length < 10 * 1024 * 1024) res.image = `data:${contentType.split(';')[0]};base64,${r.body.toString('base64')}`
      else if (r.body.subarray(0, 4096).includes(0)) res.binary = true
      if (res.image || res.binary) this.after(req, res, '', o)
      else {
        const text = decode(r.body, contentType)
        res.body = text.slice(0, MAX_TEXT)
        if (text.length > MAX_TEXT) res.truncated = true
        // GraphQL and JSON-RPC report their errors with a 200.
        if (res.ok && (req.kind === 'graphql' || req.kind === 'jsonrpc')) {
          try {
            const j = JSON.parse(text)
            const err = req.kind === 'graphql' ? j.errors?.[0]?.message : j.error && `${j.error.code}: ${j.error.message}`
            if (err) Object.assign(res, { ok: false, error: String(err) })
          } catch {}
        }
        this.after(req, res, text, o)
      }
      return res
    } catch (e) {
      const res: RunResult = { ...base, ms: Math.round(performance.now() - t0), error: e.message }
      if (!o.signal?.aborted) this.after(req, res, '', o)
      return res
    }
  }

  private after(req: Req, res: RunResult, text: string, o: RunOptions): void {
    if (req.checks.some((c) => c.on)) {
      const r = new Resolver([...this.store.vars(), ...(o.vars || [])])
      res.checks = runChecks(req.checks, { status: res.status, ms: res.ms, headers: [...res.headers, ...(res.trailers || [])], body: text }, (s) => r.text(s))
    }
    this.capture(req, res, text)
  }
  private capture(req: Req, res: RunResult, text: string): void {
    const want = req.captures.filter((c) => c.on && c.key.trim() && c.value.trim())
    if (!want.length || !res.ok || !this.store.request(req.id)) return
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return
    }
    for (const c of want) {
      const v = jsonPath(json, c.value)
      if (v === undefined || v === null) continue
      this.store.setVar(c.key.trim(), typeof v === 'string' ? v : JSON.stringify(v), undefined, true)
      ;(res.captured ||= []).push(c.key.trim())
    }
  }

  private keep(id: string, body: Buffer): void {
    this.bodies.set(id, body)
    let total = 0
    for (const [k, b] of [...this.bodies].reverse()) if ((total += b.length) > 200 * 1024 * 1024 && k !== id) this.bodies.delete(k)
  }

  /** A GraphQL server's schema, as SDL. */
  async graphqlSchema(p: Prepared): Promise<string> {
    await this.ready(p)
    const r = await sendHttp({ net: this.net, cookies: p.req.cookies, method: 'POST', url: p.url, headers: p.headers, body: Buffer.from(JSON.stringify({ query: getIntrospectionQuery() })), timeoutMs: p.req.timeout * 1000, redirects: p.req.redirects, verifyTls: p.req.verifyTls })
    let j: any
    try {
      j = JSON.parse(r.body.toString('utf8'))
    } catch {
      throw new Error(t('O servidor respondeu {status} sem JSON', { status: r.status }))
    }
    if (!j.data?.__schema) throw new Error(j.errors?.[0]?.message || t('O servidor não devolveu o schema ({status})', { status: r.status }))
    return printSchema(buildClientSchema(j.data))
  }
  async grpcMethods(p: Prepared): Promise<GrpcMethod[]> {
    return describeGrpc(await this.grpcSource(p))
  }
}

function decode(b: Buffer, contentType: string): string {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1] || 'utf-8'
  try {
    return new TextDecoder(charset).decode(b)
  } catch {
    return b.toString('utf8')
  }
}
