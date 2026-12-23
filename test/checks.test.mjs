import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { parseChecks, runChecks } from '../out/shared/checks.mjs'
import { toCode } from '../out/shared/codegen.mjs'
import { toPostman, toPostmanEnv } from '../out/shared/export.mjs'
import { fromFile } from '../out/shared/import.mjs'
import { cleanRequest, inOrder, kv, publicDoc } from '../out/shared/model.mjs'
import { query } from '../out/shared/query.mjs'
import { main } from '../out/electron/cli.cjs'
import { exportFolder } from '../out/electron/lib/export.cjs'
import { Importer } from '../out/electron/lib/import.cjs'
import { toFiles } from '../out/electron/lib/files.cjs'
import { Runner } from '../out/electron/net/run.cjs'
import { runSuite } from '../out/electron/net/suite.cjs'
import { emptyStore, req, serve, tmp } from './helpers.mjs'

const c = (of, op, value = '', key = '') => ({ on: true, of, key, op, value })

test('checks: every kind and comparison', () => {
  const r = { status: 201, ms: 40, headers: [['Content-Type', 'application/json; charset=utf-8']], body: '{"id":7,"n":null,"tags":["a","b"],"o":{"x":1},"s":"10"}' }
  const ok = (x) => runChecks([x], r)[0].ok
  for (const x of [c('status', 'eq', '201'), c('status', 'lt', '300'), c('time', 'lt', '100'), c('header', 'has', 'json', 'content-type'), c('header', 'exists', '', 'CONTENT-TYPE'), c('body', 'has', '"id"'), c('json', 'eq', '7', 'id'), c('json', 'eq', '7.0', 'id'), c('json', 'eq', 'null', 'n'), c('json', 'exists', '', 'n'), c('json', 'has', 'a', 'tags'), c('json', 'eq', '{ "x": 1 }', 'o'), c('json', 'gt', '9', 's'), c('json', 'ne', 'z', 'nope')]) assert.equal(ok(x), true, JSON.stringify(x))
  for (const x of [c('status', 'eq', '200'), c('time', 'gt', '100'), c('header', 'exists', '', 'x'), c('json', 'eq', '', 'nope'), c('json', 'exists', '', 'nope'), c('json', 'has', 'z', 'tags'), c('json', 'gt', '', 's'), c('json', 'lt', '5', 'nope')]) assert.equal(ok(x), false, JSON.stringify(x))
  assert.deepEqual(runChecks([c('json', 'eq', '{{v}}', 'id'), { ...c('status', 'eq', '1'), on: false }], r, (s) => s.replace('{{v}}', '8')), [{ label: 'id = {{v}}', ok: false, got: '7' }])
  assert.equal(runChecks([c('status', 'ne', '200')], { status: null, ms: 0, headers: [], body: '' })[0].ok, false)
})
test('checks: written as text, by agents', () => {
  assert.deepEqual(parseChecks('status = 200\n\njson data.id exists\nheader content-type contains json\ntime < 500\njson items[0].name = Ana Maria\nbody contains x = y'), [
    c('status', 'eq', '200'), c('json', 'exists', '', 'data.id'), c('header', 'has', 'json', 'content-type'), c('time', 'lt', '500'), c('json', 'eq', 'Ana Maria', 'items[0].name'), c('body', 'has', 'x = y')])
  for (const x of ['status', 'status exists', 'json = 1', 'foo = 1', 'time = 3', 'status = ']) assert.throws(() => parseChecks(x), /Invalid test/, x)
})
test('query: paths, wildcards, deep, slices, conditions', () => {
  const d = { store: { book: [{ t: 'A', p: 5, tag: 'x' }, { t: 'B', p: 12 }, { t: 'C', p: 20, tag: 'y' }], 'odd key': 1 }, t: 'root' }
  for (const [q, want] of [['store.book[0].t', 'A'], ['$.store.book[-1].t', 'C'], ['store["odd key"]', 1], ['store.book[*].t', ['A', 'B', 'C']], ['..t', ['root', 'A', 'B', 'C']], ['store.book[0:2].p', [5, 12]], ['store.book[?(@.p > 10)].t', ['B', 'C']], ["store.book[?(@.tag == 'x' && @.p < 9)].t", ['A']], ['store.book[?(@.tag)].t', ['A', 'C']], ['store.book[?(@.t =~ /b/i)].p', [12]], ['nope.x', undefined], ['', d]]) assert.deepEqual(query(d, q), want, q)
  for (const q of ['store[', 'a b', 'x[?(process.exit())]', 'x[?(@.a == foo)]']) assert.throws(() => query(d, q), /Não entendi/, q)
})

