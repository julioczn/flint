// What every connection shares: the proxy, certificates for some servers and the
// cookies. Kept on this computer only, encrypted; never in the GitHub repository.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { CookieJar } from 'tough-cookie'
import type { CertificateFor, CookieInfo, NetworkSettings } from '../../shared/bridge.mts'
import { t } from '../../shared/i18n.mts'
import { decrypt, encrypt } from '../lib/secret.cts'
import type { Safe } from '../lib/secret.cts'

export interface TlsFiles { cert?: Buffer; key?: Buffer; pfx?: Buffer; passphrase?: string; ca?: (Buffer | string)[] }
export interface Route { agent: http.Agent; tls: TlsFiles; /** http://user:pass@host:port, or '' for a direct connection. */ proxy: string }

/** A small encrypted JSON file; without a folder, memory only. */
export class SecretFile<T> {
  declare file: string | null
  declare safe: Safe | null
  constructor(dir: string | null, name: string, safe: Safe | null) {
    this.file = dir && path.join(dir, name)
    this.safe = safe
  }
  read(or: T): T {
    try {
      return this.file ? JSON.parse(decrypt(this.safe!, JSON.parse(fs.readFileSync(this.file, 'utf8')).data)) : or
    } catch {
      return or
    }
  }
  write(v: T): void {
    if (!this.file) return
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ data: encrypt(this.safe!, JSON.stringify(v)) }), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
export function cleanNetwork(v: any): NetworkSettings {
  return {
    proxy: ['system', 'manual', 'none'].includes(v?.proxy) ? v.proxy : 'system',
    url: text(v?.url), bypass: typeof v?.bypass === 'string' ? v.bypass.trim() : 'localhost, 127.0.0.1, ::1', ca: text(v?.ca),
    certs: (Array.isArray(v?.certs) ? v.certs : []).map((c: any): CertificateFor => ({ host: text(c?.host), cert: text(c?.cert), key: text(c?.key), pfx: text(c?.pfx), passphrase: typeof c?.passphrase === 'string' ? c.passphrase : '' })),
  }
}

/** "api.x.com", "*.x.com", ".x.com", with or without ":port", against a host. */
export function hostMatches(pattern: string, url: URL): boolean {
  const m = /^(\*?\.)?(.+?)(?::(\d+))?$/.exec(pattern.trim().toLowerCase().replace(/^\[|\]$/g, ''))
  if (!m) return false
  if (pattern.trim() === '*') return true
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  // "::1" is an address, not a host and a port.
  if (pattern.includes('::')) return host === pattern.trim()
  const port = url.port || (/^(https|wss|grpcs):$/.test(url.protocol) ? '443' : '80')
  return (!m[3] || m[3] === port) && (m[1] ? host.endsWith('.' + m[2]) : host === m[2])
}

const readFile = (file: string): Buffer => {
  try {
    return fs.readFileSync(file)
  } catch {
    throw new Error(t('Não consegui ler o certificado {file}', { file }))
  }
}

export class Network {
  declare settings: NetworkSettings
  declare jar: CookieJar
  declare private config: SecretFile<unknown>
  declare private cookieFile: SecretFile<any>
  declare private timer: NodeJS.Timeout | undefined
  /** The system's answer for a URL, as in PAC files ("PROXY host:port; DIRECT"). */
  declare private system: ((url: string) => Promise<string>) | null

