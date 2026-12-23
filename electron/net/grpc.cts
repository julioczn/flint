// gRPC calls without generated code: the service definition comes from .proto
// files in the workspace, or from the server itself (reflection).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as loader from '@grpc/proto-loader'
import type { GrpcMethod } from '../../shared/bridge.mts'
import { isProtoPath } from '../../shared/model.mts'
import type { Proto } from '../../shared/model.mts'
import type { Route } from './network.cts'
import { t } from '../../shared/i18n.mts'

const descriptor = require('protobufjs/ext/descriptor') as { FileDescriptorProto: { decode(b: Uint8Array): FileDescriptor } }
interface FieldDescriptor { name: string; type: string | number; typeName?: string; label?: string | number; oneofIndex?: number }
interface MessageDescriptor { name: string; field?: FieldDescriptor[]; nestedType?: MessageDescriptor[]; options?: { mapEntry?: boolean } }
interface FileDescriptor { name: string; package?: string; dependency?: string[]; messageType?: MessageDescriptor[]; service?: { name: string; method?: { name: string; inputType?: string }[] }[] }

const protobuf = require('protobufjs') as { Root: { fromDescriptor(set: { file: FileDescriptor[] }): { toJSON(): Parameters<typeof loader.fromJSON>[0] } } }

const OPTS: loader.Options = { keepCase: true, longs: String, enums: String, bytes: String, defaults: true, oneofs: true }

const reflectionProto = (pkg: string) => `syntax = "proto3";
package ${pkg};
service ServerReflection { rpc ServerReflectionInfo(stream ServerReflectionRequest) returns (stream ServerReflectionResponse); }
message ServerReflectionRequest { string host = 1; oneof message_request { string file_by_filename = 3; string file_containing_symbol = 4; string list_services = 7; } }
message ServerReflectionResponse { string valid_host = 1; oneof message_response { FileDescriptorResponse file_descriptor_response = 4; ListServiceResponse list_services_response = 6; ErrorResponse error_response = 7; } }
message FileDescriptorResponse { repeated bytes file_descriptor_proto = 1; }
message ListServiceResponse { repeated ServiceResponse service = 1; }
message ServiceResponse { string name = 1; }
message ErrorResponse { int32 error_code = 1; string error_message = 2; }
`

export interface Target { address: string; tls: boolean }

/** grpc://host:port, grpcs://host, or plain host:port (TLS on 443). */
export function target(url: string): Target {
  const m = /^(?:(grpcs?|https?):\/\/)?([^/\s]+)/i.exec(url.trim())
  if (!m) throw new Error(t('Informe o endereço do servidor, como grpc://localhost:50051'))
  const scheme = m[1]?.toLowerCase()
  const port = /:(\d+)$/.exec(m[2])?.[1]
  const tls = scheme ? scheme === 'grpcs' || scheme === 'https' : port === '443'
  return { address: port ? m[2] : `${m[2]}:${tls ? 443 : 80}`, tls }
}

function withFiles<T>(files: Proto[], fn: (dir: string) => T): T {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-proto-'))
  try {
    for (const f of files) {
      if (!isProtoPath(f.id)) continue
      const file = path.join(dir, f.id)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, f.text)
    }
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const fromFile = (id: string, protos: Proto[]): loader.PackageDefinition => withFiles(protos, (dir) => loader.loadSync(id, { ...OPTS, includeDirs: [dir] }))

/** The library takes the proxy from the environment, when the client is made. */
function connect(to: Target, verify: boolean, route?: Route): grpc.Client {
  const { cert, key, ca, pfx } = route?.tls || {}
  if (to.tls && pfx) throw new Error(t('Para gRPC, use o certificado em PEM (certificado e chave)'))
  const creds = to.tls ? grpc.credentials.createSsl(ca ? Buffer.concat(ca.map((c) => Buffer.from(c.toString() + '\n'))) : null, key || null, cert || null, verify ? undefined : { rejectUnauthorized: false }) : grpc.credentials.createInsecure()
  const names = ['grpc_proxy', 'https_proxy', 'http_proxy', 'no_grpc_proxy', 'no_proxy']
  const before = names.map((n) => process.env[n])
  for (const n of names) delete process.env[n]
  if (route?.proxy) process.env.grpc_proxy = route.proxy
  try {
    return new grpc.Client(to.address, creds)
  } finally {
    names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] })
  }
}