test('code: what it sends is what Flint sends', async (t) => {
  const s = await serve(t, (q, r, b) => r.end(`${q.method} ${q.url} ${q.headers['x-a']} ${/^multipart/.test(q.headers['content-type'] || '') ? b.replace(/--[-\w]+(?=\r|--)/g, 'B').replace(/\r\nContent-Type: application\/octet-stream/gi, '') : b}`))
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'f.txt'), 'file!')
  const tricky = 'aspas " e \\ barra $HOME `x` \n linha \u2028 ção \'s\''
  const all = [
    { method: 'GET', url: s.url + '/g?a=1', headers: [['X-A', 'é "1"'.normalize().replace('é', 'e')]] },
    { method: 'PUT', url: s.url + '/p', headers: [['X-A', '1'], ['Content-Type', 'text/plain']], body: tricky },
    { method: 'POST', url: s.url + '/m', headers: [['X-A', '1']], fields: [kv('t', 'v "q"'), { ...kv('f', path.join(dir, 'f.txt')), file: true }] },
  ]
  const has = (cmd, ...a) => { try { execFileSync(cmd, a, { stdio: 'ignore' }); return true } catch { return false } }
  const run = {
    curl: process.platform !== 'win32' && (async (code) => (await promisify(execFile)('sh', ['-c', code.replace(/^curl/, 'curl -s')])).stdout),
    js: async (code) => { fs.writeFileSync(path.join(dir, 'a.mjs'), code); return (await promisify(execFile)(process.execPath, [path.join(dir, 'a.mjs')])).stdout },
    python: has('python3', '-c', 'import requests') && (async (code) => { fs.writeFileSync(path.join(dir, 'a.py'), code); return (await promisify(execFile)('python3', ['-X', 'utf8', path.join(dir, 'a.py')])).stdout }),
    // Go compiles its standard library first: over the time limit on Windows runners.
    go: process.platform !== 'win32' && has('go', 'version') && (async (code) => { fs.writeFileSync(path.join(dir, 'a.go'), code); return (await promisify(execFile)('go', ['run', path.join(dir, 'a.go')])).stdout }),
  }
  const clean = (x) => x.replace(/^200 /, '').trim()
  await Promise.all(Object.entries(run).filter(([, f]) => f).map(async ([lang, f]) => {
    // One at a time within a language: they share a file.
    const got = []
    for (const x of all) got.push(clean(await f(toCode(x, lang))))
    assert.equal(got[0], 'GET /g?a=1 e "1"', lang)
    assert.equal(got[1], `PUT /p 1 ${tricky}`.trim(), lang)
    assert.match(got[2], /name="t"[^]*v "q"[^]*name="f"; filename="f\.txt"[^]*file!/, lang)
  }))
  t.diagnostic(`ran: ${Object.keys(run).filter((k) => run[k])}`)
})

