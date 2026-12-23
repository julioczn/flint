// cURL ↔ request. Files from other apps: import.mts.
import { kv } from './model.mts'
import type { Auth, KV, Req } from './model.mts'

// --- cURL ------------------------------------------------------------------------------

function shellSplit(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "'") {
      const end = s.indexOf("'", i + 1)
      cur += s.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? s.length : end
      has = true
    } else if (c === '$' && s[i + 1] === "'") {
      // $'…' (what browsers copy): backslash escapes
      i += 2
      for (; i < s.length && s[i] !== "'"; i++) {
        if (s[i] !== '\\') { cur += s[i]; continue }
        const n = s[++i]
        if (n === 'u') { cur += String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16)); i += 4 }
        else if (n === 'x') { cur += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16)); i += 2 }
        else cur += ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[n] ?? n
      }
      has = true
    } else if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && /["\\$`\n]/.test(s[i + 1] || '')) { i++; if (s[i] !== '\n') cur += s[i] }
        else cur += s[i]
      }
      has = true
    } else if (c === '\\') {
      i++
      if (s[i] === '\r') i++
      if (s[i] !== '\n') { cur += s[i] ?? ''; has = true }
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur)
      cur = ''
      has = false
    } else cur += c
  }
  if (has || cur) out.push(cur)
  return out
}

export const isCurl = (s: string): boolean => /^\s*\$?\s*curl(\.exe)?\s/.test(s)

/** Moves ?a=b out of the URL into the params table. */
export function splitUrl(url: string): { url: string; params: KV[] } {
  const q = url.indexOf('?')
  if (q < 0) return { url, params: [] }
  const hash = url.indexOf('#', q)
  const query = url.slice(q + 1, hash < 0 ? undefined : hash)
  const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s } }
  const params = query.split('&').filter(Boolean).map((p) => {
    const i = p.indexOf('=')
    return i < 0 ? kv(dec(p)) : kv(dec(p.slice(0, i)), dec(p.slice(i + 1)))
  })
  return { url: url.slice(0, q), params }
}

