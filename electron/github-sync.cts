// The workspace ↔ a private GitHub repository of the user.
//
// Sign-in: the gh CLI already signed in on this computer, or a personal access
// token. It is kept encrypted with the OS keychain in userData/github.json and
// never leaves the main process.
//
// Sync:
//   1. read our files under <dir> at the branch head;
//   2. three-way merge with the local workspace, against the last sync
//      (userData/sync-base.json); a clash keeps both versions;
//   3. apply the result here, then commit what changed in one commit (Git Data
//      API) and move the branch; a race starts over.
// Secret values never go: the files have the variable names, blank.
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { publicDoc, restoreSecrets, secretsOf } from '../shared/model.mts'
import type { Doc } from '../shared/model.mts'
import type { GitHubState, Repo, SyncResult } from '../shared/bridge.mts'
import { t } from '../shared/i18n.mts'
import { fromFiles, merge3, OURS, sameDoc, slug, toFiles } from './lib/files.cts'
import type { Files } from './lib/files.cts'
import type { Store } from './lib/store.cts'
import type { Safe } from './lib/secret.cts'

const API = () => (process.env.FLINT_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '')
const AUTO_EVERY = 10 * 60 * 1000
const AUTO_AFTER_EDIT = 15 * 1000
// An app opened from the Finder doesn't get the shell's PATH.
const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh', '/home/linuxbrew/.linuxbrew/bin/gh', 'C:\\Program Files\\GitHub CLI\\gh.exe']

interface Saved { login: string | null; method: 'gh' | 'token' | null; token: string; repo: string | null; branch: string | null; dir: string; auto: boolean; lastSyncAt: string | null; lastError: string | null }
type HttpError = Error & { status?: number; retry?: boolean }
interface TreeEntry { path: string; mode?: string; type: string; sha?: string | null; content?: string }

const EMPTY: Saved = { login: null, method: null, token: '', repo: null, branch: null, dir: 'flint', auto: true, lastSyncAt: null, lastError: null }
const blobSha = (text: string): string => {
  const buf = Buffer.from(text, 'utf8')
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')
}

export class GitHubSync extends EventEmitter {
  declare file: string
  declare baseFile: string
  declare store: Store
  declare safe: Safe
  declare s: Saved
  declare token: string
  declare gh: string | null
  declare running: Promise<SyncResult> | null
  declare timer: NodeJS.Timeout | undefined
  /** Blob sha → text: only files that changed are downloaded. */
  declare blobs: Map<string, string>

  constructor(userData: string, store: Store, safe: Safe) {
    super()
    this.file = path.join(userData, 'github.json')
    this.baseFile = path.join(userData, 'sync-base.json')
    this.store = store
    this.safe = safe
    this.running = null
    this.token = ''
    this.blobs = new Map()
    this.gh = GH_PATHS.find((p) => fs.existsSync(p)) || null
    try {
      this.s = { ...EMPTY, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }
      if (this.s.token) this.token = safe.decryptString(Buffer.from(this.s.token, 'base64'))
    } catch {
      this.s = { ...EMPTY }
    }
    store.on('changed', ({ local }) => { if (local) this.touch() })
  }

  state(): GitHubState {
    const { token: _token, ...s } = this.s
    return { ...s, login: this.token ? s.login : null, gh: !!this.gh, syncing: !!this.running }
  }
  private set(patch: Partial<Saved>): void {
    Object.assign(this.s, patch)
    fs.writeFileSync(this.file, JSON.stringify(this.s, null, 2), { mode: 0o600 })
    this.emit('state', this.state())
  }

  // --- account ---------------------------------------------------------------------

  private async signIn(token: string, method: 'gh' | 'token'): Promise<void> {
    if (!this.safe.isEncryptionAvailable()) throw new Error(t('O sistema não oferece armazenamento seguro, então não dá para guardar o acesso ao GitHub.'))
    const user = await this.request('GET', '/user', undefined, token).catch((e: HttpError) => {
      throw e.status === 401 ? new Error(t('Token inválido ou expirado.')) : e
    })
    this.token = token
    this.set({ login: user.login, method, token: this.safe.encryptString(token).toString('base64'), lastError: null })
  }
  async useToken(token: string): Promise<void> {
    if (!token?.trim()) throw new Error(t('Cole o token.'))
    await this.signIn(token.trim(), 'token')
  }
  async useGh(): Promise<void> {
    if (!this.gh) throw new Error(t('O gh CLI não está instalado neste computador.'))
    const token = await new Promise<string>((resolve, reject) =>
      execFile(this.gh!, ['auth', 'token', '--hostname', 'github.com'], { timeout: 10000 }, (e, out) => (e || !out.trim() ? reject(new Error(t('O gh CLI não está conectado. Rode "gh auth login" no terminal.'))) : resolve(out.trim()))))
    await this.signIn(token, 'gh')
  }
  logout(): void {
    this.token = ''
    this.set({ login: null, method: null, token: '' })
  }

