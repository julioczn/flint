import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fromFile, fromFolder } from '../out/shared/import.mjs'
import { scriptCaptures } from '../out/shared/scripts.mjs'
import { Importer } from '../out/electron/lib/import.cjs'
import { emptyStore, tmp } from './helpers.mjs'

const file = (v, name = 'x.json') => fromFile({ path: name, text: typeof v === 'string' ? v : JSON.stringify(v) })
const byName = (d, n) => d.requests.find((r) => r.name === n)
const vars = (d, i = 0) => Object.fromEntries(d.environments[i].vars.map((v) => [v.name, v.secret ? `secret:${v.value}` : v.value]))
const on = (l) => l.filter((x) => x.on).map((x) => `${x.key}=${x.value}`)
const write = (dir, files) => { for (const [p, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), typeof text === 'string' ? text : JSON.stringify(text)) } }

test('scripts that only save values become captures', () => {
  const caps = (s) => scriptCaptures(s)?.map((c) => `${c.key}=${c.value}`) ?? null
  assert.deepEqual(caps('if (insomnia.response.code >= 200 && insomnia.response.code < 300) {\n  const body = insomnia.response.json();\n  insomnia.environment.set("a", body.accessToken);\n  insomnia.environment.set("b", body.refreshToken);\n}'), ['a=accessToken', 'b=refreshToken'])
  assert.deepEqual(caps('// login\nvar j = JSON.parse(responseBody);\npostman.setEnvironmentVariable("t", j.data.items[0]["x"])'), ['t=data.items[0]["x"]'])
  assert.deepEqual(caps("pm.collectionVariables.set('t', pm.response.json().data?.token)"), ['t=data.token'])
  assert.deepEqual(caps('bru.setEnvVar("t", res.body.token)'), ['t=token'])
  // Anything else means the script does more than that.
  for (const s of ['', 'const b = pm.response.json()', 'pm.environment.set("t", "x")', 'pm.environment.set("t", other.token)', 'if (pm.response.code === 401) { pm.environment.set("t", pm.response.json().a) }', 'const b = pm.response.json(); pm.environment.set("t", b.a); send(b)', 'const b = pm.response.json(); pm.environment.set("t", "Bearer " + b.a)', 'const b = pm.response.json(); if (b.ok) { pm.environment.set("t", b.a) }', 'pm.environment.set("t", pm.response.json().a) || x()']) assert.equal(caps(s), null, s)
})

test('postman: folders, inherited auth, variables with spaces, path values, notes', () => {
  const d = file({
    info: { name: 'Loja' }, auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{tk}}' }] }, variable: [{ key: 'base url', value: 'https://x.dev' }],
    item: [
      { name: 'Users', auth: { type: 'basic', basic: [{ key: 'username', value: 'u' }, { key: 'password', value: 'p' }] }, item: [{ name: 'Get', event: [{ listen: 'test', script: { exec: ['pm.test()'] } }], request: { method: 'POST', url: { raw: '{{base url}}/users/:id?x=1', query: [{ key: 'x', value: '1', disabled: true }], variable: [{ key: 'id', value: '7' }] }, header: [{ key: 'A', value: '{{$guid}}' }], body: { mode: 'raw', raw: '{"a":1}' } } }] },
      { name: 'Root', description: 'doc', event: [{ listen: 'test', script: { exec: ['pm.environment.set("my id", pm.response.json().id)'] } }], request: 'https://x.dev' }, { name: 'AWS', request: { url: 'https://x.dev', auth: { type: 'awsv4' } } },
    ],
  })
  const r = byName(d, 'Get')
  assert.deepEqual([r.folder, r.url, r.auth.type, r.auth.password, r.bodyType, r.headers[0].value, on(r.params).length], ['Users', '{{base_url}}/users/7', 'basic', 'p', 'json', '{{$uuid}}', 0])
  assert.equal(byName(d, 'Root').auth.type, 'inherit')
  assert.deepEqual([byName(d, 'Root').description, on(byName(d, 'Root').captures)], ['doc', ['my_id=id']])
  assert.equal(d.collections[0].auth.type, 'bearer')
  assert.deepEqual(vars(d), { base_url: 'https://x.dev' })
  assert.match(d.notes.map((n) => n.text).join(), /1 script não veio.*awsv4/)
  assert.deepEqual(vars(file({ name: 'Prod', values: [{ key: 'tk', value: 'x', type: 'secret', enabled: true }, { key: 'api_token', value: 'y' }, { key: 'off', value: 'z', enabled: false }] })), { tk: 'secret:x', api_token: 'secret:y' })
})

