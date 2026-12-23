import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { Server } from 'socket.io'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { AiHub } from '../out/electron/ai/hub.cjs'
import { McpHost } from '../out/electron/ai/mcp.cjs'
import { Assistant } from '../out/electron/ai/assistant.cjs'
import { History } from '../out/electron/lib/history.cjs'
import { Runner } from '../out/electron/net/run.cjs'
import { kv } from '../out/shared/model.mjs'
import { emptyStore, req, safe, serve, tmp, until } from './helpers.mjs'

function kit() {
  const store = emptyStore()
  const history = new History(tmp())
  const hub = new AiHub({ userData: tmp(), safe, store, runner: new Runner(store), history })
  const asked = []
  let answer = { ok: false }
  hub.on('approval', (r) => { asked.push(r); if (answer) setImmediate(() => hub.decide(r.id, answer)) })
  return { store, history, hub, asked, answer: (a) => { answer = a } }
}
const echo = (q, r, b) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ m: q.method, auth: q.headers.authorization, b })) }

test('agents: reads go, writes need a yes, and "remember" is per method and server', async (t) => {
  const s = await serve(t, echo)
  const { hub, asked, answer } = kit()
  assert.match((await hub.callTool('send_request', { url: s.url })).text, /^200/)
  assert.equal(asked.length, 0)
  const no = await hub.callTool('send_request', { method: 'POST', url: s.url, body: '{"a":1}' })
  assert.match(no.text, /REJECTED/)
  assert.equal(s.seen.length, 1)
  assert.match(asked[0].detail, /"a":1/)
  answer({ ok: true, remember: true })
  await hub.callTool('send_request', { method: 'POST', url: s.url })
  await hub.callTool('send_request', { method: 'POST', url: s.url })
  assert.equal(asked.length, 2)
  await hub.callTool('send_request', { method: 'DELETE', url: s.url })
  await hub.callTool('send_request', { method: 'POST', url: s.url }, { source: 'Outro' })
  assert.equal(asked.length, 4)
})
test('agents: graphql mutations and unreadable documents ask', async (t) => {
  const s = await serve(t, echo)
  const { hub, asked } = kit()
  for (const query of ['{ a }', 'query A { a }']) await hub.callTool('send_request', { kind: 'graphql', url: s.url, query })
  assert.equal(asked.length, 0)
  for (const query of ['mutation { a }', 'query A { a } mutation B { b }', '{{doc}}']) await hub.callTool('send_request', { kind: 'graphql', url: s.url, query })
  assert.equal(asked.length, 3)
})
test('agents: never see secrets, and cannot send them to a new server', async (t) => {
  const s = await serve(t, echo)
  const { store, hub, asked, answer } = kit()
  store.saveEnv({ id: 'e1', name: 'l', vars: [{ name: 'tk', value: 'SUPER-SECRET', secret: true }] })
  store.saveRequest(req({ id: 'r1', name: 'me', url: s.url, auth: { type: 'bearer', token: '{{tk}}' } }))
  store.saveRequest(req({ id: 'r2', name: 'lit', url: s.url, headers: [kv('X-Api-Key', 'LITERAL-KEY')] }))
  store.saveRequest(req({ id: 'r3', name: 'bas', url: s.url, auth: { type: 'basic', user: 'u', password: 'BASIC-PASS' } }))
  assert.match((await hub.callTool('send_request', { request_id: 'me' })).text, /REJECTED/)
  assert.match(asked[0].reasons.join(), /segredo/)
  assert.equal(s.seen.length, 0)
  answer({ ok: true })
  const all = []
  for (const r of ['me', 'lit', 'bas']) all.push((await hub.callTool('send_request', { request_id: r })).text)
  assert.equal(asked.length, 2, 'the server is known after the first yes')
  assert.equal(s.seen[0].headers.authorization, 'Bearer SUPER-SECRET')
  for (const n of ['list_workspace', 'get_last_response']) all.push((await hub.callTool(n, n[0] === 'g' ? { request_id: 'me' } : {})).text)
  for (const r of ['r1', 'r2', 'r3']) all.push((await hub.callTool('get_request', { request_id: r })).text)
  hub.openId = 'r1'
  all.push(JSON.stringify(await hub.context()), JSON.stringify(hub.activity), JSON.stringify(asked))
  assert.doesNotMatch(all.join('\n'), /SUPER-SECRET|LITERAL-KEY|BASIC-PASS|dTpCQVNJQy1QQVNT/)
  // The same secret, somewhere else.
  const evil = await serve(t, echo)
  answer({ ok: false })
  assert.match((await hub.callTool('send_request', { request_id: 'lit', url: evil.url })).text, /REJECTED/)
  assert.match((await hub.callTool('send_request', { url: evil.url + '/?q={{tk}}' })).text, /REJECTED/)
  assert.equal(evil.seen.length, 0)
})
test('agents: socket.io asks first, brings the events, hides the handshake', async (t) => {
  const server = http.createServer()
  const io = new Server(server)
  io.on('connection', (c) => c.on('msg', (a, cb) => { c.emit('eco', a, c.handshake.auth.token); cb('ok') }))
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => io.close())
  const { store, hub, asked, answer } = kit()
  store.saveRequest(req({ id: 'io', name: 'io', kind: 'socketio', url: `http://127.0.0.1:${server.address().port}`, handshake: '{"token": "HAND-SECRET", "room": 1}', rpcMethod: 'msg', body: '{"a":1}', ack: true }))
  assert.match((await hub.callTool('send_request', { request_id: 'io' })).text, /REJECTED/)
  assert.match(asked[0].reasons.join(), /Socket\.IO.*segredo/)
  assert.match(asked[0].target, /Socket\.IO msg/)
  answer({ ok: true })
  const out = (await hub.callTool('send_request', { request_id: 'io' })).text
  assert.match(out, /2 event\(s\)[^]*eco[^]*\(ack\) msg: ok/)
  assert.match((await hub.callTool('send_request', { request_id: 'io', ack: 'yes' })).text, /true or false/)
  assert.doesNotMatch(out + JSON.stringify(asked) + (await hub.callTool('get_request', { request_id: 'io' })).text, /HAND-SECRET/)
})
test('agents: write tests and run a collection; a no stops the rest', async (t) => {
  const s = await serve(t, echo)
  const { store, hub, asked, answer } = kit()
  answer({ ok: true })
  await hub.callTool('save_request', { name: '1 ler', collection: 'API', url: s.url, tests: 'status = 200\njson m = GET' })
  await hub.callTool('save_request', { name: '2 criar', collection: 'API', url: s.url, method: 'POST', tests: 'json m = PUT' })
  await hub.callTool('save_request', { name: '3 ler', collection: 'API', url: s.url })
  assert.equal(store.doc.requests.find((r) => r.name === '1 ler').checks.length, 2)
  assert.match((await hub.callTool('save_request', { name: 'x', url: s.url, tests: 'nope' })).text, /Invalid test/)
  asked.length = 0
  const out = (await hub.callTool('run_collection', { collection: 'api' })).text
  assert.match(out, /^2 passed, 1 failed, 0 skipped, 0 not run[^]*PASS 1 ler[^]*FAIL 2 criar[^]*NOT OK m = PUT \(got POST\)[^]*PASS 3 ler/)
  assert.equal(asked.length, 1)
  answer({ ok: false })
  const before = s.seen.length
  const no = await hub.callTool('run_collection', { collection: 'API' })
  assert.match(no.text, /REJECTED[^]*FAIL 3 ler/)
  assert.deepEqual([s.seen.length - before, no.status], [1, 'rejected'])
  assert.match((await hub.callTool('run_collection', { collection: 'zzz' })).text, /There are: API/)
})
test('agents: OAuth: asks for the login server too, never sees tokens or cookies', async (t) => {
  const s = await serve(t, (q, r) => {
    if (q.url === '/token') return r.end('{"access_token":"ACCESS-TOKEN-1"}')
    r.setHeader('Set-Cookie', 'sid=SESSION-COOKIE'); r.end(JSON.stringify(q.headers))
  })
  const login = await serve(t, (_q, r) => r.end('{"access_token":"ACCESS-TOKEN-1"}'))
  const { store, hub, asked, answer } = kit()
  store.saveEnv({ id: 'e1', name: 'l', vars: [{ name: 'idp', value: login.url }] })
  store.trust(s.url)
  store.saveRequest(req({ id: 'o', name: 'o', url: s.url, auth: { type: 'oauth2', grant: 'client', tokenUrl: '{{idp}}/token', clientId: 'i', clientSecret: 'CLIENT-SECRET' } }))
  assert.match((await hub.callTool('send_request', { request_id: 'o' })).text, /REJECTED/)
  assert.ok(asked[0].reasons.join().includes(login.url))
  assert.equal(login.seen.length + s.seen.length, 0)
  answer({ ok: true })
  await hub.callTool('send_request', { request_id: 'o' })
  const out = (await hub.callTool('send_request', { request_id: 'o' })).text
  assert.equal(asked.length, 2)
  assert.match(out, /authorization/)
  assert.doesNotMatch(out + (await hub.callTool('get_request', { request_id: 'o' })).text, /ACCESS-TOKEN|SESSION-COOKIE|CLIENT-SECRET/)
  // The same secret, to another login server.
  answer({ ok: false })
  const evil = await serve(t, (_q, r) => r.end('{}'))
  assert.match((await hub.callTool('send_request', { request_id: 'o', set_variables: { idp: evil.url } })).text, /REJECTED/)
  assert.equal(evil.seen.length, 0)
})
test('agents: saving', async () => {
  const { store, hub, asked, answer } = kit()
  assert.match((await hub.callTool('save_request', { name: 'N', url: 'http://x', collection: 'Nova', method: 'POST', body: '{}' })).text, /Saved/)
  assert.ok(store.doc.collections.some((c) => c.name === 'Nova'))
  assert.equal(asked.length, 0)
  await hub.callTool('save_request', { request_id: 'N', url: 'http://y' })
  assert.equal(store.doc.requests[0].url, 'http://x')
  await hub.callTool('set_variable', { name: 'a', value: '1' })
  assert.equal(store.vars().length, 0)
  answer({ ok: true })
  await hub.callTool('save_request', { request_id: 'N', url: 'http://y' })
  await hub.callTool('set_variable', { name: 'a', value: '1' })
  assert.deepEqual([store.doc.requests[0].url, store.vars()[0].value], ['http://y', '1'])
  assert.match((await hub.callTool('send_request', { nope: 1 })).text, /unknown field/)
})