/** Asks the server for its own definitions. */
async function reflect(to: Target, verify: boolean, meta: grpc.Metadata, timeoutMs: number, route?: Route): Promise<loader.PackageDefinition> {
  let last: any
  for (const pkg of ['grpc.reflection.v1', 'grpc.reflection.v1alpha']) {
    const def = fromFile('reflection.proto', [{ id: 'reflection.proto', text: reflectionProto(pkg) }])
    const method = (def[`${pkg}.ServerReflection`] as grpc.ServiceDefinition).ServerReflectionInfo
    const client = connect(to, verify, route)
    const call = client.makeBidiStreamRequest(method.path, method.requestSerialize, method.responseDeserialize, meta, { deadline: Date.now() + timeoutMs })
    const waiting: { resolve(v: any): void; reject(e: Error): void }[] = []
    let failed: Error | null = null
    call.on('data', (d: any) => waiting.shift()?.resolve(d))
    call.on('error', (e) => { failed = e; for (const w of waiting.splice(0)) w.reject(e) })
    call.on('end', () => { failed ||= new Error(t('O servidor encerrou a reflection')); for (const w of waiting.splice(0)) w.reject(failed) })
    const ask = (q: object) => new Promise<any>((resolve, reject) => {
      if (failed) return reject(failed)
      waiting.push({ resolve, reject })
      call.write(q)
    })
    try {
      const services: string[] = ((await ask({ list_services: '*' })).list_services_response?.service || []).map((s: any) => s.name).filter((n: string) => !n.startsWith('grpc.reflection.'))
      const files = new Map<string, Buffer>()
      const wanted = new Set<string>()
      const take = (res: any) => {
        for (const raw of res.file_descriptor_response?.file_descriptor_proto || []) {
          const buf = Buffer.from(raw, 'base64') // `bytes: String` gives base64
          const f = descriptor.FileDescriptorProto.decode(buf)
          files.set(f.name, buf)
          for (const d of f.dependency || []) wanted.add(d)
        }
      }
      for (const s of services) take(await ask({ file_containing_symbol: s }))
      for (let more = true; more; ) {
        more = false
        for (const d of [...wanted]) {
          wanted.delete(d)
          if (files.has(d)) continue
          more = true
          const res = await ask({ file_by_filename: d })
          if (res.error_response) throw new Error(res.error_response.error_message)
          take(res)
        }
      }
      // Through our own protobufjs: the loader's older copy reads map fields as lists.
      const root = protobuf.Root.fromDescriptor({ file: [...files.values()].map((b) => descriptor.FileDescriptorProto.decode(b)) })
      return loader.fromJSON(root.toJSON(), OPTS)
    } catch (e) {
      last = e
      if (e.code !== grpc.status.UNIMPLEMENTED) break
    } finally {
      call.cancel()
      client.close()
    }
  }
  if (last?.code === grpc.status.UNIMPLEMENTED) throw new Error(t('O servidor não oferece reflection. Adicione o arquivo .proto.'))
  throw new Error(last?.details || last?.message)
}

export interface GrpcSource { url: string; proto: string; protos: Proto[]; verifyTls: boolean; metadata: [string, string][]; timeoutMs: number; route?: Route }

const cache = new Map<string, { at: number; def: loader.PackageDefinition }>()