const INSOMNIA = [
  { _id: 'wrk_1', type: 'Workspace', parentId: 'proj', name: 'API', scope: 'collection' },
  { _id: 'env_1', type: 'Environment', parentId: 'wrk_1', name: 'Base', data: { url: 'http://base', api: { v: 2 } } },
  { _id: 'env_2', type: 'Environment', parentId: 'env_1', name: 'Dev', data: { url: 'http://dev', token: 'T' } },
  { _id: 'env_3', type: 'Environment', parentId: 'env_1', name: 'Prod', data: { url: 'http://prod' } },
  { _id: 'fld_1', type: 'RequestGroup', parentId: 'wrk_1', name: 'A', environment: { id: '1' }, headers: [{ name: 'X-F', value: '{{ _.id }}' }], authentication: { type: 'bearer', token: '{{ _.token }}' } },
  { _id: 'fld_2', type: 'RequestGroup', parentId: 'wrk_1', name: 'B', environment: { id: '2' } },
  { _id: 'req_1', type: 'Request', parentId: 'fld_1', name: 'One', method: 'POST', url: "{{ _.url }}/v{{ _['api'].v }}/{{ id }}", body: { mimeType: 'application/json', text: '{"i":"{% uuid \'v4\' %}"}' }, headers: [{ name: 'Content-Type', value: 'application/json' }], parameters: [{ name: 'q', value: '1', disabled: true }] },
  { _id: 'req_2', type: 'Request', parentId: 'fld_2', name: 'Two', description: 'Fala {{ x }}', afterResponseScript: 'insomnia.environment.set("t", insomnia.response.json().t)', method: 'GET', url: '{{ _.url }}/{{ _.id }}', body: {}, authentication: {} },
  { _id: 'req_3', type: 'Request', parentId: 'fld_2', name: 'Gql', method: 'POST', url: 'x/graphql', body: { mimeType: 'application/graphql', text: '{"query":"{ a }","variables":{"b":1}}' } },
  { _id: 'ws-req_1', type: 'WebSocketRequest', parentId: 'wrk_1', name: 'Ws', url: 'ws://x' }, { _id: 'ws-payload_1', type: 'WebSocketPayload', parentId: 'ws-req_1', value: 'oi' },
  { _id: 'socketio-req_1', type: 'SocketIORequest', parentId: 'wrk_1', name: 'Io', url: '{{ _.url }}/chat', settingPath: '/rt' },
  { _id: 'socket-io-payload_1', type: 'SocketIOPayload', parentId: 'socketio-req_1', eventName: 'msg', ack: true, args: [{ id: 'a', value: 'sala' }, { id: 'b', value: '{"t":"{{ _.token }}"}' }] },
]
function checkInsomnia(d) {
  assert.deepEqual([d.collections.length, d.requests.length, d.environments.map((e) => e.name)], [1, 5, ['API · Dev', 'API · Prod']])
  assert.deepEqual(vars(d), { url: 'http://dev', 'api.v': '2', id: '1', B_id: '2', token: 'secret:T' })
  const one = byName(d, 'One')
  assert.deepEqual([one.folder, one.url, one.body, one.auth.token, on(one.headers), on(one.params)], ['A', '{{url}}/v{{api.v}}/{{id}}', '{"i":"{{$uuid}}"}', '{{token}}', ['X-F={{id}}'], []])
  assert.deepEqual([byName(d, 'Two').description, on(byName(d, 'Two').captures)], ['Fala {{ x }}', ['t=t']])
  assert.equal(byName(d, 'Two').url, '{{url}}/{{B_id}}') // both folders have an "id"
  assert.deepEqual([byName(d, 'Gql').kind, byName(d, 'Gql').query, byName(d, 'Ws').kind, byName(d, 'Ws').body], ['graphql', '{ a }', 'ws', 'oi'])
  const io = byName(d, 'Io')
  assert.deepEqual([io.kind, io.url, io.socketPath, io.rpcMethod, io.ack, io.body], ['socketio', '{{url}}/chat', '/rt', 'msg', true, '["sala", {"t":"{{token}}"}]'])
}
test('insomnia: export v4', () => checkInsomnia(file({ _type: 'export', __export_format: 4, resources: INSOMNIA.map(({ type, ...r }) => ({ ...r, _type: type.replace(/(?<=[a-z])[A-Z]/g, (c) => '_' + c).toLowerCase() })) })))
test('insomnia: export v5', () => {
  const d = file(`type: collection.insomnia.rest/5.0
name: API
meta: { id: wrk_1 }
collection:
  - name: A
    meta: { id: fld_1 }
    children:
      - { name: One, url: "{{ _.url }}/x", method: PUT, meta: { id: req_1 }, body: { mimeType: application/json, text: "{}" }, scripts: { preRequest: "x()" } }
      - { name: Ws, url: "ws://x", meta: { id: ws-req_1 }, body: { value: oi } }
  - { name: Io, url: "http://x", meta: { id: socketio-req_1 }, settings: { path: /rt }, body: { eventName: e, args: [{ id: a, value: "[1]" }] } }
environments:
  name: Base
  data: { url: http://base }
  subEnvironments: [{ name: Dev, data: { url: http://dev } }]
`, 'x.yaml')
  assert.deepEqual([byName(d, 'One').method, byName(d, 'One').folder, byName(d, 'One').url, byName(d, 'Ws').body, vars(d).url], ['PUT', 'A', '{{url}}/x', 'oi', 'http://dev'])
  assert.deepEqual([byName(d, 'Io').rpcMethod, byName(d, 'Io').body, byName(d, 'Io').socketPath], ['e', '[[1]]', '/rt'])
  assert.equal(d.notes.length, 1)
})

