import test from 'node:test'
import assert from 'node:assert/strict'
import { GitHubSync } from '../out/electron/github-sync.cjs'
import { kv } from '../out/shared/model.mjs'
import { emptyStore, req, safe, tmp } from './helpers.mjs'
import { github } from './fake-github.mjs'

async function client() {
  const store = emptyStore()
  const sync = new GitHubSync(tmp(), store, safe)
  await sync.useToken('good')
  sync.setAuto(false)
  return { store, sync }
}

test('sync: first upload, no secrets, only private repositories offered', async (t) => {
  const g = await github(t)
  const a = await client()
  assert.deepEqual(await a.sync.repos(), [{ fullName: 'me/api' }])
  a.store.saveEnv({ id: 'e1', name: 'local', vars: [{ name: 'tk', value: 'SECRET-1', secret: true }] })
  a.store.saveRequest(req({ id: 'r1', name: 'Um', url: 'http://x', headers: [kv('Authorization', 'Bearer SECRET-2')] }))
  const r = await a.sync.link('me/api', 'flint')
  assert.equal(r.pushed, true)
  assert.ok(g.files()['flint/collections/api/um.yml'])
  assert.equal(g.files()['README.md'], 'x')
  assert.doesNotMatch(g.seen.map((s) => s.body).join(), /SECRET/)
  assert.equal(a.store.request('r1').headers[0].value, 'Bearer SECRET-2')
  assert.deepEqual(await a.sync.sync(), { pulled: false, pushed: false, files: 0, conflicts: [] })
})
test('sync: two computers, edits, deletions, a clash; secrets stay put', async (t) => {
  await github(t)
  const a = await client(), b = await client()
  a.store.saveEnv({ id: 'e1', name: 'local', vars: [{ name: 'tk', value: 'A', secret: true }] })
  a.store.saveRequest(req({ id: 'r1', name: 'Um', url: '1' }))
  a.store.saveRequest(req({ id: 'r2', name: 'Dois', url: '2' }))
  await a.sync.link('me/api', 'flint')
  await b.sync.link('me/api', 'flint')
  assert.equal(b.store.doc.requests.length, 2)
  b.store.setVar('tk', 'B')
  b.store.deleteRequests(['r2'])
  b.store.saveRequest({ ...b.store.request('r1'), url: 'b' })
  await b.sync.sync()
  a.store.saveRequest({ ...a.store.request('r1'), name: 'Renomeada' })
  assert.deepEqual((await a.sync.sync()).conflicts, [])
  assert.deepEqual([a.store.request('r1').url, a.store.request('r1').name, a.store.request('r2')], ['b', 'Renomeada', undefined])
  assert.deepEqual([a.store.vars()[0].value, b.store.vars()[0].value], ['A', 'B'])
  await b.sync.sync()
  a.store.saveRequest({ ...a.store.request('r1'), url: 'AA' })
  b.store.saveRequest({ ...b.store.request('r1'), url: 'BB' })
  await a.sync.sync()
  assert.equal((await b.sync.sync()).conflicts.length, 1)
  assert.deepEqual(b.store.doc.requests.map((r) => r.url).sort(), ['AA', 'BB'])
})
test('sync: someone pushes in between, and an edit on github.com', async (t) => {
  const g = await github(t)
  const a = await client()
  await a.sync.link('me/api', 'flint')
  a.store.saveRequest(req({ id: 'r1', name: 'Um', url: '1' }))
  g.beforePatch = () => g.push({ 'flint/collections/api/web.yml': 'name: Web\nurl: http://web\n' })
  const r = await a.sync.sync()
  assert.equal(r.pulled, true)
  assert.ok(g.files()['flint/collections/api/um.yml'])
  assert.ok(a.store.doc.requests.some((x) => x.name === 'Web'))
})
test('sync: the folder removed from the repository does not wipe this computer', async (t) => {
  const g = await github(t)
  const a = await client()
  a.store.saveRequest(req({ id: 'r1', name: 'Um', url: '1' }))
  await a.sync.link('me/api', 'flint')
  g.push(Object.fromEntries(Object.keys(g.files()).filter((k) => k.startsWith('flint/')).map((k) => [k, null])))
  await a.sync.sync()
  assert.equal(a.store.doc.requests.length, 1)
  assert.ok(g.files()['flint/collections/api/um.yml'])
})
test('sync: empty repository, public repository, bad token', async (t) => {
  const g = await github(t, { empty: true })
  const a = await client()
  a.store.saveRequest(req({ id: 'r1', name: 'Um', url: '1' }))
  await a.sync.link('me/api', 'flint')
  assert.ok(g.files()['flint/collections/api/um.yml'])
  g.priv = false
  const n = g.seen.length
  await assert.rejects(a.sync.sync(), /público/)
  assert.ok(g.seen.slice(n).every((s) => s.method === 'GET'))
  await assert.rejects(a.sync.useToken('bad'))
  assert.equal(a.sync.state().login, 'me')
})