  constructor(dir: string | null = null, safe: Safe | null = null, system: ((url: string) => Promise<string>) | null = null) {
    this.config = new SecretFile(dir, 'network.json', safe)
    this.cookieFile = new SecretFile(dir, 'cookies.json', safe)
    this.settings = cleanNetwork(this.config.read(null))
    this.system = system
    this.jar = this.newJar()
  }
  private newJar(): CookieJar {
    const saved = this.cookieFile.read(null)
    try {
      if (saved) return CookieJar.deserializeSync(saved)
    } catch {}
    return new CookieJar(undefined, { looseMode: true })
  }
  save(v: unknown): NetworkSettings {
    const s = cleanNetwork(v)
    s.certs = s.certs.filter((c) => c.host || c.cert || c.pfx)
    if (s.proxy === 'manual') {
      if (s.url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s.url)) s.url = 'http://' + s.url
      if (!URL.canParse(s.url) || !/^https?:$/.test(new URL(s.url).protocol)) throw new Error(t('Informe o proxy como http://servidor:porta'))
    }
    // Better to know now than in the next request.
    for (const file of [s.ca, ...s.certs.flatMap((c) => [c.cert, c.key, c.pfx])]) if (file) readFile(file)
    this.settings = s
    this.config.write(s)
    return s
  }

  async proxyFor(url: URL): Promise<string> {
    const s = this.settings
    if (s.proxy === 'none') return ''
    if (s.proxy === 'manual') return s.bypass.split(/[,;\s]+/).some((p) => p && hostMatches(p, url)) ? '' : s.url
    const web = url.href.replace(/^ws/i, 'http').replace(/^grpc/i, 'http')
    if (this.system) {
      const m = /^\s*(PROXY|HTTPS)\s+(\S+)/i.exec((await this.system(web).catch(() => '')).split(';').find((x) => !/^\s*SOCKS/i.test(x)) || '')
      return m ? `${m[1].toUpperCase() === 'HTTPS' ? 'https' : 'http'}://${m[2]}` : ''
    }
    // The command line: the usual variables.
    const env = (n: string) => process.env[n] || process.env[n.toLowerCase()] || ''
    if (env('NO_PROXY').split(/[,\s]+/).some((p) => p && (hostMatches(p, url) || hostMatches('.' + p.replace(/^\./, ''), url)))) return ''
    return web.startsWith('https') ? env('HTTPS_PROXY') : env('HTTP_PROXY')
  }
  tlsFor(url: URL): TlsFiles {
    if (!/^(https|wss|grpcs):$/.test(url.protocol)) return {}
    const c = this.settings.certs.find((x) => x.host && hostMatches(x.host, url))
    return {
      ...(this.settings.ca && { ca: [...tls.rootCertificates, readFile(this.settings.ca)] }),
      ...(c?.pfx ? { pfx: readFile(c.pfx) } : c?.cert ? { cert: readFile(c.cert), key: readFile(c.key || c.cert) } : {}),
      ...(c?.passphrase && { passphrase: c.passphrase }),
    }
  }
  async route(href: string): Promise<Route> {
    const url = new URL(href)
    const proxy = await this.proxyFor(url)
    const secure = /^(https|wss):$/.test(url.protocol)
    const options = { keepAlive: false, ...(proxy && { proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } }) } as http.AgentOptions
    return { proxy, tls: this.tlsFor(url), agent: secure ? new https.Agent(options) : new http.Agent(options) }
  }

  // --- cookies ---------------------------------------------------------------------

  /** The Cookie header for a URL: the jar's, under the ones written by hand. */
  cookieHeader(href: string, own = ''): string {
    const names = new Set(own.split(';').map((c) => c.split('=')[0].trim()).filter(Boolean))
    const mine = this.jar.getCookiesSync(href.replace(/^ws/i, 'http')).filter((c) => !names.has(c.key)).map((c) => c.cookieString())
    return [own.trim().replace(/;$/, ''), ...mine].filter(Boolean).join('; ')
  }
  withCookies(href: string, headers: [string, string][]): [string, string][] {
    const value = this.cookieHeader(href, headers.filter(([k]) => k.toLowerCase() === 'cookie').map(([, v]) => v).join('; '))
    const rest = headers.filter(([k]) => k.toLowerCase() !== 'cookie')
    return value ? [...rest, ['Cookie', value]] : rest
  }
  keepCookies(href: string, set: string[] | undefined): void {
    if (!set?.length) return
    for (const c of set) try { this.jar.setCookieSync(c, href, { ignoreError: true }) } catch {}
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 500)
    this.timer.unref()
  }
  cookies(): CookieInfo[] {
    return (this.jar.serializeSync()?.cookies || []).map((c: any) => ({ domain: c.domain, path: c.path, name: c.key, value: c.value, expires: typeof c.maxAge === 'number' ? new Date(Date.parse(c.creation) + c.maxAge * 1000).toISOString() : c.expires && c.expires !== 'Infinity' ? String(c.expires) : null }))
      .sort((a: CookieInfo, b: CookieInfo) => a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name))
  }
  removeCookies(which: Pick<CookieInfo, 'domain' | 'path' | 'name'> | null): void {
    const all = this.jar.serializeSync()!
    all.cookies = which ? all.cookies.filter((c: any) => !(c.domain === which.domain && c.path === which.path && c.key === which.name)) : []
    this.jar = CookieJar.deserializeSync(all)
    this.flush()
  }
  flush(): void {
    clearTimeout(this.timer)
    this.cookieFile.write(this.jar.serializeSync())
  }
}
