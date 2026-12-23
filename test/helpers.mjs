import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Store } from '../out/electron/lib/store.cjs'
import { newRequest } from '../out/shared/model.mjs'

export const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('enc:' + Buffer.from(s).toString('hex')), decryptString: (b) => Buffer.from(b.toString().slice(4), 'hex').toString() }
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flint-test-'))
export function emptyStore(dir = tmp()) {
  const s = new Store(dir, safe)
  s.doc = { collections: [{ id: 'c1', name: 'API', auth: { type: 'none' } }], requests: [], environments: [{ id: 'e1', name: 'local', vars: [] }], protos: [] }
  s.activeEnv = 'e1'
  s.write()
  return s
}
export const req = (p) => newRequest({ collection: 'c1', ...p })
/** Local server; the handler gets the body read. Returns its base URL. */
export async function serve(t, handler) {
  const seen = []
  const s = http.createServer(async (q, r) => {
    const chunks = []
    for await (const c of q) chunks.push(c)
    const body = Buffer.concat(chunks).toString()
    seen.push({ method: q.method, url: q.url, headers: q.headers, body })
    try { await handler(q, r, body) } catch (e) { r.statusCode = 500; r.end(String(e)) }
  })
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok))
  t.after(() => { s.closeAllConnections(); s.close() })
  return { url: `http://127.0.0.1:${s.address().port}`, seen, server: s }
}
export const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)) }
}