const BRUNO = {
  'bruno.json': { version: '1', name: 'Bru', type: 'collection' },
  'collection.bru': 'headers {\n  X-All: 1\n}\n\nauth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: {{tk}}\n}\n',
  'environments/Dev.bru': 'vars {\n  host: http://dev\n  ~off: 1\n}\nvars:secret [\n  tk,\n  other\n]\n',
  '.env': 'KEY="abc"\nUNUSED=1\n',
  'users/folder.bru': 'meta {\n  name: Pessoas\n}\n',
  'users/create.bru': `meta {
  name: Create
  type: http
  seq: 1
}

post {
  url: {{host}}/users/:id?x=1
  body: json
  auth: inherit
}

params:query {
  x: 1
  ~"a:b": 2
}

params:path {
  id: 9
}

headers {
  @description('hi')
  X-Key: {{process.env.KEY}}
}

body:json {
  {
    "a": {
      "b": 1
    }
  }
}

docs {
  # Cria
}

vars:post-response {
  userId: res.body.data.id
}
`,
  'q.bru': 'meta {\n  name: Q\n  type: graphql\n}\n\npost {\n  url: http://x\n  body: graphql\n  auth: none\n}\n\nbody:graphql {\n  { a }\n}\n\nbody:graphql:vars {\n  {"b": 1}\n}\n',
  'g.bru': "meta {\n  name: G\n  type: grpc\n}\n\ngrpc {\n  url: localhost:50051\n  method: /pkg.Svc/Do\n  auth: none\n}\n\nmetadata {\n  m: 1\n}\n\nbody:grpc {\n  name: one\n  content: '''\n    {\n      \"a\": 1\n    }\n  '''\n}\n",
}
function checkBruno(d) {
  assert.deepEqual(d.requests.map((r) => r.name).sort(), ['Create', 'G', 'Q'])
  const c = byName(d, 'Create')
  assert.deepEqual([c.folder, c.method, c.url, on(c.params), on(c.headers), c.auth.type], ['Pessoas', 'POST', '{{host}}/users/9', ['x=1'], ['X-All=1', 'X-Key={{process.env.KEY}}'], 'inherit'])
  assert.deepEqual(JSON.parse(c.body), { a: { b: 1 } })
  assert.deepEqual(on(c.captures), ['userId=data.id'])
  assert.equal(c.description, '# Cria')
  assert.deepEqual([d.collections[0].name, d.collections[0].auth.token], ['Bru', '{{tk}}'])
  assert.deepEqual(vars(d), { 'process.env.KEY': 'secret:abc', host: 'http://dev', tk: 'secret:', other: 'secret:' })
  assert.deepEqual([byName(d, 'Q').query.trim(), byName(d, 'Q').auth.type], ['{ a }', 'none'])
  const g = byName(d, 'G')
  assert.deepEqual([g.kind, g.url, g.rpcMethod, JSON.parse(g.body), g.headers.at(-1).key], ['grpc', 'localhost:50051', 'pkg.Svc/Do', { a: 1 }, 'm'])
}
test('bruno: a folder of .bru files', () => checkBruno(fromFolder(Object.entries(BRUNO).map(([p, v]) => ({ path: 'col/' + p, text: typeof v === 'string' ? v : JSON.stringify(v) })), 'col')))
test('bruno: OpenCollection folder', () => {
  const d = fromFolder([
    { path: 'opencollection.yml', text: "opencollection: '1.0.0'\ninfo: { name: Oc }\nrequest: { auth: { type: basic, username: u, password: p } }" },
    { path: 'environments/Local.yml', text: 'name: Local\nvariables:\n  - { name: host, value: http://l }\n  - { name: s, secret: true }' },
    { path: 'pasta/folder.yml', text: 'info: { name: Pasta, type: folder }\nrequest: { auth: { type: bearer, token: abc } }' },
    { path: 'pasta/r.yml', text: 'info: { name: R, type: http }\nhttp:\n  method: POST\n  url: "{{host}}/a/:id"\n  params: [{ name: id, value: "3", type: path }]\n  auth: inherit\n  body: { type: form-urlencoded, data: [{ name: a, value: b }, { name: c, value: d, disabled: true }] }' },
    { path: 'w.yml', text: 'info: { name: W, type: websocket }\nwebsocket: { url: "ws://x", message: { type: json, data: "{}" } }' },
  ], 'x')
  const r = byName(d, 'R')
  assert.deepEqual([d.collections[0].name, d.collections[0].auth.user, r.folder, r.url, r.auth.token, r.bodyType, on(r.fields)], ['Oc', 'u', 'Pasta', '{{host}}/a/3', 'abc', 'form', ['a=b']])
  assert.deepEqual([byName(d, 'W').kind, byName(d, 'W').body, vars(d)], ['ws', '{}', { host: 'http://l', s: 'secret:' }])
})