function shop(url) {
  const store = emptyStore()
  store.saveEnv({ id: 'e1', name: 'local', vars: [{ name: 'base', value: url }, { name: 'api_key', value: 'KEY', secret: true }] })
  const add = (p) => store.saveRequest(req({ headers: [kv('X-Key', '{{api_key}}')], ...p }))
  add({ id: 'r3', name: '10 fim', url: '{{base}}/404', checks: [c('status', 'eq', '404')] })
  add({ id: 'r2', name: '2 meu', url: '{{base}}/me', auth: { type: 'bearer', token: '{{tk}}' }, checks: [c('json', 'eq', 'Bearer T1', 'auth')] })
  add({ id: 'r1', name: 'login', folder: 'a', method: 'POST', url: '{{base}}/login', bodyType: 'json', body: '{"u":1}', captures: [kv('tk', 'token')], checks: [c('status', 'eq', '200'), c('json', 'exists', '', 'token')] })
  add({ id: 'r4', name: 'ws', kind: 'ws', url: 'ws://x' })
  return store
}
const api = (q, r) => { if (q.url === '/404') r.statusCode = 404; r.end(q.url === '/login' ? '{"token":"T1"}' : JSON.stringify({ auth: q.headers.authorization, key: q.headers['x-key'] })) }

test('running a collection: in the order shown, values passed on, tests decide', async (t) => {
  const s = await serve(t, api)
  const store = shop(s.url)
  const list = inOrder(store.doc.requests, 'c1')
  assert.deepEqual(list.map((r) => r.name), ['login', '2 meu', '10 fim', 'ws'])
  assert.deepEqual(inOrder(store.doc.requests, 'c1', 'a').map((r) => r.name), ['login'])
  const steps = await runSuite(new Runner(store), list, { source: 'x' })
  assert.deepEqual(steps.map((x) => x.state), ['ok', 'ok', 'ok', 'skipped'])
  store.saveRequest({ ...store.request('r1'), checks: [c('status', 'eq', '201')] })
  assert.deepEqual((await runSuite(new Runner(store), inOrder(store.doc.requests, 'c1'), { source: 'x', bail: true })).map((x) => x.state), ['failed'])
  const ac = new AbortController()
  assert.equal((await runSuite(new Runner(store), list, { source: 'x', signal: ac.signal, onStep: () => ac.abort() })).length, 1)
})
test('command line: reads the synced files, secrets from outside, JUnit, exit codes', async (t) => {
  const s = await serve(t, api)
  const dir = tmp()
  const store = shop(s.url)
  store.saveRequest({ ...store.request('r3'), checks: [c('json', 'eq', '{{api_key}}', 'key'), c('status', 'eq', '200')], name: '10 <fim>' })
  for (const [p, text] of Object.entries(toFiles(publicDoc(store.doc)))) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), text) }
  assert.ok(!Object.values(toFiles(publicDoc(store.doc))).join().includes('KEY'))
  const run = async (...a) => { const out = []; return { code: await main(a, (l) => out.push(l)), out: out.join('\n') } }
  const no = await run('run', dir)
  assert.equal(no.code, 1)
  assert.match(no.out, /\{\{api_key\}\}/)
  process.env.FLINT_VAR_API_KEY = 'KEY'
  t.after(() => { delete process.env.FLINT_VAR_API_KEY })
  const r = await run('run', dir, '-e', 'LOCAL', '--junit', path.join(dir, 'r.xml'))
  assert.equal(r.code, 1)
  assert.match(r.out, /✓ login[^]*✓ 2 meu[^]*✗ 10 <fim>[^]*Status = 200 \(veio 404\)[^]*2 passaram, 1 falharam, 1 puladas · 4 de 5 testes/)
  assert.match(fs.readFileSync(path.join(dir, 'r.xml'), 'utf8'), /tests="3" failures="1" skipped="1"[^]*10 &#60;fim&#62;[^]*<failure message="Status = 200/)
  assert.equal((await run('run', dir, '-f', 'a', '--var', `base=${s.url}`)).code, 0)
  await assert.rejects(run('run', dir, '-e', 'nope'), /Há: local/)
  await assert.rejects(run('run', tmp()), /flint\.yml/)
  await assert.rejects(run('run', dir, '--what'), /--what/)
})
test('flint folder: exported without secrets, comes back as new items', async (t) => {
  const s = await serve(t, api)
  const store = shop(s.url)
  const other2 = store.saveCollection({ name: 'outra' })
  store.saveRequest(req({ id: 'z', name: 'z', collection: other2.id, url: 'http://z' }))
  store.saveRequest({ ...store.request('r2'), auth: { type: 'bearer', token: 'LITERAL-TOKEN' } })
  const dir = path.join(tmp(), 'saida')
  exportFolder(dir, store.doc, 'c1')
  const all = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')).join()
  assert.doesNotMatch(all, /LITERAL-TOKEN|KEY\b(?!')|outra/)
  assert.throws(() => exportFolder(dir, store.doc, 'c1'), /Já existe/)
  const other = emptyStore()
  const im = new Importer(other)
  for (const src of [im.folder(dir), im.files([path.join(dir, 'flint.yml')])]) assert.deepEqual(src.items.map((x) => [x.name, x.requests]), [['API', 4], ['local', 0]])
  const items = im.folder(dir).items
  await im.add(items.map((x) => x.id))
  const got = other.doc.requests
  assert.deepEqual(got.map((r) => r.name).sort(), ['10 fim', '2 meu', 'login', 'ws'])
  assert.ok(!got.some((r) => ['r1', 'r2', 'c1'].includes(r.id) || r.collection === 'c1'))
  assert.deepEqual(got.find((r) => r.name === 'login').checks, store.request('r1').checks)
})
test('postman file: comes back the same', () => {
  const store = emptyStore()
  const back = { captures: [kv('t', 'data.items[0].id')], description: 'doc', auth: { type: 'inherit' } }
  const list = [
    req({ id: 'a', name: 'A', folder: 'x/y', method: 'PUT', url: '{{b}}/u', params: [kv('q', '1'), kv('off', '2', false)], headers: [kv('H', '1')], bodyType: 'json', body: '{"a":{{n}}}', ...back }),
    req({ id: 'b', name: 'B', url: 'http://x', bodyType: 'multipart', method: 'POST', fields: [kv('k', 'v'), { ...kv('f', '/a.txt'), file: true }], auth: { type: 'apikey', key: 'K', value: '{{v}}', in: 'query' } }),
    req({ id: 'c', name: 'C', kind: 'graphql', method: 'POST', url: 'http://x', query: '{ a }', variables: '{"b":1}', auth: { type: 'none' } }),
    req({ id: 'd', name: 'D', kind: 'grpc', url: 'x' }),
    req({ id: 'e', name: 'E', url: 'http://x', auth: cleanRequest({ auth: { type: 'oauth2', grant: 'code', tokenUrl: 'http://t', authUrl: 'http://a', clientId: 'i', scope: 's', redirect: 'http://localhost:1/x' } }).auth }),
  ]
  store.doc.requests = list
  store.doc.collections[0].auth = { type: 'bearer', token: '{{tk}}' }
  const { json, skipped } = toPostman(store.doc, store.doc.collections[0])
  assert.equal(skipped, 1)
  const d = fromFile({ path: 'x.json', text: JSON.stringify(json) })
  assert.deepEqual(d.collections[0].auth, { type: 'bearer', token: '{{tk}}' })
  for (const r of list.filter((x) => x.kind !== 'grpc')) assert.deepEqual({ ...d.requests.find((x) => x.name === r.name), id: r.id, collection: 'c1' }, r)
  // Tests become scripts: valid ones.
  list[0].checks = [c('status', 'eq', '200'), c('json', 'gt', '1', 'a.0.b-c'), c('header', 'has', 'x', 'h'), c('body', 'exists'), c('time', 'lt', '9'), c('json', 'ne', '1', '[0]')]
  const code = toPostman(store.doc, store.doc.collections[0]).json.item[0].item[0].item[0].event[0].script.exec.join('\n')
  new Function('pm', code)
  assert.match(code, /json\(\)\.a\[0\]\["b-c"\]/)
  assert.deepEqual(fromFile({ path: 'x.json', text: JSON.stringify(toPostmanEnv({ id: 'e', name: 'E', vars: [{ name: 'a', value: '1' }] })) }).environments[0].vars, [{ name: 'a', value: '1' }])
})
