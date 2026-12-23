import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { toFiles, fromFiles, merge3, sameDoc } from '../out/electron/lib/files.cjs'
import { clone, kv, newRequest } from '../out/shared/model.mjs'
import { Store } from '../out/electron/lib/store.cjs'
import { emptyStore, safe, tmp, req } from './helpers.mjs'

const doc = () => ({
  collections: [{ id: 'c1', name: 'Olá Mundo', auth: { type: 'apikey', key: 'k', value: '{{x}}', in: 'query' } }, { id: 'c2', name: 'Olá mundo', auth: { type: 'none' } }],
  requests: [
    newRequest({ id: 'r1', collection: 'c1', name: 'Criar usuário', folder: 'Admin/Usuários', method: 'POST', url: '{{b}}/u', bodyType: 'json', body: '{\n  "a": "yes: no"\n}', headers: [kv('A', '1', false)] }),
    newRequest({ id: 'r2', collection: 'c1', name: 'criar usuario', folder: 'Admin/Usuários', url: 'x' }),
    newRequest({ id: 'r3', collection: 'c2', name: '???', kind: 'graphql', url: 'y', query: '{ a }' }),
    newRequest({ id: 'r4', collection: 'c1', name: 'collection', url: 'z' }),
  ],
  environments: [{ id: 'e1', name: 'Prod', vars: [{ name: 'b', value: 'http://x' }, { name: 'x', value: '', secret: true }] }],
  protos: [{ id: 'a/b.proto', text: 'syntax = "proto3";' }],
})

test('files: round trip, with clashing and reserved names', () => {
  const f = toFiles(doc())
  assert.ok(f['collections/ola-mundo/admin/usuarios/criar-usuario.yml'])
  assert.equal(new Set(Object.keys(f).map((x) => x.toLowerCase())).size, Object.keys(f).length)
  assert.ok(sameDoc(fromFiles(f), doc()))
})
test('files: a broken one stops the sync instead of looking deleted', () => {
  assert.throws(() => fromFiles({ 'environments/a.yml': 'a: [' }), /YAML/)
  assert.throws(() => fromFiles({ 'environments/a.yml': '' }))
})
test('files: written by hand, and a copy with the same id', () => {
  const d = fromFiles({ 'collections/api/ping.yml': 'url: http://x\n', 'collections/api/a.yml': 'id: q\nurl: a\n', 'collections/api/b.yml': 'id: q\nurl: b\n' })
  assert.equal(d.requests.length, 3)
  assert.equal(new Set(d.requests.map((r) => r.id)).size, 3)
  assert.equal(d.requests.find((r) => r.url === 'http://x').name, 'ping')
})

test('merge: both sides, different fields and different items', () => {
  const base = doc(), l = doc(), r = doc()
  l.requests[0].url = 'L'
  r.requests[0].method = 'PUT'
  r.requests.push(newRequest({ id: 'n', collection: 'c1', name: 'new' }))
  l.requests = l.requests.filter((x) => x.id !== 'r2')
  l.environments[0].vars[0].value = 'L'
  r.environments[0].vars.push({ name: 'z', value: '1' })
  const { doc: d, conflicts } = merge3(base, l, r)
  assert.deepEqual(conflicts, [])
  const r1 = d.requests.find((x) => x.id === 'r1')
  assert.deepEqual([r1.url, r1.method], ['L', 'PUT'])
  assert.ok(d.requests.some((x) => x.id === 'n'))
  assert.ok(!d.requests.some((x) => x.id === 'r2'))
  assert.deepEqual(d.environments[0].vars.map((v) => [v.name, v.value]), [['b', 'L'], ['x', ''], ['z', '1']])
})
test('merge: a clash keeps both', () => {
  const l = doc(), r = doc()
  l.requests[0].url = 'L'
  r.requests[0].url = 'R'
  const { doc: d, conflicts } = merge3(doc(), l, r)
  assert.deepEqual(conflicts, ['Criar usuário'])
  assert.equal(d.requests.find((x) => x.id === 'r1').url, 'L')
  assert.equal(d.requests.find((x) => x.name === 'Criar usuário (GitHub)').url, 'R')
})
test('merge: an edit beats a deletion, and its collection comes back', () => {
  const l = doc(), r = doc()
  l.requests[2].url = 'edited'
  r.collections = r.collections.filter((c) => c.id !== 'c2')
  r.requests = r.requests.filter((x) => x.collection !== 'c2')
  const { doc: d } = merge3(doc(), l, r)
  assert.equal(d.requests.find((x) => x.id === 'r3').url, 'edited')
  assert.ok(d.collections.some((c) => c.id === 'c2'))
})

test('store: secrets are encrypted on disk and survive a restart', () => {
  const dir = tmp()
  const s = emptyStore(dir)
  s.saveRequest(req({ id: 'r', auth: { type: 'bearer', token: 'LITERAL-1' } }))
  s.saveEnv({ id: 'e1', name: 'local', vars: [{ name: 'k', value: 'LITERAL-2', secret: true }] })
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8'), /LITERAL/)
  const again = new Store(dir, safe)
  assert.equal(again.request('r').auth.token, 'LITERAL-1')
  assert.equal(again.vars()[0].value, 'LITERAL-2')
  assert.deepEqual(clone(again.doc), clone(s.doc))
})
test('store: an unreadable file is kept aside', () => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'workspace.json'), '{broken')
  new Store(dir, safe)
  assert.ok(fs.readdirSync(dir).some((f) => f.endsWith('.bak')))
})
