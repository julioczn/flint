import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import http from 'node:http'
import { WebSocketServer } from 'ws'
import { Server } from 'socket.io'
import { buildSchema, graphql } from 'graphql'
import { prepare, Runner } from '../out/electron/net/run.cjs'
import { sendHttp } from '../out/electron/net/http.cjs'
import { WsSessions, wsExchange } from '../out/electron/net/ws.cjs'
import { IoSessions, ioArgs, ioExchange } from '../out/electron/net/socketio.cjs'
import { kv } from '../out/shared/model.mjs'
import { emptyStore, req, serve, tmp, until } from './helpers.mjs'

const require = createRequire(import.meta.url)
const plain = { headers: [], method: 'GET', timeoutMs: 3000, redirects: true, verifyTls: true }
function kit() {
  const store = emptyStore()
  const runner = new Runner(store)
  const run = (r, o = {}) => runner.run(prepare(store, r), { runId: 'x', source: 'test', ...o })
  return { store, runner, run }
}

test('http: variables, params, auth of the collection, JSON body', async (t) => {
  const s = await serve(t, (q, r) => { r.setHeader('content-type', 'application/json'); r.end('{"ok":true}') })
  const { store, run } = kit()
  store.saveEnv({ id: 'e1', name: 'l', vars: [{ name: 'base', value: s.url }, { name: 'tk', value: 'T1', secret: true }] })
  store.saveCollection({ id: 'c1', name: 'API', auth: { type: 'bearer', token: '{{tk}}' } })
  const r = await run(req({ method: 'POST', url: '{{base}}/a?z=0', params: [kv('q', 'a b&c'), kv('off', '1', false)], bodyType: 'json', body: '{"t":"{{tk}}"}' }))
  assert.deepEqual([r.ok, r.status, r.body], [true, 200, '{"ok":true}'])
  const [got] = s.seen
  assert.equal(got.url, '/a?z=0&q=a%20b%26c')
  assert.equal(got.headers.authorization, 'Bearer T1')
  assert.equal(got.headers['content-type'], 'application/json')
  assert.equal(got.body, '{"t":"T1"}')
})
test('http: a missing variable stops the send', () => {
  const { store } = kit()
  assert.throws(() => prepare(store, req({ url: 'http://{{nope}}/' })), /\{\{nope\}\}/)
  assert.throws(() => prepare(store, req({ url: '' })), /URL/)
})
test('http: form and multipart', async (t) => {
  const s = await serve(t, (q, r) => r.end())
  const { run } = kit()
  const f = path.join(tmp(), 'a.txt')
  fs.writeFileSync(f, 'FILE')
  await run(req({ method: 'POST', url: s.url, bodyType: 'form', fields: [kv('a', '1 2'), kv('b', '&')] }))
  assert.equal(s.seen[0].body, 'a=1%202&b=%26')
  await run(req({ method: 'POST', url: s.url, bodyType: 'multipart', fields: [kv('n', 'v'), { ...kv('doc', f), file: true }] }))
  assert.match(s.seen[1].headers['content-type'], /^multipart\/form-data; boundary=/)
  assert.match(s.seen[1].body, /name="doc"; filename="a.txt"[\s\S]*FILE/)
})
test('http: decompression', async (t) => {
  const s = await serve(t, (q, r) => { const br = q.url === '/br'; r.setHeader('content-encoding', br ? 'br' : 'gzip'); r.end((br ? zlib.brotliCompressSync : zlib.gzipSync)('olá')) })
  for (const p of ['/gz', '/br']) assert.equal((await sendHttp({ ...plain, url: s.url + p })).body.toString(), 'olá')
})
test('http: credentials do not follow a redirect to another origin', async (t) => {
  const other = await serve(t, (q, r) => r.end('there'))
  const s = await serve(t, (q, r) => { r.statusCode = q.url === '/same' ? 302 : 307; r.setHeader('location', q.url === '/same' ? '/other' : other.url + '/x'); if (q.url === '/end') r.statusCode = 200; r.end() })
  const r = await sendHttp({ ...plain, method: 'POST', body: Buffer.from('b'), url: s.url + '/same', headers: [['Authorization', 'x'], ['Cookie', 'c'], ['X-Api-Key', 'k'], ['X-Ok', '1'], ['Content-Type', 'text/plain']] })
  assert.equal(r.body.toString(), 'there')
  assert.equal(s.seen[1].headers.authorization, 'x')
  const h = other.seen[0].headers
  assert.deepEqual([h.authorization, h.cookie, h['x-api-key'], h['x-ok'], h['content-type'], other.seen[0].method], [undefined, undefined, undefined, '1', undefined, 'GET'])
  assert.equal((await sendHttp({ ...plain, redirects: false, url: s.url + '/same' })).status, 302)
})
test('http: errors say what happened', async (t) => {
  const s = await serve(t, () => new Promise(() => {}))
  await assert.rejects(sendHttp({ ...plain, timeoutMs: 80, url: s.url }), /Sem resposta em/)
  await assert.rejects(sendHttp({ ...plain, url: 'http://127.0.0.1:1' }), /recusada/)
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 30)
  await assert.rejects(sendHttp({ ...plain, url: s.url, signal: ac.signal }), /Cancelado/)
})
test('http: an event stream arrives live and keeps what came when stopped', async (t) => {
  const s = await serve(t, (q, r) => { r.setHeader('content-type', 'text/event-stream'); r.write('data: 1\n\n') })
  const ac = new AbortController()
  const live = []
  const r = await sendHttp({ ...plain, timeoutMs: 60000, url: s.url, signal: ac.signal, onChunk: (c) => { live.push(c); ac.abort() } })
  assert.deepEqual([live.join(''), r.body.toString(), r.partial], ['data: 1\n\n', 'data: 1\n\n', true])
})
test('http: binary and image bodies', async (t) => {
  const s = await serve(t, (q, r) => { r.setHeader('content-type', q.url === '/i' ? 'image/png' : 'application/octet-stream'); r.end(Buffer.from([0, 1, 2])) })
  const { run } = kit()
  assert.match((await run(req({ url: s.url + '/i' }))).image, /^data:image\/png;base64,AAEC$/)
  assert.equal((await run(req({ url: s.url + '/b' }))).binary, true)
})
test('captures go to the active environment as secrets', async (t) => {
  const s = await serve(t, (q, r) => r.end('{"data":{"token":"abc"}}'))
  const { store, run } = kit()
  const r = store.saveRequest(req({ url: s.url, captures: [kv('token', 'data.token')] }))
  assert.deepEqual((await run(r)).captured, ['token'])
  assert.deepEqual(store.vars(), [{ name: 'token', value: 'abc', secret: true }])
})

