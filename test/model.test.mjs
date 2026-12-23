import test from 'node:test'
import assert from 'node:assert/strict'
import { Resolver, formatJson, jsonPath, publicDoc, secretsOf, restoreSecrets, isProtoPath, cleanRequest, effectiveAuth, newRequest, kv } from '../out/shared/model.mjs'
import { fromCurl, toCurl, fromPostman, isCurl, splitUrl } from '../out/shared/importers.mjs'

test('variables: nested, dynamic, missing and secret', () => {
  const r = new Resolver([{ name: 'host', value: 'x.dev' }, { name: 'url', value: 'https://{{host}}' }, { name: 'tk', value: 's3', secret: true }, { name: 'blank', value: '', secret: true }])
  assert.equal(r.text('{{url}}/{{ tk }}'), 'https://x.dev/s3')
  assert.match(r.text('{{$uuid}}'), /^[0-9a-f-]{36}$/)
  assert.equal(r.text('{{nope}} {{blank}}'), '{{nope}} {{blank}}')
  assert.deepEqual([...r.missing], ['nope', 'blank'])
  assert.deepEqual(r.usedSecrets(), ['tk'])
  assert.doesNotThrow(() => new Resolver([{ name: 'a', value: '{{a}}' }]).text('{{a}}'))
})

test('formatJson keeps big numbers and {{variables}}', () => {
  assert.equal(formatJson('{"id":12345678901234567890,"a":[],"b":{{x}},"c":"{,}"}'), '{\n  "id": 12345678901234567890,\n  "a": [],\n  "b": {{x}},\n  "c": "{,}"\n}')
})

test('jsonPath', () => {
  const v = { data: { items: [{ token: 'a' }] } }
  assert.equal(jsonPath(v, 'data.items[0].token'), 'a')
  assert.equal(jsonPath(v, '$.data.items[0]["token"]'), 'a')
  assert.equal(jsonPath(v, 'data.nope.x'), undefined)
  assert.equal(jsonPath(v, 'constructor'), undefined)
})

const secretDoc = () => ({
  collections: [{ id: 'c', name: 'C', auth: { type: 'basic', user: 'u', password: 'PW-COL' } }],
  requests: [newRequest({ id: 'r', collection: 'c', auth: { type: 'bearer', token: 'TK-REQ' }, headers: [kv('X-Api-Key', 'HD-KEY'), kv('Authorization', 'Bearer {{token}}'), kv('Accept', 'a/b')], params: [kv('api_key', 'PR-KEY')], fields: [kv('password', 'FD-PW')] })],
  environments: [{ id: 'e', name: 'E', vars: [{ name: 'token', value: 'ENV-SECRET', secret: true }, { name: 'baseUrl', value: 'http://x' }] }],
  protos: [],
})
test('secrets are blanked for the outside and restored here', () => {
  const d = secretDoc()
  const pub = publicDoc(d)
  assert.doesNotMatch(JSON.stringify(pub), /PW-COL|TK-REQ|HD-KEY|PR-KEY|FD-PW|ENV-SECRET/)
  assert.match(JSON.stringify(pub), /Bearer \{\{token\}\}/)
  assert.equal(Object.keys(secretsOf(d)).length, 6)
  assert.deepEqual(restoreSecrets(pub, secretsOf(d)), d)
})

test('auth of the collection applies unless the request has its own', () => {
  const c = { id: 'c', name: '', auth: { type: 'bearer', token: 'x' } }
  assert.equal(effectiveAuth(newRequest(), c).token, 'x')
  assert.equal(effectiveAuth(newRequest({ auth: { type: 'none' } }), c).type, 'none')
})

test('untrusted input is cleaned', () => {
  const r = cleanRequest({ id: '../x', kind: 'evil', timeout: -5, headers: 'no', folder: '/a//b/' })
  assert.match(r.id, /^[\w-]+$/)
  assert.deepEqual([r.kind, r.timeout, r.headers, r.folder], ['http', 30, [], 'a/b'])
  for (const p of ['../a.proto', '/a.proto', 'a/../b.proto', 'a.txt', '.x/a.proto']) assert.equal(isProtoPath(p), false, p)
  assert.equal(isProtoPath('google/api/http.proto'), true)
})

test('cURL: a command copied from a browser', () => {
  assert.ok(isCurl('$ curl https://x'))
  const r = fromCurl(`curl 'https://x.dev/users?page=2&q=a%20b' \\\n  -X POST -H 'Authorization: Bearer abc' -H 'content-type: application/json' \\\n  --data-raw $'{"n":"it\\'s"}' --compressed -k`)
  assert.equal(r.url, 'https://x.dev/users')
  assert.equal(r.method, 'POST')
  assert.deepEqual(r.params.map((p) => [p.key, p.value]), [['page', '2'], ['q', 'a b']])
  assert.deepEqual(r.auth, { type: 'bearer', token: 'abc' })
  assert.equal(r.bodyType, 'json')
  assert.equal(r.body, '{"n":"it\'s"}')
  assert.equal(r.verifyTls, false)
  assert.equal(r.headers.length, 0)
})
test('cURL: forms, files, basic auth, default POST', () => {
  const a = fromCurl('curl -u me:pw -d a=1 -d "b=x y" https://x.dev')
  assert.deepEqual(a.auth, { type: 'basic', user: 'me', password: 'pw' })
  assert.equal(a.method, 'POST')
  assert.equal(a.bodyType, 'form')
  assert.deepEqual(a.fields.map((f) => f.value), ['1', 'x y'])
  const b = fromCurl('curl -F doc=@/tmp/a.pdf -F n=1 https://x.dev')
  assert.equal(b.bodyType, 'multipart')
  assert.deepEqual(b.fields[0], { key: 'doc', value: '/tmp/a.pdf', on: true, file: true })
  assert.equal(fromCurl('curl https://x.dev').method, 'GET')
})
test('cURL out and back in', () => {
  const c = toCurl({ method: 'PUT', url: 'https://x.dev/a?b=1', headers: [['Content-Type', 'application/json'], ['X-Q', "it's"]], body: '{"a":"it\'s"}' })
  const r = fromCurl(c)
  assert.equal(r.method, 'PUT')
  assert.equal(r.body, '{"a":"it\'s"}')
  assert.equal(r.headers.find((h) => h.key === 'X-Q').value, "it's")
})
test('splitUrl tolerates bad escapes', () => assert.equal(splitUrl('http://x?a=%zz').params[0].value, '%zz'))

test('Postman collection and environment', () => {
  const d = fromPostman({
    info: { name: 'Loja', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{tk}}' }] },
    item: [{ name: 'Users', item: [{ name: 'Create', request: { method: 'POST', url: { raw: '{{base}}/users?x=1', query: [{ key: 'x', value: '1' }] }, header: [{ key: 'A', value: 'b', disabled: true }], body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } } } }] }, { name: 'Root', request: 'https://x.dev' }],
  })
  assert.equal(d.collections[0].name, 'Loja')
  assert.equal(d.collections[0].auth.type, 'bearer')
  const c = d.requests.find((r) => r.name === 'Create')
  assert.deepEqual([c.folder, c.method, c.url, c.bodyType, c.params.length, c.headers[0].on], ['Users', 'POST', '{{base}}/users', 'json', 1, false])
  assert.equal(d.requests.length, 2)
  const e = fromPostman({ name: 'Prod', _postman_variable_scope: 'environment', values: [{ key: 'tk', value: 'x', type: 'secret', enabled: true }] })
  assert.deepEqual(e.environments[0].vars, [{ name: 'tk', value: 'x', secret: true }])
})