async function definitions(s: GrpcSource, fresh = false): Promise<loader.PackageDefinition> {
  if (s.proto) {
    if (!s.protos.some((p) => p.id === s.proto)) throw new Error(t('O arquivo {file} não está no workspace', { file: s.proto }))
    return fromFile(s.proto, s.protos)
  }
  const to = target(s.url)
  const key = `${to.tls}|${to.address}`
  const hit = cache.get(key)
  if (hit && !fresh && Date.now() - hit.at < 5 * 60 * 1000) return hit.def
  const def = await reflect(to, s.verifyTls, metadata(s.metadata), Math.min(s.timeoutMs, 15000), s.route)
  cache.set(key, { at: Date.now(), def })
  return def
}

function metadata(l: [string, string][]): grpc.Metadata {
  const m = new grpc.Metadata()
  for (const [k, v] of l) m.add(k.toLowerCase(), k.toLowerCase().endsWith('-bin') ? Buffer.from(v, 'base64') : v)
  return m
}
const entries = (m?: grpc.Metadata): [string, string][] => (m ? Object.keys(m.getMap()).flatMap((k) => m.get(k).map((v): [string, string] => [k, Buffer.isBuffer(v) ? v.toString('base64') : v])) : [])

type Method = grpc.MethodDefinition<any, any> & { requestType?: unknown; responseType?: unknown }
const isService = (d: unknown): d is Record<string, Method> => !!d && typeof d === 'object' && !('format' in d)
function methods(def: loader.PackageDefinition): Map<string, Method> {
  const out = new Map<string, Method>()
  for (const [name, d] of Object.entries(def)) if (isService(d)) for (const m of Object.values(d)) out.set(`${name}/${m.path.split('/').pop()}`, m)
  return out
}

interface Index { messages: Map<string, MessageDescriptor>; inputs: Map<string, string> }
/** Every message by full name, and the input type of every method, from the raw descriptors. */
function index(def: loader.PackageDefinition): Index {
  const out: Index = { messages: new Map(), inputs: new Map() }
  const seen = new Set<string>()
  const join = (...x: (string | undefined)[]) => x.filter(Boolean).join('.')
  const walk = (m: MessageDescriptor, at: string) => {
    const name = join(at, m.name)
    out.messages.set(name, m)
    for (const n of m.nestedType || []) walk(n, name)
  }
  const buffers = Object.values(def).flatMap((d) => (isService(d) ? Object.values(d).flatMap((m) => [m.requestType, m.responseType]) : [d as any])).flatMap((x: any): Buffer[] => x?.fileDescriptorProtos || [])
  for (const buf of buffers) {
    const key = buf.toString('base64')
    if (seen.has(key)) continue
    seen.add(key)
    const f = descriptor.FileDescriptorProto.decode(buf)
    for (const m of f.messageType || []) walk(m, f.package || '')
    for (const s of f.service || []) for (const m of s.method || []) out.inputs.set(`${join(f.package, s.name)}/${m.name}`, m.inputType || '')
  }
  return out
}
/** Protobuf scoping: ".a.B" is absolute, "B" is looked up from the inside out. */
function resolve(ix: Index, ref: string, from: string): string | undefined {
  if (ref.startsWith('.')) return ref.slice(1)
  for (let scope = from.split('.'); ; scope = scope.slice(0, -1)) {
    const name = [...scope, ref].filter(Boolean).join('.')
    if (ix.messages.has(name)) return name
    if (!scope.length) return undefined
  }
}

/** An example message: every field with a zero value. */
function template(ix: Index, name: string | undefined, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const oneofs = new Set<number>()
  for (const f of (name && ix.messages.get(name)?.field) || []) {
    if (Object.hasOwn(f, 'oneofIndex')) {
      if (oneofs.has(f.oneofIndex!)) continue // one of a kind is enough
      oneofs.add(f.oneofIndex!)
    }
    const kind = String(f.type).replace(/^TYPE_/, '')
    let v: unknown = 0
    if (/^(STRING|BYTES|9|12)$/.test(kind)) v = ''
    else if (kind === 'BOOL' || kind === '8') v = false
    else if (kind === 'MESSAGE' || kind === '11') {
      const sub = resolve(ix, f.typeName || '', name!)
      if (sub && ix.messages.get(sub)?.options?.mapEntry) { out[f.name] = {}; continue }
      v = depth < 3 ? template(ix, sub, depth + 1) : {}
    }
    out[f.name] = f.label === 'LABEL_REPEATED' || f.label === 3 ? [v] : v
  }
  return out
}

