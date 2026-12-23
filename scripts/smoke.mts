#!/usr/bin/env node
// Smoke test for a packaged build: starts the app with a throwaway profile,
// waits for the window, then through the page's own bridge sends real requests
// to a local server and turns the MCP server on. Exits non-zero on any failure.
//   node scripts/smoke.mts <path to the app executable> [extra app args…]
// On a Mac where Flint is already installed, add --use-mock-keychain: macOS
// would stop a different build with a keychain prompt.
// With SMOKE_ATTACH=1 it doesn't start anything and checks an app already
// listening on port 9555 (a package installed in a Linux container).
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const attach = process.env.SMOKE_ATTACH === '1'
const [exe, ...extra] = process.argv.slice(2)
if (!exe && !attach) {
  console.error('usage: smoke.mts <executable> [args…]')
  process.exit(2)
}
const PORT = 9555
const LIMIT = attach ? 600 : 120 // seconds; a container first installs the package
const profile = attach ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'flint-smoke-'))
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let done = false
let output = ''
const child: ChildProcessByStdio<null, Readable, Readable> | null = attach
  ? null
  : spawn(exe, [`--remote-debugging-port=${PORT}`, ...extra], { env: { ...process.env, FLINT_PROFILE_DIR: profile! }, stdio: ['ignore', 'pipe', 'pipe'] })
child?.stdout.on('data', (d: Buffer) => (output += d))
child?.stderr.on('data', (d: Buffer) => (output += d))
child?.on('error', (e) => fail(e.message))
child?.on('exit', (code) => { if (!done) fail(`app exited early with code ${code}`) })

function fail(msg: string): never {
  done = true
  console.error(`SMOKE FAIL: ${msg}\n--- app output ---\n${output.slice(-4000)}`)
  child?.kill()
  process.exit(1)
}
setTimeout(() => fail(`timed out after ${LIMIT} s`), LIMIT * 1000).unref()

// What the app talks to: echoes the request.
const server = http.createServer(async (q, r) => {
  let body = ''
  for await (const c of q) body += c
  r.setHeader('content-type', 'application/json')
  if (q.url === '/token') return void r.end('{"access_token":"from-smoke"}')
  r.end(JSON.stringify({ method: q.method, auth: q.headers.authorization, body }))
})
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

async function page(): Promise<string> {
  for (;;) {
    try {
      const list = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
      const p = list.find((x) => x.type === 'page')
      if (p) return p.webSocketDebuggerUrl
    } catch {}
    await sleep(500)
  }
}
const ws = new WebSocket(await page())
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))

// A reply to Runtime.evaluate (Chrome DevTools Protocol).
interface CdpReply { id: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } } }
let id = 0
const waiting = new Map<number, (d: CdpReply) => void>()
ws.onmessage = (m) => {
  const d: CdpReply = JSON.parse(m.data)
  waiting.get(d.id)?.(d)
}
const ev = (expression: string) =>
  new Promise<{ error?: string; value?: any }>((resolve) => {
    const i = ++id
    waiting.set(i, ({ result: r }) => resolve(r?.exceptionDetails ? { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text } : { value: r?.result?.value }))
    ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
async function check(name: string, expression: string, ok: (v: any) => boolean): Promise<any> {
  const r = await ev(expression)
  if (r.error || !ok(r.value)) fail(`${name}: ${r.error || JSON.stringify(r.value)}`)
  console.log(`ok  ${name}`)
  return r.value
}

for (let i = 0; ; i++) {
  if ((await ev(`!!document.querySelector('.tree .row') && !!document.querySelector('main')`)).value) break
  if (i === 60) fail('the collections never rendered')
  await sleep(500)
}
console.log('ok  window rendered')

const call = (name: string, args?: unknown) => `flint.call(${JSON.stringify(name)}, ${JSON.stringify(args) ?? 'undefined'})`
await check('sample workspace', call('workspace'), (v) => v.doc.requests.length > 0)
await check('environment with a secret', `${call('env.save', { name: 'smoke', vars: [{ name: 'tk', value: 's3cret', secret: true }] })}.then((e) => flint.call('env.activate', e.id)).then(() => true)`, (v) => v === true)
const request = { name: 'smoke', kind: 'http', method: 'POST', url: `${base}/x`, auth: { type: 'bearer', token: '{{tk}}' }, bodyType: 'json', body: '{"a": 1}' }
await check('HTTP request', call('send', { runId: 'smoke1', request }), (v) => {
  const got = JSON.parse(v.body)
  return v.status === 200 && got.method === 'POST' && got.auth === 'Bearer s3cret' && got.body === '{"a": 1}'
})
await check('tests of the response, network settings', `${call('send', { runId: 'smoke2', request: { ...request, auth: { type: 'none' }, checks: [{ of: 'json', key: 'method', op: 'eq', value: 'POST' }] } })}.then(async (r) => [r.checks, await flint.call('network')])`, ([checks, net]) => checks?.[0]?.ok === true && net.proxy === 'system')
await check('OAuth 2 token', call('send', { runId: 'smoke3', request: { ...request, auth: { type: 'oauth2', grant: 'client', tokenUrl: `${base}/token`, clientId: 'id', clientSecret: '{{tk}}' } } }), (v) => JSON.parse(v.body).auth === 'Bearer from-smoke')
// gRPC loads its own files at run time: a closed port must give a network error.
await check('gRPC module', `${call('grpc.methods', { kind: 'grpc', url: 'grpc://127.0.0.1:1' })}.then(() => 'connected?', (e) => String(e.message))`, (v) => v !== 'connected?' && !/Cannot find|ENOENT|not defined|undefined/i.test(v))
await check('looks for other apps', call('import.apps'), (v) => Array.isArray(v) && v.every((s: { error?: string }) => !s.error))
const ai = await check('MCP server starts', call('ai.update', { mcp: { enabled: true, port: 7399 } }), (v) => v.mcp.running && /^http:\/\/127\.0\.0\.1:/.test(v.mcp.url))
const init = (token: string) =>
  fetch(ai.mcp.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } }),
  })
const refused = await init('wrong')
if (refused.status !== 401) fail(`MCP server answered ${refused.status} to a wrong token`)
const hello = await (await init(ai.settings.mcp.token)).text()
if (!hello.includes(`"version":"${version}"`)) fail(`MCP server: ${hello}`)
console.log(`ok  MCP server answers, as version ${version}`)

done = true
ws.close()
server.close()
child?.kill()
await sleep(1000)
if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
console.log('SMOKE OK')
process.exit(0)