test('graphql: query, errors with 200, schema', async (t) => {
  const schema = buildSchema('type Query { hi(n: String): String }')
  const s = await serve(t, async (q, r, body) => { const { query, variables } = JSON.parse(body); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(await graphql({ schema, source: query, variableValues: variables, rootValue: { hi: ({ n }) => `oi ${n}` } }))) })
  const { store, runner, run } = kit()
  const g = req({ kind: 'graphql', url: s.url, query: 'query($n: String) { hi(n: $n) }', variables: '{"n":"Ju"}' })
  assert.equal(JSON.parse((await run(g)).body).data.hi, 'oi Ju')
  const bad = await run({ ...g, query: '{ nope }', variables: '' })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /nope/)
  assert.match(await runner.graphqlSchema(prepare(store, g)), /hi\(n: String\): String/)
  assert.throws(() => prepare(store, { ...g, variables: '{' }), /JSON/)
})
test('json-rpc: envelope and errors', async (t) => {
  const s = await serve(t, (q, r, body) => { const m = JSON.parse(body); r.end(JSON.stringify(m.method === 'ok' ? { jsonrpc: '2.0', id: m.id, result: m.params } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no method' } })) })
  const { run } = kit()
  const r = await run(req({ kind: 'jsonrpc', url: s.url, rpcMethod: 'ok', body: '{"id":12345678901234567890}' }))
  assert.match(r.body, /"result"/)
  assert.match(s.seen[0].body, /"params":\{"id":12345678901234567890\}/)
  assert.equal((await run(req({ kind: 'jsonrpc', url: s.url, rpcMethod: 'x' }))).error, '-32601: no method')
})

test('websocket: a session, and one exchange', async (t) => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((r) => wss.on('listening', r))
  t.after(() => { for (const c of wss.clients) c.terminate(); wss.close() })
  let head
  wss.on('connection', (c, q) => { head = q.headers; c.on('message', (m) => c.send('eco ' + m)) })
  const to = { url: `ws://127.0.0.1:${wss.address().port}`, headers: [['X-A', '1']], verifyTls: true, timeoutMs: 2000 }
  const ev = []
  const ws = new WsSessions((e) => ev.push(e))
  ws.connect('r', to)
  await until(() => ev.some((e) => e.type === 'open'))
  ws.send('r', 'oi')
  await until(() => ev.some((e) => e.type === 'in'))
  ws.close('r')
  await until(() => ev.some((e) => e.type === 'close'))
  assert.deepEqual(ev.map((e) => e.type), ['open', 'out', 'in', 'close'])
  assert.equal(ev[2].text, 'eco oi')
  assert.equal(head['x-a'], '1')
  assert.deepEqual(await wsExchange(to, 'x', 150), ['eco x'])
})

test('grpc: .proto, every streaming shape, metadata, errors', async (t) => {
  const grpc = require('@grpc/grpc-js')
  const loader = require('@grpc/proto-loader')
  const common = 'syntax = "proto3"; package demo; enum Mood { OK = 0; BAD = 1; } message Req { string name = 1; int64 big = 2; repeated string tags = 3; Mood mood = 4; Sub sub = 5; oneof pick { string a = 6; string b = 7; } map<string, string> labels = 8; } message Sub { bool on = 1; }'
  const main = 'syntax = "proto3"; package demo; import "common.proto"; message Res { string text = 1; int64 big = 2; } service Greeter { rpc Hi(Req) returns (Res); rpc Many(Req) returns (stream Res); rpc Sum(stream Req) returns (Res); rpc Chat(stream Req) returns (stream Res); }'
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'common.proto'), common)
  fs.writeFileSync(path.join(dir, 'main.proto'), main)
  const pkg = grpc.loadPackageDefinition(loader.loadSync(path.join(dir, 'main.proto'), { includeDirs: [dir], longs: String }))
  const server = new grpc.Server()
  server.addService(pkg.demo.Greeter.service, {
    Hi: (c, cb) => (c.request.name === 'err' ? cb({ code: 5, details: 'sumiu' }) : cb(null, { text: `oi ${c.request.name} ${c.metadata.get('x-k')[0] || ''}`, big: c.request.big })),
    Many: (c) => { for (let i = 0; i < 3; i++) c.write({ text: String(i) }); c.end() },
    Sum: (c, cb) => { let n = 0; c.on('data', () => n++); c.on('end', () => cb(null, { text: String(n) })) },
    Chat: (c) => { c.on('data', (m) => c.write({ text: m.name })); c.on('end', () => c.end()) },
  })
  const { ReflectionService } = require('@grpc/reflection'); new ReflectionService(loader.loadSync(path.join(dir, 'main.proto'), { includeDirs: [dir] })).addToServer(server)
  const port = await new Promise((ok, no) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? no(e) : ok(p))))
  t.after(() => server.forceShutdown())
  const { store, runner, run } = kit()
  store.saveProto({ id: 'common.proto', text: common })
  store.saveProto({ id: 'main.proto', text: main })
  for (const proto of ['main.proto', '']) {
    const g = (p) => req({ kind: 'grpc', proto, url: `grpc://127.0.0.1:${port}`, ...p })
    const list = await runner.grpcMethods(prepare(store, g()))
    const greeter = list.filter((m) => m.path.startsWith('demo.Greeter/'))
    assert.deepEqual(greeter.map((m) => m.type), ['unary', 'server', 'client', 'bidi'])
    assert.deepEqual(JSON.parse(greeter[0].template), { name: '', big: 0, tags: [''], mood: 0, sub: { on: false }, a: '', labels: {} })
    assert.equal((await run(g({ rpcMethod: 'demo.Greeter/Hi', body: greeter[0].template }))).error, undefined, 'the example can be sent as it is')
    const hi = await run(g({ rpcMethod: 'demo.Greeter/Hi', body: '{"name":"Ju","big":"9007199254740993"}', headers: [kv('X-K', 'v')] }))
    assert.deepEqual([hi.ok, JSON.parse(hi.body)], [true, { text: 'oi Ju v', big: '9007199254740993' }])
    assert.equal(JSON.parse((await run(g({ rpcMethod: 'demo.Greeter/Many', body: '' }))).body).length, 3)
    assert.equal(JSON.parse((await run(g({ rpcMethod: 'demo.Greeter/Sum', body: '[{},{}]' }))).body).text, '2')
    assert.deepEqual(JSON.parse((await run(g({ rpcMethod: 'demo.Greeter/Chat', body: '[{"name":"a"},{"name":"b"}]' }))).body).map((x) => x.text), ['a', 'b'])
    const err = await run(g({ rpcMethod: 'demo.Greeter/Hi', body: '{"name":"err"}' }))
    assert.deepEqual([err.ok, err.status, err.statusText, err.error], [false, 5, 'NOT_FOUND', 'sumiu'])
  }
})