  private async request(method: string, p: string, body?: unknown, token = this.token): Promise<any> {
    if (!token) throw new Error(t('Entre no GitHub primeiro.'))
    let res: Response
    try {
      res = await fetch(API() + p, {
        method, signal: AbortSignal.timeout(30000), body: body ? JSON.stringify(body) : undefined,
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Flint', Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      })
    } catch (e) {
      throw new Error(t('Sem conexão com o GitHub: {error}', { error: e.cause?.code || e.message }))
    }
    const data: any = await res.json().catch(() => null)
    if (res.status === 401 && token === this.token) {
      this.logout()
      throw new Error(t('O acesso ao GitHub expirou ou foi revogado. Entre de novo.'))
    }
    if (!res.ok) throw Object.assign(new Error(data?.message || `GitHub ${res.status}`), { status: res.status })
    return data
  }

  // --- repository --------------------------------------------------------------------

  async repos(): Promise<Repo[]> {
    const all: any[] = await this.request('GET', '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member')
    return all.filter((r) => r.private && r.permissions?.push !== false).map((r) => ({ fullName: r.full_name }))
  }
  async createRepo(name: string): Promise<string> {
    const r = await this.request('POST', '/user/repos', { name: slug(name) || 'flint-workspace', private: true, auto_init: true, description: 'Flint: collections e ambientes' })
    return r.full_name
  }
  private async check(full: string): Promise<any> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(full || '')) throw new Error(t('Informe o repositório como dono/nome.'))
    const info = await this.request('GET', `/repos/${full}`).catch((e: HttpError) => {
      throw e.status === 404 ? new Error(t('Repositório {repo} não encontrado, ou o seu acesso não inclui ele.', { repo: full })) : e
    })
    if (!info.private) throw new Error(t('O repositório {repo} é público. O Flint só sincroniza com repositórios privados.', { repo: full }))
    if (info.permissions && !info.permissions.push) throw new Error(t('Sem permissão de escrita em {repo}.', { repo: full }))
    return info
  }
  async link(repo: string, dir: string): Promise<SyncResult> {
    const info = await this.check(repo.trim())
    fs.rmSync(this.baseFile, { force: true })
    this.set({ repo: info.full_name, branch: info.default_branch, dir: slug(dir) || 'flint', lastError: null, lastSyncAt: null })
    return this.sync()
  }
  unlink(): void {
    clearTimeout(this.timer)
    fs.rmSync(this.baseFile, { force: true })
    this.set({ repo: null, branch: null, lastSyncAt: null, lastError: null })
  }
  setAuto(auto: boolean): void {
    this.set({ auto: !!auto })
  }

  // --- sync ------------------------------------------------------------------------------

  /** One at a time: a call during a sync waits for it. */
  sync(): Promise<SyncResult> {
    if (this.running) return this.running
    this.running = this.attempts().finally(() => {
      this.running = null
      this.emit('state', this.state())
    })
    this.emit('state', this.state())
    return this.running
  }
  private async attempts(): Promise<SyncResult> {
    const { repo, dir } = this.s
    if (!repo) throw new Error(t('Nenhum repositório escolhido.'))
    for (let n = 0; ; n++) {
      try {
        const r = await this.syncOnce(repo, dir)
        if (this.s.repo === repo) this.set({ lastSyncAt: new Date().toISOString(), lastError: null })
        return r
      } catch (e) {
        if ((e as HttpError).retry && n < 2) continue
        if (this.s.repo === repo) this.set({ lastError: e.message })
        throw e
      }
    }
  }

  private readBase(): Doc | null {
    try {
      const b = JSON.parse(fs.readFileSync(this.baseFile, 'utf8'))
      return b.repo === this.s.repo && b.dir === this.s.dir ? b.doc : null
    } catch {
      return null
    }
  }