export function fromCurl(text: string): Partial<Req> {
  const args = shellSplit(text.trim().replace(/^\$\s*/, '')).slice(1)
  const headers: KV[] = []
  const data: string[] = []
  const form: KV[] = []
  let method = ''
  let url = ''
  let get = false
  let urlencode = false
  let auth: Auth | undefined
  const out: Partial<Req> = {}
  const TAKES = /^(-o|--output|-A|--user-agent|-e|--referer|-b|--cookie|-m|--max-time|--connect-timeout|-x|--proxy|--cacert|--cert|--key|-w|--write-out|--resolve|--retry|-c|--cookie-jar|-T|--upload-file)$/
  for (let i = 0; i < args.length; i++) {
    let a = args[i]
    // -XPOST, -H'…' and --request=POST
    let inline: string | undefined
    const long = /^(--[\w-]+)=([\s\S]*)$/.exec(a)
    if (long) [, a, inline] = long
    else if (/^-[XHduFbAem]./.test(a)) { inline = a.slice(2); a = a.slice(0, 2) }
    const next = () => inline ?? args[++i] ?? ''
    if (a === '-X' || a === '--request') method = next().toUpperCase()
    else if (a === '-H' || a === '--header') {
      const h = next()
      const c = h.indexOf(':')
      if (c > 0) headers.push(kv(h.slice(0, c).trim(), h.slice(c + 1).trim()))
    } else if (/^(-d|--data|--data-raw|--data-binary|--data-ascii)$/.test(a)) data.push(next())
    else if (a === '--data-urlencode') { data.push(next()); urlencode = true }
    else if (a === '--json') { data.push(next()); headers.push(kv('Content-Type', 'application/json')) }
    else if (a === '-F' || a === '--form' || a === '--form-string') {
      const f = next()
      const e = f.indexOf('=')
      const v = f.slice(e + 1)
      form.push(a !== '--form-string' && v.startsWith('@') ? { ...kv(f.slice(0, e), v.slice(1).split(';')[0]), file: true } : kv(f.slice(0, e), v))
    } else if (a === '-u' || a === '--user') {
      const u = next()
      const c = u.indexOf(':')
      auth = { type: 'basic', user: c < 0 ? u : u.slice(0, c), password: c < 0 ? '' : u.slice(c + 1) }
    } else if (a === '-b' || a === '--cookie') headers.push(kv('Cookie', next()))
    else if (a === '-A' || a === '--user-agent') headers.push(kv('User-Agent', next()))
    else if (a === '-e' || a === '--referer') headers.push(kv('Referer', next()))
    else if (a === '-m' || a === '--max-time') out.timeout = Number(next()) || 30
    else if (a === '-G' || a === '--get') get = true
    else if (a === '-I' || a === '--head') method ||= 'HEAD'
    else if (/^-[a-zA-Z]*k[a-zA-Z]*$/.test(a) || a === '--insecure') out.verifyTls = false
    else if (a === '--url') url = next()
    else if (TAKES.test(a)) next()
    else if (!a.startsWith('-') && !url) url = a
  }
  const split = splitUrl(url)
  out.url = split.url
  out.params = split.params
  const type = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value || ''
  const text2 = data.join('&')
  if (get) out.params.push(...splitUrl('?' + text2).params)
  else if (form.length) {
    out.bodyType = 'multipart'
    out.fields = form
  } else if (data.length) {
    if (/json/i.test(type) || (!type && /^\s*[{[]/.test(text2))) Object.assign(out, { bodyType: 'json', body: data.join('') })
    else if (/xml/i.test(type)) Object.assign(out, { bodyType: 'xml', body: data.join('') })
    else if (urlencode || !type || /x-www-form-urlencoded/i.test(type)) Object.assign(out, { bodyType: 'form', fields: splitUrl('?' + text2).params })
    else Object.assign(out, { bodyType: 'text', body: data.join('') })
  }
  const bearer = headers.findIndex((h) => h.key.toLowerCase() === 'authorization' && /^bearer\s/i.test(h.value))
  if (bearer >= 0 && !auth) {
    auth = { type: 'bearer', token: headers[bearer].value.replace(/^bearer\s+/i, '') }
    headers.splice(bearer, 1)
  }
  // The body type and multipart boundary set these themselves.
  out.headers = headers.filter((h) => !(h.key.toLowerCase() === 'content-type' && (/^multipart\//i.test(h.value) || (out.bodyType && out.bodyType !== 'none' && out.bodyType !== 'text'))))
  if (auth) out.auth = auth
  out.method = method || (!get && (data.length || form.length) ? 'POST' : 'GET')
  // A GraphQL call copied from the browser.
  if (out.bodyType === 'json' && /graphql/i.test(out.url)) {
    try {
      const b = JSON.parse(out.body!)
      if (typeof b.query === 'string') Object.assign(out, { kind: 'graphql', query: b.query, variables: b.variables && Object.keys(b.variables).length ? JSON.stringify(b.variables, null, 2) : '', body: '', bodyType: 'none' })
    } catch {}
  }
  return out
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** A sent request (already resolved) as a cURL command. */
export function toCurl(r: { method: string; url: string; headers: [string, string][]; body?: string; fields?: KV[] }): string {
  const parts = [`curl ${r.method === 'GET' ? '' : `-X ${r.method} `}${q(r.url)}`]
  for (const [k, v] of r.headers) parts.push(`-H ${q(`${k}: ${v}`)}`)
  if (r.fields) for (const f of r.fields) parts.push(f.file ? `-F ${q(`${f.key}=@${f.value}`)}` : `--form-string ${q(`${f.key}=${f.value}`)}`)
  else if (r.body) parts.push(`--data-raw ${q(r.body)}`)
  return parts.join(' \\\n  ')
}