export async function describeGrpc(s: GrpcSource): Promise<GrpcMethod[]> {
  const def = await definitions(s, true)
  const ix = index(def)
  return [...methods(def)].map(([p, m]) => {
    const input = ix.inputs.get(p)
    const msg = template(ix, input && resolve(ix, input, p.split('/')[0]))
    return {
      path: p,
      type: m.requestStream ? (m.responseStream ? 'bidi' : 'client') : m.responseStream ? 'server' : 'unary',
      template: JSON.stringify(m.requestStream ? [msg] : msg, null, 2),
    } as const
  })
}

export interface GrpcResult { status: number; statusText: string; details: string; headers: [string, string][]; trailers: [string, string][]; body: string; ms: number }

export async function sendGrpc(s: GrpcSource & { method: string; message: string; signal?: AbortSignal; onChunk?: (text: string) => void }): Promise<GrpcResult> {
  const def = await definitions(s)
  const m = methods(def).get(s.method.replace(/^\//, ''))
  if (!m) throw new Error(s.method ? t('Método {method} não encontrado', { method: s.method }) : t('Escolha o método'))
  let msg: any
  try {
    msg = s.message.trim() ? JSON.parse(s.message) : {}
  } catch (e) {
    throw new Error(t('A mensagem não é um JSON válido: {error}', { error: e.message }))
  }
  if (m.requestStream && !Array.isArray(msg)) msg = [msg]
  const to = target(s.url)
  const client = connect(to, s.verifyTls, s.route)
  const meta = metadata(s.metadata)
  const opts = { deadline: Date.now() + s.timeoutMs }
  const t0 = performance.now()
  return new Promise<GrpcResult>((resolve, reject) => {
    const got: unknown[] = []
    let headers: [string, string][] = []
    const finish = (st: { code: number; details: string; metadata?: grpc.Metadata }) => {
      client.close()
      const body = m.responseStream ? got : got[0]
      resolve({
        status: st.code, statusText: grpc.status[st.code] || String(st.code), details: st.code ? st.details : '', headers, trailers: entries(st.metadata),
        body: body === undefined ? '' : JSON.stringify(body, null, 2), ms: Math.round(performance.now() - t0),
      })
    }
    try {
      let value: any
      const cb = (_e: unknown, v?: any) => { if (v !== undefined) got.push(v) }
      const a = [m.path, m.requestSerialize, m.responseDeserialize] as const
      if (m.requestStream && m.responseStream) value = client.makeBidiStreamRequest(...a, meta, opts)
      else if (m.requestStream) value = client.makeClientStreamRequest(...a, meta, opts, cb)
      else if (m.responseStream) value = client.makeServerStreamRequest(...a, msg, meta, opts)
      else value = client.makeUnaryRequest(...a, msg, meta, opts, cb)
      value.on('metadata', (h: grpc.Metadata) => { headers = entries(h) })
      value.on('error', () => {}) // the status event says it all
      if (m.responseStream) value.on('data', (d: unknown) => {
        if (got.length < 5000) got.push(d)
        s.onChunk?.(JSON.stringify(d, null, 2) + '\n')
      })
      // The unary callback runs after "status": wait for it.
      value.on('status', (st: any) => setImmediate(() => finish(st)))
      if (m.requestStream) {
        for (const x of msg) value.write(x)
        value.end()
      }
      s.signal?.addEventListener('abort', () => value.cancel(), { once: true })
    } catch (e) {
      client.close()
      reject(new Error(t('A mensagem não combina com o .proto: {error}', { error: e.message })))
    }
  })
}