  private async syncOnce(repo: string, dir: string): Promise<SyncResult> {
    const info = await this.check(repo)
    const R = `/repos/${info.full_name}`
    const branch: string = this.s.branch || info.default_branch
    const ref = encodeURIComponent(branch)
    const head: string | null = await this.request('GET', `${R}/git/ref/heads/${ref}`).then((r) => r.object.sha, (e: HttpError) => {
      if (e.status === 404 || e.status === 409) return null // no such branch, or an empty repository
      throw e
    })

    const base = this.readBase()
    for (const x of [base, publicDoc(this.store.doc)]) if (x) for (const c of Object.values(toFiles(x))) this.blobs.set(blobSha(c), c)

    let treeSha: string | null = null
    const existing: Record<string, string> = {}
    const files: Files = {}
    if (head) {
      treeSha = (await this.request('GET', `${R}/git/commits/${head}`)).tree.sha
      const tree: { tree: TreeEntry[]; truncated?: boolean } = await this.request('GET', `${R}/git/trees/${treeSha}?recursive=1`)
      if (tree.truncated) throw new Error(t('O repositório é grande demais para sincronizar. Use um só para o Flint.'))
      const ours = tree.tree.filter((e) => e.type === 'blob' && e.path.startsWith(dir + '/') && OURS.test(e.path.slice(dir.length + 1)))
      const queue = [...ours]
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let e = queue.shift(); e; e = queue.shift()) {
          existing[e.path] = e.sha!
          let text = this.blobs.get(e.sha!)
          if (text === undefined) {
            const b = await this.request('GET', `${R}/git/blobs/${e.sha}`)
            text = Buffer.from(b.content, b.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8')
            this.blobs.set(e.sha!, text)
          }
          files[e.path.slice(dir.length + 1)] = text
        }
      }))
    }
    // The folder gone from the repository after a sync: someone removed it. That
    // must not wipe this computer, so everything here goes up again.
    const there = Object.keys(files).length > 0
    const remote = fromFiles(files)
    if (this.s.repo !== repo || this.s.dir !== dir) throw new Error(t('Sincronização interrompida: o repositório mudou.'))

    // From reading the local workspace to replacing it there is no await: an
    // edit made meanwhile can't be lost.
    const local = publicDoc(this.store.doc)
    const { doc, conflicts } = merge3(there ? base : null, local, remote)
    const pulled = !sameDoc(doc, local)
    if (pulled) this.store.replace(restoreSecrets(doc, secretsOf(this.store.doc)))
    const final = publicDoc(this.store.doc)

    const want = Object.fromEntries(Object.entries(toFiles(final)).map(([p, c]) => [`${dir}/${p}`, c]))
    const tree: TreeEntry[] = []
    for (const [p, content] of Object.entries(want)) if (existing[p] !== blobSha(content)) tree.push({ path: p, mode: '100644', type: 'blob', content })
    for (const p of Object.keys(existing)) if (!(p in want)) tree.push({ path: p, mode: '100644', type: 'blob', sha: null })
    if (tree.length) {
      const message = t('Flint: sincroniza {n} arquivo|Flint: sincroniza {n} arquivos', { n: tree.length })
      let next: { sha: string }
      try {
        next = await this.request('POST', `${R}/git/trees`, { ...(treeSha && { base_tree: treeSha }), tree })
      } catch (e) {
        // An empty repository has no git database yet: the contents API makes the first commit.
        if (e.status === 409 && !head) {
          const p = `${dir}/flint.yml`
          await this.request('PUT', `${R}/contents/${p}`, { message, content: Buffer.from(want[p]).toString('base64'), branch })
          throw Object.assign(new Error(e.message), { retry: true })
        }
        throw e
      }
      const commit = await this.request('POST', `${R}/git/commits`, { message, tree: next.sha, parents: head ? [head] : [] })
      try {
        if (head) await this.request('PATCH', `${R}/git/refs/heads/${ref}`, { sha: commit.sha })
        else await this.request('POST', `${R}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.sha })
      } catch (e) {
        // Someone pushed in between: start over from the new head.
        if (e.status === 422 || e.status === 409) throw Object.assign(new Error(e.message), { retry: true })
        throw e
      }
    }
    fs.writeFileSync(this.baseFile, JSON.stringify({ repo: this.s.repo, dir, doc: final }), { mode: 0o600 })
    return { pulled, pushed: tree.length > 0, files: tree.length, conflicts }
  }

  // --- automatic --------------------------------------------------------------------------

  private get active(): boolean {
    return !!(this.token && this.s.repo && this.s.auto)
  }
  start(): void {
    const tick = () => { if (this.active) this.sync().catch(() => {}) }
    setTimeout(tick, 3000).unref?.()
    setInterval(tick, AUTO_EVERY).unref?.()
  }
  /** A change here: sync once edits settle. */
  touch(): void {
    clearTimeout(this.timer)
    if (this.active) this.timer = setTimeout(() => this.sync().catch(() => {}), AUTO_AFTER_EDIT)
  }
}
