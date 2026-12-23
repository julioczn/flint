// OAuth 2: gets, renews and keeps access tokens. The browser is the system's,
// coming back to an address on this computer (RFC 8252), always with PKCE.
import crypto from 'node:crypto'
import http from 'node:http'
import type { OAuthStatus } from '../../shared/bridge.mts'
import type { Auth } from '../../shared/model.mts'
import { t } from '../../shared/i18n.mts'
import type { Safe } from '../lib/secret.cts'
import { sendHttp } from './http.cts'
import { SecretFile } from './network.cts'
import type { Network } from './network.cts'

interface Token { access: string; refresh?: string; /** ms since 1970 */ expires?: number }
/** Auth of type "oauth2" with its variables filled in. */
export type OAuthConfig = Auth
export const REDIRECT = 'http://127.0.0.1:49421/callback'

const b64url = (b: Buffer) => b.toString('base64url')
const page = (title: string) => `<!doctype html><meta charset="utf-8"><title>Flint</title><style>body{display:grid;place-items:center;height:90vh;background:#0a0a0a;color:#eee;font:16px system-ui}</style><p>${title}</p>`

export class OAuth {
  declare net: Network
  declare private file: SecretFile<Record<string, Token>>
  declare private tokens: Record<string, Token>
  declare private busy: Map<string, Promise<Token>>
  declare private waiting: ((e: Error) => void) | null

  constructor(net: Network, dir: string | null = null, safe: Safe | null = null) {
    this.net = net
    this.file = new SecretFile(dir, 'oauth.json', safe)
    this.tokens = this.file.read({})
    this.busy = new Map()
    this.waiting = null
  }
  private key(c: OAuthConfig): string {
    return crypto.createHash('sha256').update(JSON.stringify([c.grant, c.tokenUrl, c.authUrl, c.clientId, c.clientSecret, c.scope, c.audience, c.user, c.password].map((x) => x || ''))).digest('hex')
  }
  private keep(c: OAuthConfig, tk: Token): Token {
    this.tokens[this.key(c)] = tk
    this.file.write(this.tokens)
    return tk
  }
  status(c: OAuthConfig): OAuthStatus {
    const tk = this.tokens[this.key(c)]
    return { has: !!tk, expires: tk?.expires || null, renews: !!tk?.refresh || c.grant !== 'code' }
  }
  forget(c: OAuthConfig): void {
    delete this.tokens[this.key(c)]
    this.file.write(this.tokens)
  }
  /** Every token kept, for masking. */
  values(): string[] {
    return Object.values(this.tokens).flatMap((x) => [x.access, x.refresh || '']).filter(Boolean)
  }