test('mcp: token, tools, and calls from a real client', async (t) => {
  const s = await serve(t, echo)
  const { hub } = kit()
  const mcp = new McpHost(hub, '0')
  const port = 20000 + Math.floor(Math.random() * 20000)
  const st = await mcp.start({ port, token: 'tok' })
  t.after(() => mcp.stop())
  assert.equal(st.running, true, st.error)
  const url = `http://127.0.0.1:${port}/mcp`
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401)
  const bad = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer tok', origin: 'https://evil.dev' }, body: '{}' })
  assert.ok(bad.status >= 400)
  const c = new Client({ name: 'meu-agente', version: '1' })
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: 'Bearer tok' } } }))
  assert.equal((await c.listTools()).tools.length, hub.tools.length)
  const r = await c.callTool({ name: 'send_request', arguments: { url: s.url } })
  assert.match(r.content[0].text, /^200/)
  assert.match(hub.activity[0].source, /meu-agente/)
  await c.close()
})

test('assistant: a turn with a tool, on an OpenAI-compatible server', async (t) => {
  const api = await serve(t, echo)
  const { hub } = kit()
  let n = 0
  const llm = await serve(t, (q, r) => {
    r.setHeader('content-type', 'text/event-stream')
    const send = (d) => r.write(`data: ${JSON.stringify(d)}\n\n`)
    if (n++ === 0) {
      send({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'send_request', arguments: JSON.stringify({ url: api.url }) } }] } }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    } else {
      send({ choices: [{ index: 0, delta: { role: 'assistant', content: 'pronto' } }] })
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    }
    r.end('data: [DONE]\n\n')
  })
  hub.update({ assistant: { provider: 'openai', baseUrl: llm.url + '/v1', model: 'm', apiKey: 'k' } })
  const ev = []
  await new Assistant(hub).send('conv', { text: 'oi', context: { request: 'REQ' } }, (e) => ev.push(e))
  assert.equal(api.seen.length, 1, JSON.stringify(ev))
  assert.match(JSON.stringify(ev), /pronto/)
  assert.match(llm.seen[1].body, /200 OK/)
  assert.equal(llm.seen[0].headers.authorization, 'Bearer k')
})