test('thunder client: export and the folder it keeps', () => {
  const req = { _id: 'r', containerId: 'f', name: 'R', url: '/u/{id}?a=1', method: 'PUT', params: [{ name: 'a', value: '1' }, { name: 'id', value: '5', isPath: true }], headers: [], body: { type: 'formencoded', form: [{ name: 'k', value: 'v' }] }, auth: { type: 'bearer', bearer: 'tk' } }
  const folders = [{ _id: 'f', name: 'Pasta', containerId: '' }]
  const settings = { options: { baseUrl: 'http://b/' } }
  const check = (d) => { const r = byName(d, 'R'); assert.deepEqual([r.folder, r.url, on(r.params), on(r.fields), r.auth.token], ['Pasta', 'http://b/u/5', ['a=1'], ['k=v'], 'tk']) }
  check(file({ clientName: 'Thunder Client', collectionName: 'T', folders, requests: [req], settings }))
  const d = fromFolder([
    { path: 'thunder-tests/thunderCollection.json', text: JSON.stringify([{ _id: 'c', colName: 'T', folders, settings }]) },
    { path: 'thunder-tests/thunderclient.json', text: JSON.stringify([{ ...req, colId: 'c' }]) },
    { path: 'thunder-tests/thunderEnvironment.json', text: JSON.stringify([{ _id: 'e', name: 'dev', data: [{ name: 'x', value: '1' }] }]) },
  ], 'x')
  check(d)
  assert.deepEqual(vars(d), { x: '1' })
})
test('hoppscotch', () => {
  const d = file([{ v: 2, name: 'H', auth: { authType: 'api-key', authActive: true, key: 'k', value: '<<v>>', addTo: 'QUERY_PARAMS' }, folders: [{ name: 'F', folders: [], requests: [{ v: '10', name: 'R', method: 'POST', endpoint: '<<url>>/a', params: [{ key: 'p', value: '1', active: false }], headers: [], auth: { authType: 'inherit', authActive: true }, body: { contentType: 'application/x-www-form-urlencoded', body: 'a: b\n# c: d' } }] }], requests: [] }])
  const r = byName(d, 'R')
  assert.deepEqual([r.folder, r.url, r.params[0].on, on(r.fields), r.fields.length, d.collections[0].auth], ['F', '{{url}}/a', false, ['a=b'], 2, { type: 'apikey', key: 'k', value: '{{v}}', in: 'query' }])
  assert.deepEqual(vars(file([{ v: 1, id: 'x', name: 'E', variables: [{ key: 'a', value: 'b', secret: false }] }])), { a: 'b' })
})
test('openapi 3 and swagger 2', () => {
  const d = file({
    openapi: '3.0.0', info: { title: 'Pets' }, servers: [{ url: 'https://{env}.x.dev/v1/', variables: { env: { default: 'api' } } }], security: [{ b: [] }],
    components: { securitySchemes: { b: { type: 'http', scheme: 'bearer' } }, schemas: { Pet: { type: 'object', properties: { id: { type: 'integer', readOnly: true }, name: { type: 'string', example: 'Rex' }, friend: { $ref: '#/components/schemas/Pet' } } } } },
    paths: { '/pets/{petId}': { parameters: [{ name: 'petId', in: 'path', required: true }], put: { tags: ['pets'], summary: 'Update', description: 'Muda', parameters: [{ name: 'q', in: 'query', schema: { default: 3 } }], requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } } } }, '/open': { get: { security: [] } } },
  })
  const r = byName(d, 'Update')
  assert.equal(r.description, 'Muda')
  assert.deepEqual([r.folder, r.url, r.params[0].value, r.params[0].on, JSON.parse(r.body).name, d.collections[0].auth.token], ['pets', '{{baseUrl}}/pets/{{petId}}', '3', false, 'Rex', '{{token}}'])
  assert.deepEqual(vars(d), { baseUrl: 'https://api.x.dev/v1', token: 'secret:' })
  assert.equal(byName(d, 'GET /open').auth.type, 'none')
  const s = file('swagger: "2.0"\ninfo: { title: S }\nhost: h.dev\nbasePath: /a\npaths:\n  /x:\n    post:\n      operationId: mk\n      parameters: [{ name: f, in: formData, type: string }]\n', 'x.yml')
  assert.deepEqual([vars(s).baseUrl, byName(s, 'mk').bodyType], ['https://h.dev/a', 'form'])
})
test('har and .http', () => {
  const e = (url, x = {}) => ({ request: { method: 'GET', url, headers: [{ name: ':path', value: '/' }, { name: 'Accept', value: '*/*' }] }, ...x })
  const h = file({ log: { entries: [e('https://x.dev/api?a=1'), e('https://x.dev/api?a=1'), e('https://x.dev/i.png', { _resourceType: 'image' })] } }, 'site.har')
  assert.deepEqual([h.collections[0].name, h.requests.length, h.requests[0].url, on(h.requests[0].headers)], ['site', 1, 'https://x.dev/api', ['Accept=*/*']])
  const d = file('@host = http://x\n\n### Listar\nGET {{host}}/a\n  ?b=1\n  &c=2\nAccept: text/plain\n\n###\n# @name criar\nPOST {{host}}/a HTTP/1.1\nContent-Type: application/json\n\n{"a": 1}\n', 'api.http')
  assert.deepEqual([d.requests.map((r) => r.name), on(byName(d, 'Listar').params), byName(d, 'criar').body, vars(d)], [['Listar', 'criar'], ['b=1', 'c=2'], '{"a": 1}', { host: 'http://x' }])
})
test('oauth 2, as each app writes it', () => {
  const want = { type: 'oauth2', grant: 'client', tokenUrl: 'http://t', clientId: 'i', clientSecret: 's', clientIn: 'body', scope: 'a', audience: '' }
  const pm = (o) => file({ info: { name: 'x' }, item: [{ name: 'r', request: { url: 'http://x', auth: { type: 'oauth2', oauth2: Object.entries(o).map(([key, value]) => ({ key, value })) } } }] })
  assert.deepEqual(byName(pm({ grant_type: 'client_credentials', accessTokenUrl: 'http://t', clientId: 'i', clientSecret: 's', scope: 'a', client_authentication: 'body' }), 'r').auth, want)
  const web = byName(pm({ grant_type: 'authorization_code_with_pkce', accessTokenUrl: 'http://t', authUrl: 'http://a', redirect_uri: 'https://oauth.pstmn.io/v1/callback' }), 'r').auth
  assert.deepEqual([web.grant, web.authUrl, web.redirect], ['code', 'http://a', ''])
  assert.match(pm({ grant_type: 'implicit' }).notes[0].text, /OAuth 2/)
  const ins = file({ _type: 'export', __export_format: 4, resources: [{ _id: 'w', _type: 'workspace', name: 'w' }, { _id: 'r', _type: 'request', parentId: 'w', name: 'r', url: 'x', authentication: { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: 'http://t', clientId: 'i', clientSecret: 's', scope: 'a', credentialsInBody: true } }] })
  assert.deepEqual(byName(ins, 'r').auth, want)
  const bru = file('meta {\n  name: r\n}\n\nget {\n  url: x\n  auth: oauth2\n}\n\nauth:oauth2 {\n  grant_type: client_credentials\n  access_token_url: http://t\n  client_id: i\n  client_secret: s\n  scope: a\n  credentials_placement: body\n}\n', 'r.bru')
  assert.deepEqual(byName(bru, 'r').auth, want)
  const oa = file({ openapi: '3.0.0', info: { title: 'x' }, security: [{ o: ['read'] }], components: { securitySchemes: { o: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: 'http://t' } } } } }, paths: { '/a': { get: {} } } })
  assert.deepEqual([oa.collections[0].auth.tokenUrl, oa.collections[0].auth.clientSecret, oa.collections[0].auth.scope], ['http://t', '{{clientSecret}}', 'read'])
})
test('unknown files say no', () => { for (const x of [{ a: 1 }, [], '"x"', 'hello', '{', { name: 'pkg', version: '1.0.0' }]) assert.equal(file(x), null) })