test('socket.io: arguments', () => {
  assert.deepEqual([ioArgs(''), ioArgs('oi, tudo bem'), ioArgs('{"a":1}'), ioArgs('["a",[2]]'), ioArgs('12'), ioArgs('"x"')], [[], ['oi, tudo bem'], [{ a: 1 }], ['a', [2]], [12], ['x']])
  assert.throws(() => ioArgs('{"a":'), /JSON válido/)
})
test('socket.io: namespace, handshake, ack, server events, refusal, reconnection', async (t) => {
  const seen = {}
  const start = (port = 0) => new Promise((ok) => {
    const server = http.createServer()
    const io = new Server(server, { path: '/rt', pingInterval: 150, pingTimeout: 150 })
    io.of('/chat').use((s, next) => (s.handshake.auth.token === 'T' ? next() : next(Object.assign(new Error('sem acesso'), { data: { code: 7 } }))))
    io.of('/chat').on('connection', (s) => {
      Object.assign(seen, { query: s.handshake.query.q, header: s.handshake.headers['x-a'], auth: s.handshake.headers.authorization })
      s.on('msg', (a, b, cb) => { s.emit('eco', a, b); s.emit('bin', Buffer.from('hi')); cb?.({ ok: true }) })
      s.on('sai', () => s.disconnect())
    })
    server.listen(port, '127.0.0.1', () => ok({ io, port: server.address().port }))
  })
  const s = new IoSessions((e) => ev.push(e))
  const ev = []
  let srv = await start()
  t.after(() => { s.closeAll(); srv.io.close() })
  const { store, runner } = kit()
  store.saveEnv({ id: 'e1', name: 'l', vars: [{ name: 'tk', value: 'T' }] })
  const r = req({ kind: 'socketio', url: `ws://127.0.0.1:${srv.port}/chat`, params: [kv('q', 'a b')], headers: [kv('X-A', '1')], auth: { type: 'bearer', token: 'B' }, handshake: '{"token":"{{tk}}"}', socketPath: 'rt', rpcMethod: 'msg', body: '["oi", {"n": 1}]', ack: true })
  const p = prepare(store, r)
  const has = (type, n = 1) => until(() => ev.filter((e) => e.type === type).length >= n)
  s.connect('r', runner.ioTarget(p))
  await has('open')
  assert.deepEqual(seen, { query: 'a b', header: '1', auth: 'Bearer B' })
  s.send('r', runner.ioMessage(p))
  await has('ack')
  assert.deepEqual(ev.slice(1).map((e) => [e.type, e.event]), [['out', 'msg'], ['in', 'eco'], ['in', 'bin'], ['ack', 'msg']])
  assert.deepEqual(JSON.parse(ev[2].text), ['oi', { n: 1 }])
  assert.deepEqual([ev[3].text, JSON.parse(ev[4].text)], ['"[2 bytes] 6869"', { ok: true }])
  assert.throws(() => s.send('r', { event: ' ', args: '', ack: false }), /nome do evento/)
  // Longer than a ping and its timeout: the connection is kept alive.
  await new Promise((ok) => setTimeout(ok, 500))
  assert.equal(ev.length, 5)

  // The server goes away and comes back.
  await srv.io.close()
  await has('retry')
  srv = await start(srv.port)
  await until(() => ev.filter((e) => e.type === 'open').length === 2, 8000)
  s.send('r', { event: 'sai', args: '', ack: false })
  await has('close')
  assert.throws(() => s.send('r', runner.ioMessage(p)), /não está aberta/)

  assert.deepEqual((await ioExchange(runner.ioTarget(p), runner.ioMessage(p), 200)).map((x) => x.split(':')[0]), ['eco', 'bin', '(ack) msg'])
  // Refused by the server: says why, and does not insist.
  await assert.rejects(ioExchange({ ...runner.ioTarget(p), handshake: '' }, runner.ioMessage(p), 200), /sem acesso.*7/)
  ev.length = 0
  s.connect('r', { ...runner.ioTarget(p), handshake: '{}' })
  await has('close')
  assert.deepEqual(ev.map((e) => e.type), ['error', 'close'])
  assert.throws(() => s.connect('r', { ...runner.ioTarget(p), handshake: '[1]' }), /objeto JSON/)
  // A server that isn't there; the full address pasted.
  await assert.rejects(ioExchange({ ...runner.ioTarget(p), url: 'http://127.0.0.1:9/' }, runner.ioMessage(p), 200), /ECONNREFUSED/)
})
test('socket.io: the full address works too', async (t) => {
  const server = http.createServer()
  const io = new Server(server)
  io.on('connection', (s) => s.emit('oi', 1))
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => io.close())
  const to = { url: `http://127.0.0.1:${server.address().port}/socket.io/?EIO=4&transport=websocket`, headers: [], verifyTls: true, timeoutMs: 2000, path: '', handshake: '' }
  assert.deepEqual(await ioExchange(to, { event: '', args: '', ack: false }, 150), ['oi: 1'])
})
