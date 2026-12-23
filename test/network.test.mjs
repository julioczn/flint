import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { cleanNetwork, hostMatches, Network } from '../out/electron/net/network.cjs'
import { OAuth } from '../out/electron/net/oauth.cjs'
import { prepare, Runner } from '../out/electron/net/run.cjs'
import { wsExchange } from '../out/electron/net/ws.cjs'
import { kv, publicDoc, restoreSecrets, secretsOf } from '../out/shared/model.mjs'
import { emptyStore, req, safe, serve, tmp } from './helpers.mjs'

const kit = (n = new Network(), o) => {
  const store = emptyStore()
  const runner = new Runner(store, n, o)
  return { store, runner, net: n, run: (r) => runner.run(prepare(store, req(r)), { runId: 'x', source: 'test' }) }
}

test('hosts: exact, subdomains, ports, addresses', () => {
  const u = (x) => new URL(x)
  for (const [p, x, yes] of [['api.x.com', 'https://api.x.com', 1], ['api.x.com', 'https://b.api.x.com', 0], ['*.x.com', 'https://a.x.com', 1], ['*.x.com', 'https://x.com', 0], ['.x.com', 'https://a.b.x.com', 1], ['x.com:8443', 'https://x.com', 0], ['x.com:443', 'https://x.com', 1], ['evilx.com', 'https://x.com', 0], ['*', 'http://z', 1], ['::1', 'http://[::1]:80', 1]]) assert.equal(hostMatches(p, u(x)), !!yes, `${p} ${x}`)
})

test('cookies: kept, sent back where they belong, through redirects, encrypted on disk', async (t) => {
  const s = await serve(t, (q, r) => {
    if (q.url === '/login') { r.setHeader('Set-Cookie', ['sid=SESSION-VALUE; HttpOnly; Path=/', 'p=1; Path=/other; Max-Age=3600']); r.statusCode = 302; r.setHeader('Location', '/me'); return r.end() }
    r.end(q.headers.cookie || '-')
  })
  const dir = tmp()
  const { run, net: n } = kit(new Network(dir, safe))
  assert.equal((await run({ url: s.url + '/login' })).body, 'sid=SESSION-VALUE')
  assert.equal((await run({ url: s.url + '/x' })).body, 'sid=SESSION-VALUE')
  assert.equal((await run({ url: s.url + '/x', cookies: false })).body, '-')
  // What is written by hand wins; the rest is added.
  assert.equal((await run({ url: s.url + '/other', headers: [kv('Cookie', 'sid=mine')] })).body, 'sid=mine; p=1')
  // "localhost" is another site.
  assert.equal((await run({ url: s.url.replace('127.0.0.1', 'localhost') + '/x' })).body, '-')
  n.flush()
  assert.ok(!fs.readFileSync(path.join(dir, 'cookies.json'), 'utf8').includes('SESSION-VALUE'))
  const again = new Network(dir, safe)
  assert.deepEqual(again.cookies().map((c) => c.name), ['p', 'sid'])
  assert.deepEqual(again.cookies().map((c) => c.expires && Math.round((new Date(c.expires) - Date.now()) / 60000)), [60, null])
  again.removeCookies(again.cookies()[1])
  assert.deepEqual(again.cookies().map((c) => c.name), ['p'])
  again.removeCookies(null)
  assert.equal(new Network(dir, safe).cookies().length, 0)
})

async function proxy(t) {
  const seen = []
  const p = http.createServer((q, r) => { seen.push(`${q.method} ${q.url} ${q.headers['proxy-authorization'] || ''}`.trim()); r.end('from the proxy') })
  p.on('connect', (q, s) => {
    seen.push(`CONNECT ${q.url}`)
    const [h, port] = q.url.split(':')
    const c = net.connect(Number(port), h, () => { s.write('HTTP/1.1 200 OK\r\n\r\n'); c.pipe(s); s.pipe(c) })
    c.on('error', () => s.destroy()); s.on('error', () => c.destroy())
  })
  await new Promise((ok) => p.listen(0, '127.0.0.1', ok))
  t.after(() => { p.closeAllConnections(); p.close() })
  return { seen, url: `http://u:p@127.0.0.1:${p.address().port}`, host: `127.0.0.1:${p.address().port}` }
}
test('proxy: manual, bypassed, from the system, refused', async (t) => {
  const p = await proxy(t)
  const s = await serve(t, (_q, r) => r.end('direct'))
  const { run, net: n } = kit()
  n.save({ proxy: 'manual', url: p.url, bypass: 'localhost, 127.0.0.1' })
  assert.equal((await run({ url: 'http://nowhere.invalid/a' })).body, 'from the proxy')
  assert.deepEqual(p.seen, ['GET http://nowhere.invalid/a Basic dTpw'])
  assert.equal((await run({ url: s.url })).body, 'direct')
  assert.throws(() => n.save({ proxy: 'manual', url: 'socks5://x:1' }), /http:\/\/servidor/)
  n.save({ proxy: 'none' })
  assert.match((await run({ url: 'http://nowhere.invalid/a' })).error, /Não achei/)
  // As Chromium answers for the system's settings, PAC files included.
  const sys = kit(new Network(null, null, async (u) => (u.includes('invalid') ? `SOCKS5 1.1.1.1:1; PROXY ${p.host}; DIRECT` : 'DIRECT')))
  assert.equal((await sys.run({ url: 'http://nowhere.invalid/b' })).body, 'from the proxy')
  assert.equal((await sys.run({ url: s.url })).body, 'direct')
})