  /** A token that works now: the one kept, a renewed one, or a new one when nobody has to sign in. */
  async token(c: OAuthConfig, signal?: AbortSignal): Promise<string> {
    const key = this.key(c)
    const have = this.tokens[key]
    if (have && (!have.expires || have.expires > Date.now() + 30_000)) return have.access
    // Several requests at once ask for one token.
    let job = this.busy.get(key)
    if (!job) {
      job = this.renew(c, have, signal).finally(() => this.busy.delete(key))
      this.busy.set(key, job)
    }
    return (await job).access
  }
  private async renew(c: OAuthConfig, have: Token | undefined, signal?: AbortSignal): Promise<Token> {
    if (have?.refresh) try {
      return this.keep(c, { refresh: have.refresh, ...(await this.ask(c, { grant_type: 'refresh_token', refresh_token: have.refresh }, signal)) })
    } catch (e) {
      if (signal?.aborted) throw e
    }
    if (c.grant === 'client') return this.keep(c, await this.ask(c, { grant_type: 'client_credentials', ...this.extra(c) }, signal))
    if (c.grant === 'password') return this.keep(c, await this.ask(c, { grant_type: 'password', username: c.user || '', password: c.password || '', ...this.extra(c) }, signal))
    throw new Error(have ? t('O login expirou. Entre de novo na aba de autenticação.') : t('Entre primeiro, na aba de autenticação.'))
  }
  private extra(c: OAuthConfig): Record<string, string> {
    return { ...(c.scope && { scope: c.scope }), ...(c.audience && { audience: c.audience }) }
  }
  private async ask(c: OAuthConfig, form: Record<string, string>, signal?: AbortSignal): Promise<Token> {
    if (!/^https?:\/\//i.test(c.tokenUrl || '')) throw new Error(t('Informe a URL do token'))
    const headers: [string, string][] = [['Content-Type', 'application/x-www-form-urlencoded'], ['Accept', 'application/json']]
    const body = new URLSearchParams(form)
    if (c.clientSecret && c.clientIn !== 'body') headers.push(['Authorization', 'Basic ' + Buffer.from(`${encodeURIComponent(c.clientId || '')}:${encodeURIComponent(c.clientSecret)}`).toString('base64')])
    else {
      body.set('client_id', c.clientId || '')
      if (c.clientSecret) body.set('client_secret', c.clientSecret)
    }
    const r = await sendHttp({ method: 'POST', url: c.tokenUrl!, headers, body: Buffer.from(body.toString()), timeoutMs: 30_000, redirects: false, verifyTls: true, signal, net: this.net })
    let j: any = {}
    try { j = JSON.parse(r.body.toString('utf8')) } catch {}
    if (r.status >= 300 || typeof j.access_token !== 'string') throw new Error(t('O servidor de login recusou: {why}', { why: j.error_description || j.error || `HTTP ${r.status}` }))
    const life = Number(j.expires_in)
    return { access: j.access_token, ...(j.refresh_token && { refresh: String(j.refresh_token) }), ...(life > 0 && { expires: Date.now() + life * 1000 }) }
  }

  /** Opens the browser and waits for it to come back. For the other grants, just gets a new token. */
  async login(c: OAuthConfig, open: (url: string) => unknown, waitMs = 5 * 60_000): Promise<OAuthStatus> {
    if (c.grant !== 'code') {
      this.forget(c)
      await this.token(c)
      return this.status(c)
    }
    if (!/^https?:\/\//i.test(c.authUrl || '')) throw new Error(t('Informe a URL de autorização'))
    const back = new URL(c.redirect || REDIRECT)
    if (back.protocol !== 'http:' || !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(back.hostname)) throw new Error(t('O endereço de retorno precisa ser deste computador, como {url}', { url: REDIRECT }))
    this.cancel()
    const state = b64url(crypto.randomBytes(24))
    const verifier = b64url(crypto.randomBytes(48))
    const servers: http.Server[] = []
    try {
      const code = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(t('O login não terminou a tempo'))), waitMs)
        this.waiting = (e) => { clearTimeout(timer); reject(e) }
        const onRequest: http.RequestListener = (q, r) => {
          const u = new URL(q.url || '/', back)
          r.setHeader('Content-Type', 'text/html; charset=utf-8')
          // Anything on this computer can call here: only the answer to this login counts.
          if (u.pathname !== back.pathname || u.searchParams.get('state') !== state) { r.statusCode = 404; return r.end(page('404')) }
          clearTimeout(timer)
          const got = u.searchParams.get('code')
          r.end(page(got ? t('Pronto. Pode voltar ao Flint.') : t('O login não foi concluído. Volte ao Flint.')))
          if (got) resolve(got)
          else reject(new Error(t('O servidor de login recusou: {why}', { why: u.searchParams.get('error_description') || u.searchParams.get('error') || '?' })))
        }
        // "localhost" may be either address, as the browser prefers.
        const hosts = back.hostname === 'localhost' ? ['127.0.0.1', '::1'] : [back.hostname.replace(/^\[|\]$/g, '')]
        let left = hosts.length
        let ready = 0
        const settled = () => {
          if (--left) return
          if (!ready) { clearTimeout(timer); return reject(new Error(t('A porta {port} está em uso por outro programa', { port: back.port || 80 }))) }
          const u = new URL(c.authUrl!)
          const q = { response_type: 'code', client_id: c.clientId || '', redirect_uri: c.redirect || REDIRECT, state, code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', ...this.extra(c) }
          for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v)
          open(u.href)
        }
        for (const host of hosts) {
          const s = http.createServer(onRequest)
          servers.push(s)
          s.once('error', settled)
          s.listen(Number(back.port || 80), host, () => { ready++; s.removeListener('error', settled); settled() })
        }
      })
      this.keep(c, await this.ask(c, { grant_type: 'authorization_code', code, redirect_uri: c.redirect || REDIRECT, code_verifier: verifier }))
      return this.status(c)
    } finally {
      this.waiting = null
      for (const s of servers) { s.close(); s.closeIdleConnections() }
    }
  }
  cancel(): void {
    this.waiting?.(new Error(t('Cancelado')))
    this.waiting = null
  }
}