test('apps on this computer: found, chosen, added; their files stay as they were', async () => {
  const home = tmp()
  const data = path.join(home, 'data')
  const lines = [{ ...INSOMNIA[6], name: 'old version' }, ...INSOMNIA, { _id: 'req_9', type: 'Request', parentId: 'wrk_1', name: 'gone', url: 'x' }, { _id: 'req_9', $$deleted: true }]
  for (const type of new Set(INSOMNIA.map((r) => r.type))) write(data, { [`Insomnia/insomnia.${type}.db`]: lines.filter((r) => (r.type || 'Request') === type).map((r) => JSON.stringify(r)).join('\n') })
  write(home, Object.fromEntries(Object.entries(BRUNO).map(([k, v]) => ['minhas/bru/' + k, v])))
  write(data, { 'bruno/preferences.json': { lastOpenedCollections: [path.join(home, 'gone')], workspaces: { lastOpenedWorkspaces: [path.join(home, 'minhas')] } } })
  write(home, { 'minhas/workspace.yml': 'collections:\n  - name: Bru\n    path: bru\n' })
  fs.mkdirSync(path.join(data, 'Postman'))
  const yk = path.join(process.platform === 'linux' ? path.join(home, '.local/share') : data, 'app.yaak.desktop')
  fs.mkdirSync(yk, { recursive: true })
  const db = new DatabaseSync(path.join(yk, 'db.sqlite'))
  db.exec(`create table workspaces (id, name, deleted_at); insert into workspaces values ('w', 'Yk', null);
    create table environments (id, workspace_id, name, parent_model, variables); insert into environments values ('b','w','Global','workspace','[{"enabled":true,"name":"h","value":"http://b"}]'), ('d','w','Dev','environment','[{"enabled":true,"name":"h","value":"http://d"}]');
    create table folders (id, workspace_id, folder_id, name, authentication_type, authentication); insert into folders values ('f','w',null,'Pasta','bearer','{"token":"\${[ tk ]}"}');
    create table http_requests (id, workspace_id, folder_id, name, method, url, body_type, body, headers, url_parameters); insert into http_requests values ('r','w','f','R','POST','\${[ h ]}/a/:id','application/json','{"text":"{}"}','[]','[{"enabled":true,"name":":id","value":"4"}]')`)
  db.close()
  const before = fs.readFileSync(path.join(yk, 'db.sqlite'))
  const xdg = process.env.XDG_DATA_HOME
  delete process.env.XDG_DATA_HOME

  const store = emptyStore()
  const im = new Importer(store)
  const found = im.apps(data, home)
  if (xdg) process.env.XDG_DATA_HOME = xdg
  assert.deepEqual(found.map((s) => [s.app, s.error, s.items.map((i) => [i.name, i.requests, i.environments])]), [
    ['Insomnia', undefined, [['API', 5, 2]]], ['Bruno', undefined, [['Bru', 3, 1]]], ['Yaak', undefined, [['Yk', 1, 1]]], ['Postman', undefined, []],
  ])
  assert.equal(store.doc.requests.length, 0) // looking imports nothing
  const r = await im.add([found[0].items[0].id, found[2].items[0].id])
  assert.deepEqual([r.requests, r.environments, store.doc.collections.map((c) => c.name)], [6, 3, ['API', 'API', 'Yk']])
  checkInsomnia({ ...store.doc, collections: [1], requests: store.doc.requests.slice(0, 5), environments: store.doc.environments.slice(1, 3) })
  assert.equal(store.env().name, 'API · Dev')
  const y = byName(store.doc, 'R')
  assert.deepEqual([y.folder, y.url, y.auth.token], ['Pasta', '{{h}}/a/4', '{{tk}}'])
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes('"T"')) // the token is a secret now
  assert.deepEqual(fs.readFileSync(path.join(yk, 'db.sqlite')), before)
  assert.equal(im.apps(data, home)[0].items[0].exists, true)
})
test('postman account: lists first, downloads what was chosen, explains a bad key', async (t) => {
  const seen = []
  const s = http.createServer((q, r) => {
    seen.push(q.url)
    if (q.headers['x-api-key'] !== 'PMAK-1') { r.statusCode = 401; return r.end('{}') }
    r.end(JSON.stringify({ '/collections': { collections: [{ uid: '1-a', name: 'A' }, { uid: '1-b', name: 'B' }] }, '/environments': { environments: [{ uid: '1-e', name: 'E' }] }, '/collections/1-a': { collection: { info: { name: 'A' }, item: [{ name: 'R', request: 'http://x' }] } }, '/environments/1-e': { environment: { name: 'E', values: [{ key: 'a', value: 'b' }] } } }[q.url]))
  })
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok))
  process.env.FLINT_POSTMAN_API = `http://127.0.0.1:${s.address().port}`
  t.after(() => { delete process.env.FLINT_POSTMAN_API; s.closeAllConnections(); s.close() })
  const store = emptyStore()
  const im = new Importer(store)
  await assert.rejects(im.postman('bad'), /recusou a chave/)
  const { items } = await im.postman(' PMAK-1 ')
  assert.deepEqual(items.map((i) => i.name), ['A', 'B', 'E'])
  const r = await im.add([items[0].id, items[2].id])
  assert.deepEqual([r.requests, r.environments], [1, 1])
  assert.ok(!seen.includes('/collections/1-b'))
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes('PMAK'))
})