// Certificates are made on the spot; without openssl there is nothing to test with.
let openssl = true
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }) } catch { openssl = false }
test('certificates: a private authority and a client certificate, over a proxy, WebSocket too', { skip: !openssl }, async (t) => {
  const dir = tmp()
  const f = (n) => path.join(dir, n)
  const ssl = (...a) => execFileSync('openssl', a, { stdio: 'ignore', cwd: dir })
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-subj', '/CN=Flint test CA', '-days', '2')
  for (const [name, ext] of [['server', 'subjectAltName=IP:127.0.0.1'], ['client', 'extendedKeyUsage=clientAuth']]) {
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`)
    fs.writeFileSync(f('ext'), ext)
    ssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', 'ext')
  }
  const s = https.createServer({ key: fs.readFileSync(f('server.key')), cert: fs.readFileSync(f('server.pem')), ca: fs.readFileSync(f('ca.pem')), requestCert: true, rejectUnauthorized: false }, (q, r) => r.end(q.client.authorized ? q.client.getPeerCertificate().subject.CN : 'anonymous'))
  const wss = new WebSocketServer({ server: s })
  wss.on('connection', (c, q) => c.send(q.client.authorized ? 'known' : 'anonymous'))
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok))
  t.after(() => { s.closeAllConnections(); s.close() })
  const url = `https://127.0.0.1:${s.address().port}`
  const { run, net: n, runner, store } = kit()
  assert.match((await run({ url })).error, /Certificado TLS/)
  n.save({ ca: f('ca.pem') })
  assert.equal((await run({ url })).body, 'anonymous')
  const p = await proxy(t)
  n.save({ proxy: 'manual', url: p.url, bypass: '', ca: f('ca.pem'), certs: [{ host: 'other.dev', cert: f('ca.pem'), key: f('ca.key') }, { host: '127.0.0.1', cert: f('client.pem'), key: f('client.key') }] })
  assert.equal((await run({ url })).body, 'client')
  assert.deepEqual(await wsExchange(await runner.wsTarget(prepare(store, req({ kind: 'ws', url: url.replace('https', 'wss') }))), '', 150), ['known'])
  assert.deepEqual(p.seen, Array(2).fill(`CONNECT ${url.slice(8)}`))
  assert.throws(() => n.save({ certs: [{ host: 'x', cert: f('nope.pem') }] }), /nope\.pem/)
})
test('network settings: kept encrypted, odd files are harmless', () => {
  const dir = tmp()
  new Network(dir, safe).save({ proxy: 'manual', url: 'x.dev:3128', certs: [{ host: '', cert: '' }] })
  assert.deepEqual([new Network(dir, safe).settings.url, new Network(dir, safe).settings.certs.length], ['http://x.dev:3128', 0])
  assert.ok(!fs.readFileSync(path.join(dir, 'network.json'), 'utf8').includes('x.dev'))
  fs.writeFileSync(path.join(dir, 'network.json'), '{')
  fs.writeFileSync(path.join(dir, 'cookies.json'), '{}')
  assert.equal(new Network(dir, safe).settings.proxy, 'system')
  assert.equal(cleanNetwork({ proxy: 'x', certs: 1 }).proxy, 'system')
})

// --- OAuth 2 ---------------------------------------------------------------------------

function idp(t) {
  let n = 0
  const codes = new Map()
  const seen = []
  return serve(t, (q, r, body) => {
    const u = new URL(q.url, 'http://x')
    if (u.pathname === '/api') return r.end(q.headers.authorization || '-')
    if (u.pathname === '/authorize') {
      codes.set('C1', u.searchParams)
      r.statusCode = 302
      r.setHeader('Location', `${u.searchParams.get('redirect_uri')}?code=C1&state=${u.searchParams.get('state')}`)
      return r.end()
    }
    const f = Object.fromEntries(new URLSearchParams(body))
    seen.push({ ...f, basic: q.headers.authorization })
    r.setHeader('content-type', 'application/json')
    const fail = (error, error_description) => { r.statusCode = 400; r.end(JSON.stringify({ error, error_description })) }
    if (f.grant_type === 'authorization_code') {
      const a = codes.get(f.code)
      if (crypto.createHash('sha256').update(f.code_verifier).digest('base64url') !== a.get('code_challenge') || f.redirect_uri !== a.get('redirect_uri')) return fail('invalid_grant')
    }
    if (f.grant_type === 'refresh_token' && f.refresh_token !== 'REFRESH-1') return fail('invalid_grant')
    if (f.grant_type === 'password' && f.password !== 'pw') return fail('invalid_grant', 'Senha errada')
    r.end(JSON.stringify({ access_token: `ACCESS-${++n}`, expires_in: f.scope === 'short' ? 1 : 3600, ...(f.grant_type === 'authorization_code' && { refresh_token: 'REFRESH-1' }) }))
  }).then((s) => Object.assign(s, { asked: seen }))
}
test('oauth: client credentials, one token for all, renewed, both ways to say who asks', async (t) => {
  const s = await idp(t)
  const { store, run } = kit()
  store.saveEnv({ id: 'e1', name: 'l', vars: [{ name: 'sec', value: 'S&1', secret: true }] })
  const auth = { type: 'oauth2', grant: 'client', tokenUrl: s.url + '/token', clientId: 'id', clientSecret: '{{sec}}', clientIn: 'header', scope: 'a b' }
  const all = await Promise.all([1, 2, 3].map(() => run({ url: s.url + '/api', auth })))
  assert.deepEqual(all.map((r) => r.body), Array(3).fill('Bearer ACCESS-1'))
  assert.deepEqual(s.asked, [{ grant_type: 'client_credentials', scope: 'a b', basic: 'Basic ' + Buffer.from('id:S%261').toString('base64') }])
  const short = { ...auth, scope: 'short', clientIn: 'body' }
  assert.equal((await run({ url: s.url + '/api', auth: short })).body, 'Bearer ACCESS-2')
  assert.equal((await run({ url: s.url + '/api', auth: short })).body, 'Bearer ACCESS-3')
  assert.deepEqual([s.asked[1].client_secret, s.asked[1].basic], ['S&1', undefined])
  // From the collection, and a header written by hand wins.
  store.saveCollection({ id: 'c1', name: 'c', auth })
  assert.equal((await run({ url: s.url + '/api' })).body, 'Bearer ACCESS-1')
  assert.equal((await run({ url: s.url + '/api', headers: [kv('Authorization', 'X')] })).body, 'X')
  assert.match((await run({ url: s.url + '/api', auth: { ...auth, grant: 'password', user: 'u', password: 'no' } })).error, /Senha errada/)
})
test('oauth: sign in with the browser, renew, refuse strangers', async (t) => {
  const s = await idp(t)
  const dir = tmp()
  const n = new Network()
  const o = new OAuth(n, dir, safe)
  const { run } = kit(n, o)
  const port = await new Promise((ok) => { const x = net.createServer().listen(0, '127.0.0.1', () => { const { port } = x.address(); x.close(() => ok(port)) }) })
  const c = { type: 'oauth2', grant: 'code', tokenUrl: s.url + '/token', authUrl: s.url + '/authorize?tenant=1', clientId: 'id', clientSecret: '', clientIn: 'header', scope: 'openid', audience: '', redirect: `http://localhost:${port}/cb` }
  assert.match((await run({ url: s.url + '/api', auth: c })).error, /Entre primeiro/)
  let forged
  const st = await o.login(c, async (url) => {
    forged = (await fetch(`http://127.0.0.1:${port}/cb?code=EVIL&state=x`)).status
    assert.match(await (await fetch(url)).text(), /Pode voltar/)
  })
  assert.deepEqual([forged, st.has, st.renews], [404, true, true])
  assert.equal((await run({ url: s.url + '/api', auth: c })).body, 'Bearer ACCESS-1')
  assert.ok(!fs.readFileSync(path.join(dir, 'oauth.json'), 'utf8').includes('ACCESS'))
  // Kept for the next time, and renewed by itself when it ends.
  const later = new OAuth(n, dir, safe)
  Object.values(later.tokens)[0].expires = Date.now() - 1
  assert.equal(await later.token(c), 'ACCESS-2')
  Object.assign(Object.values(later.tokens)[0], { expires: 1, refresh: 'gone' })
  await assert.rejects(later.token(c), /expirou/)
  await assert.rejects(o.login({ ...c, redirect: 'https://x.dev/cb' }, () => {}), /deste computador/)
  await assert.rejects(o.login({ ...c, authUrl: 'file:///etc' }, () => {}), /URL de autorização/)
  const waiting = o.login(c, () => o.cancel())
  await assert.rejects(waiting, /Cancelado/)
})
test('oauth: the secret typed stays here', () => {
  const d = { collections: [{ id: 'c', name: 'c', auth: { type: 'oauth2', grant: 'client', clientSecret: 'LIT' } }], requests: [], environments: [], protos: [] }
  assert.equal(publicDoc(d).collections[0].auth.clientSecret, '')
  assert.deepEqual(restoreSecrets(publicDoc(d), secretsOf(d)), d)
})
