// What crosses between the window and the main process.
import type { Doc, Kind, KV } from './model.mts'
import type { CheckResult } from './checks.mts'

export interface Sent { method: string; url: string; headers: [string, string][]; body?: string; fields?: KV[] }

export interface RunResult {
  runId: string
  requestId: string
  kind: Kind
  at: number
  /** "Você", "Assistente", "MCP · Claude Code" */
  source: string
  ok: boolean
  /** The request's tests. */
  checks?: CheckResult[]
  /** HTTP status, or gRPC status code. */
  status: number | null
  statusText: string
  headers: [string, string][]
  trailers?: [string, string][]
  body: string
  /** Images: data URL. */
  image?: string
  binary?: boolean
  contentType: string
  size: number
  ms: number
  /** `body` holds only the beginning (the whole body can be saved to a file). */
  truncated?: boolean
  error?: string
  sent?: Sent
  /** Variables filled from the response. */
  captured?: string[]
  /** {{names}} left as they were in the body. */
  missing?: string[]
}

export interface HistoryEntry { id: string; at: number; source: string; requestId: string; name: string; kind: Kind; method: string; url: string; status: number | null; statusText: string; ok: boolean; ms: number }

/** Something that can be imported: a collection with its environments, or an environment alone. */
export interface ImportItem { id: string; name: string; /** null: only known after downloading it */ requests: number | null; environments: number; /** There is already one with this name here. */ exists: boolean }
/** detail: where it was found. account: its data is not on this computer. */
export interface ImportSource { app: string; detail: string; items: ImportItem[]; account?: boolean; error?: string }
export interface ImportResult { requests: number; environments: number; first: string | null; notes: string[] }

export interface GrpcMethod { path: string; type: 'unary' | 'server' | 'client' | 'bidi'; template: string }

export interface WsEvent { id: string; type: 'open' | 'in' | 'out' | 'close' | 'error' | 'ack' | 'retry'; text: string; /** Socket.IO event name */ event?: string; at: number }

export interface SuiteStep { id: string; state: 'ok' | 'failed' | 'skipped'; status: number | null; statusText: string; ms: number; checks: CheckResult[]; error?: string }

export interface CertificateFor { host: string; cert: string; key: string; pfx: string; passphrase: string }
/** Paths are of files on this computer. */
export interface NetworkSettings { proxy: 'system' | 'manual' | 'none'; url: string; bypass: string; ca: string; certs: CertificateFor[] }
export interface CookieInfo { domain: string; path: string; name: string; value: string; expires: string | null }
export interface OAuthStatus { has: boolean; expires: number | null; /** Gets another by itself. */ renews: boolean }

export interface WorkspaceState { doc: Doc; activeEnv: string | null }

export interface GitHubState {
  login: string | null
  method: 'gh' | 'token' | null
  /** The gh CLI is installed on this computer. */
  gh: boolean
  repo: string | null
  branch: string | null
  dir: string
  auto: boolean
  syncing: boolean
  lastSyncAt: string | null
  lastError: string | null
}
export interface SyncResult { pulled: boolean; pushed: boolean; files: number; conflicts: string[] }
export interface Repo { fullName: string }

export interface Bridge {
  call<T = any>(name: string, args?: unknown): Promise<T>
  on(event: string, fn: (payload: any) => void): () => void
  platform: string
}
