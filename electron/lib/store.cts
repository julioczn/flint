// The workspace on this computer (userData/workspace.json). Secrets are kept
// apart from the rest, encrypted with the OS keychain.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { cleanDoc, cleanRequest, cleanAuth, cleanVars, emptyDoc, isProtoPath, newId, newRequest, kv, publicDoc, restoreSecrets, secretsOf } from '../../shared/model.mts'
import type { Collection, Doc, Environment, Proto, Req, Variable } from '../../shared/model.mts'
import type { Imported } from '../../shared/import.mts'
import type { WorkspaceState } from '../../shared/bridge.mts'
import { t } from '../../shared/i18n.mts'
import { decrypt, encrypt } from './secret.cts'
import type { Safe } from './secret.cts'

function sample(): Doc {
  const c: Collection = { id: newId(), name: t('Exemplos'), auth: { type: 'none' } }
  const env: Environment = { id: newId(), name: t('Exemplo'), vars: [{ name: 'baseUrl', value: 'https://httpbin.org' }] }
  const r = (p: Partial<Req>) => newRequest({ collection: c.id, ...p })
  return {
    collections: [c], environments: [env], protos: [],
    requests: [
      r({ name: t('Buscar'), url: '{{baseUrl}}/get', params: [kv('q', 'flint')] }),
      r({ name: t('Enviar JSON'), method: 'POST', url: '{{baseUrl}}/post', bodyType: 'json', body: '{\n  "id": "{{$uuid}}",\n  "nome": "Flint"\n}' }),
      r({ name: 'GraphQL', kind: 'graphql', url: 'https://countries.trevorblades.com/', query: 'query Pais($code: ID!) {\n  country(code: $code) {\n    name\n    capital\n    currency\n  }\n}', variables: '{\n  "code": "BR"\n}' }),
      r({ name: 'WebSocket', kind: 'ws', url: 'wss://echo.websocket.org', body: 'olá' }),
    ],
  }
}

export class Store extends EventEmitter {
  declare file: string
  declare safe: Safe
  declare doc: Doc
  declare activeEnv: string | null
  /** Origins the user has sent requests to: an agent may use secrets there. */
  declare trusted: Set<string>

  constructor(userData: string, safe: Safe) {
    super()
    this.file = path.join(userData, 'workspace.json')
    this.safe = safe
    this.doc = emptyDoc()
    this.activeEnv = null
    this.trusted = new Set()
    this.load()
  }

  load(): void {
    if (!fs.existsSync(this.file)) {
      this.doc = sample()
      this.activeEnv = this.doc.environments[0].id
      this.write()
      return
    }
    let raw: any
    let secrets: Record<string, string> = {}
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      secrets = JSON.parse(decrypt(this.safe, raw.secrets) || '{}')
    } catch (e) {
      // Unreadable file, or a keychain that changed: keep the original aside.
      fs.copyFileSync(this.file, `${this.file}.${Date.now()}.bak`)
      console.error('[store]', e.message)
    }
    this.doc = restoreSecrets(cleanDoc(raw?.doc), secrets)
    this.activeEnv = raw?.activeEnv ?? null
    this.trusted = new Set(raw?.trusted || [])
  }

  write(): void {
    const data = { version: 1, doc: publicDoc(this.doc), secrets: encrypt(this.safe, JSON.stringify(secretsOf(this.doc))), activeEnv: this.activeEnv, trusted: [...this.trusted] }
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  /** local: false when the change came from the repository. */
  changed(local = true): void {
    this.write()
    this.emit('changed', { state: this.state(), local })
  }

  state(): WorkspaceState {
    return { doc: this.doc, activeEnv: this.activeEnv }
  }
  replace(doc: Doc): void {
    this.doc = doc
    if (!doc.environments.some((e) => e.id === this.activeEnv)) this.activeEnv = null
    this.changed(false)
  }

  request(id: string): Req | undefined { return this.doc.requests.find((r) => r.id === id) }
  collection(id: string): Collection | undefined { return this.doc.collections.find((c) => c.id === id) }
  env(): Environment | undefined { return this.doc.environments.find((e) => e.id === this.activeEnv) }
  vars(envId: string | null = this.activeEnv): Variable[] { return this.doc.environments.find((e) => e.id === envId)?.vars || [] }

  private put<T extends { id: string }>(list: T[], v: T): T {
    const i = list.findIndex((x) => x.id === v.id)
    if (i < 0) list.push(v)
    else list[i] = v
    this.changed()
    return v
  }

  saveRequest(v: unknown): Req {
    const r = cleanRequest(v)
    if (!this.collection(r.collection)) {
      const c = this.doc.collections[0] || { id: newId(), name: t('Minhas requisições'), auth: { type: 'none' as const } }
      if (!this.doc.collections.length) this.doc.collections.push(c)
      r.collection = c.id
    }
    return this.put(this.doc.requests, r)
  }
  deleteRequests(ids: string[]): void {
    this.doc.requests = this.doc.requests.filter((r) => !ids.includes(r.id))
    this.changed()
  }
  saveCollection(v: any): Collection {
    return this.put(this.doc.collections, { id: this.collection(v?.id)?.id || newId(), name: String(v?.name || t('Nova collection')), auth: cleanAuth(v?.auth, 'none') })
  }
  deleteCollection(id: string): void {
    this.doc.collections = this.doc.collections.filter((c) => c.id !== id)
    this.doc.requests = this.doc.requests.filter((r) => r.collection !== id)
    this.changed()
  }
  saveEnv(v: any): Environment {
    return this.put(this.doc.environments, { id: this.doc.environments.find((e) => e.id === v?.id)?.id || newId(), name: String(v?.name || t('Novo ambiente')), vars: cleanVars(v?.vars) })
  }
  deleteEnv(id: string): void {
    this.doc.environments = this.doc.environments.filter((e) => e.id !== id)
    if (this.activeEnv === id) this.activeEnv = null
    this.changed()
  }
  setActiveEnv(id: string | null): void {
    this.activeEnv = this.doc.environments.some((e) => e.id === id) ? id : null
    this.write()
    this.emit('changed', { state: this.state(), local: false })
  }
  /** In the active environment, made on the spot when there is none. */
  setVar(name: string, value: string, envId: string | null = this.activeEnv, secret = false): void {
    let env = this.doc.environments.find((e) => e.id === envId)
    if (!env) {
      env = { id: newId(), name: t('Padrão'), vars: [] }
      this.doc.environments.push(env)
      this.activeEnv = env.id
    }
    const v = env.vars.find((x) => x.name === name)
    if (v) v.value = value
    else env.vars.push({ name, value, ...(secret && { secret: true }) })
    this.changed()
  }
  saveProto(p: Proto): Proto {
    if (!isProtoPath(p.id)) throw new Error(t('Nome de arquivo inválido: {name}', { name: p.id }))
    return this.put(this.doc.protos, { id: p.id, text: String(p.text) })
  }
  deleteProto(id: string): void {
    this.doc.protos = this.doc.protos.filter((p) => p.id !== id)
    this.changed()
  }
  importAll(d: Imported): void {
    this.doc.collections.push(...d.collections)
    this.doc.requests.push(...d.requests)
    this.doc.environments.push(...d.environments.map(({ of: _of, ...e }) => e))
    this.doc.protos.push(...d.protos.filter((p) => !this.doc.protos.some((x) => x.id === p.id)))
    if (!this.activeEnv && d.environments.length) this.activeEnv = d.environments[0].id
    this.changed()
  }
  trust(origin: string): void {
    if (this.trusted.has(origin)) return
    this.trusted.add(origin)
    this.write()
  }
}
