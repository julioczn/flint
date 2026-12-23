// One HTTP exchange over node:http(s): redirects, decompression, timing, TLS
// options and live chunks for event streams.
import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import type { Readable } from 'node:stream'
import { SECRET_NAME } from '../../shared/model.mts'
import type { Network, Route } from './network.cts'
import { t } from '../../shared/i18n.mts'

export interface HttpRequest {
  method: string
  url: string
  headers: [string, string][]
  body?: Buffer
  timeoutMs: number
  redirects: boolean
  verifyTls: boolean
  signal?: AbortSignal
  /** Proxy, certificates and, when asked, cookies. */
  net?: Network
  cookies?: boolean
  onChunk?: (text: string) => void
}
export interface HttpResponse {
  url: string
  status: number
  statusText: string
  headers: [string, string][]
  body: Buffer
  ms: number
  /** Stopped at the size limit, or by the user while streaming. */
  partial: boolean
}

const MAX_BODY = 100 * 1024 * 1024

function decoded(res: http.IncomingMessage): Readable {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim()
  const make: Record<string, () => zlib.Gunzip | zlib.BrotliDecompress> = {
    gzip: () => zlib.createGunzip(), 'x-gzip': () => zlib.createGunzip(), deflate: () => zlib.createInflate(), br: () => zlib.createBrotliDecompress(),
  }
  if (!make[enc]) return res
  const z = make[enc]()
  res.on('error', (e) => z.destroy(e))
  return res.pipe(z)
}

function once(r: HttpRequest, url: URL, signal: AbortSignal, route: Route | null, onHeaders: (res: http.IncomingMessage) => void): Promise<{ res: http.IncomingMessage; body: Buffer; partial: boolean }> {
  return new Promise((resolve, reject) => {
    // Once an event stream is open: ends it with what arrived.
    let keep: (() => void) | null = null
    const headers: Record<string, string | string[]> = {}
    for (const [k, v] of r.headers) {
      const had = Object.keys(headers).find((x) => x.toLowerCase() === k.toLowerCase())
      if (had) headers[had] = [headers[had], v].flat()
      else headers[k] = v
    }
    const has = (n: string) => Object.keys(headers).some((k) => k.toLowerCase() === n)
    if (!has('user-agent')) headers['User-Agent'] = 'Flint'
    if (!has('accept')) headers.Accept = '*/*'
    if (!has('accept-encoding')) headers['Accept-Encoding'] = 'gzip, deflate, br'
    if (r.body && !has('content-length')) headers['Content-Length'] = String(r.body.length)
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(url, { method: r.method, headers, signal, agent: route?.agent ?? false, ...route?.tls, ...(url.protocol === 'https:' && { rejectUnauthorized: r.verifyTls }) }, (res) => {
      onHeaders(res)
      const sse = /^text\/event-stream/i.test(String(res.headers['content-type'] || ''))
      const chunks: Buffer[] = []
      const dec = new TextDecoder()
      let size = 0
      let partial = false
      const done = () => resolve({ res, body: Buffer.concat(chunks), partial })
      const src = decoded(res)
      src.on('data', (c: Buffer) => {
        if (partial) return
        size += c.length
        chunks.push(c)
        if (sse) r.onChunk?.(dec.decode(c, { stream: true }))
        if (size > MAX_BODY) {
          partial = true
          req.destroy()
          done()
        }
      })
      // An event stream only ends when the user stops it: that is not a failure.
      if (sse) keep = () => { partial = true; done() }
      src.on('end', done)
      src.on('error', fail)
    })
    const fail = (e: Error) => (keep && r.signal?.aborted ? keep() : reject(e))
    req.on('error', fail)
    req.end(r.body)
  })
}

export async function sendHttp(r: HttpRequest): Promise<HttpResponse> {
  const t0 = performance.now()
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), r.timeoutMs)
  const signal = r.signal ? AbortSignal.any([r.signal, timeout.signal]) : timeout.signal
  let cur = r
  let url = new URL(r.url)
  try {
    for (let hop = 0; ; hop++) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(t('Endereço não suportado: {url}', { url: url.protocol }))
      const route = r.net ? await r.net.route(url.href) : null
      const jar = r.cookies ? r.net : undefined
      const { res, body, partial } = await once(jar ? { ...cur, headers: jar.withCookies(url.href, cur.headers) } : cur, url, signal, route, (h) => {
        jar?.keepCookies(url.href, h.headers['set-cookie'])
        if (/^text\/event-stream/i.test(String(h.headers['content-type'] || ''))) clearTimeout(timer)
      })
      const status = res.statusCode!
      const to = res.headers.location
      if (r.redirects && to && [301, 302, 303, 307, 308].includes(status)) {
        if (hop >= 10) throw new Error(t('Redirecionamentos demais (mais de 10)'))
        const next = new URL(to, url)
        const get = status === 303 ? cur.method !== 'HEAD' : (status === 301 || status === 302) && cur.method === 'POST'
        let headers = cur.headers
        if (get) headers = headers.filter(([k]) => !/^content-/i.test(k))
        // Credentials never follow a redirect to another site.
        if (next.origin !== url.origin) headers = headers.filter(([k]) => !SECRET_NAME.test(k) && k.toLowerCase() !== 'host')
        cur = { ...cur, headers, ...(get && { method: 'GET', body: undefined }) }
        url = next
        continue
      }
      const headers: [string, string][] = []
      for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i], res.rawHeaders[i + 1]])
      return { url: url.href, status, statusText: res.statusMessage || http.STATUS_CODES[status] || '', headers, body, ms: Math.round(performance.now() - t0), partial }
    }
  } catch (e) {
    throw new Error(explain(e, url, timeout.signal.aborted, r))
  } finally {
    clearTimeout(timer)
  }
}

function explain(e: any, url: URL, timedOut: boolean, r: HttpRequest): string {
  if (r.signal?.aborted) return t('Cancelado')
  if (timedOut) return t('Sem resposta em {s} s', { s: r.timeoutMs / 1000 })
  const code = e.code || e.errors?.[0]?.code
  if (/^ERR_PROXY/.test(String(code))) return t('O proxy recusou a conexão: {why}', { why: e.message })
  if (code === 'ECONNREFUSED') return t('Conexão recusada em {host} (o servidor está rodando?)', { host: url.host })
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return t('Não achei o endereço {host}', { host: url.hostname })
  if (code === 'ECONNRESET') return t('O servidor fechou a conexão')
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/.test(String(code))) return t('Certificado TLS não confiável ({code}). Se for um servidor seu, desligue "Verificar TLS" em Opções.', { code })
  return e.message || String(code)
}
