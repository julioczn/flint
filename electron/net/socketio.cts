// Socket.IO, through the official client. The URL is written as in the official
// client: its path is the namespace; where the server listens (/socket.io) is apart.
import { Manager } from 'socket.io-client'
import type { Socket } from 'socket.io-client'
import { t } from '../../shared/i18n.mts'
import type { WsEvent } from '../../shared/bridge.mts'
import type { WsTarget } from './ws.cts'

export interface IoTarget extends WsTarget { path: string; /** JSON, as the server reads in socket.handshake.auth */ handshake: string }
export interface IoMessage { event: string; /** JSON; a list sends one argument per item */ args: string; ack: boolean }

const parse = (text: string, what: string): unknown => {
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new Error(`${what}: ${e.message}`)
  }
}

export function ioArgs(text: string): unknown[] {
  const s = text.trim()
  if (!s) return []
  // Loose words are a text argument; what looks like JSON has to be JSON.
  if (!/^([[{"]|-?\d|(true|false|null)$)/.test(s)) return [text]
  const v = parse(s, t('Os argumentos não são um JSON válido'))
  return Array.isArray(v) ? v : [v]
}

function show(args: unknown[]): string {
  const text = (v: unknown) => JSON.stringify(v, function (k, x) {
    const raw = k === '' ? v : (this as any)[k]
    return Buffer.isBuffer(raw) ? `[${raw.length} bytes] ${raw.subarray(0, 512).toString('hex')}` : x
  }, 2)
  return args.length === 1 ? (typeof args[0] === 'string' ? args[0] : text(args[0])) : args.length ? text(args) : ''
}

function connect(to: IoTarget, reconnection: boolean): Socket {
  const u = new URL(to.url)
  let nsp = decodeURI(u.pathname)
  let path = to.path.trim()
  // The full address of the server was pasted, with what the protocol puts there itself.
  if (!path && /\/socket\.io\/?$/.test(nsp)) {
    path = nsp
    nsp = '/'
  }
  const query = Object.fromEntries([...u.searchParams].filter(([k]) => !['EIO', 'transport', 'sid'].includes(k)))
  const auth = to.handshake.trim() ? parse(to.handshake, t('O handshake não é um JSON válido')) : {}
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) throw new Error(t('O handshake precisa ser um objeto JSON'))
  const manager = new Manager(u.origin, {
    path: path ? `/${path.replace(/^\/+/, '')}` : '/socket.io', query, extraHeaders: Object.fromEntries(to.headers),
    ...(to.agent && { agent: to.agent as unknown as string }), ...(to.tls as object), rejectUnauthorized: to.verifyTls, timeout: to.timeoutMs, reconnection, autoConnect: false, forceNew: true,
  })
  return manager.socket(nsp, { auth: auth as Record<string, unknown> })
}

// "xhr poll error" and "websocket error" say nothing: the cause is inside.
const why = (e: any): string => {
  const d = e.description
  // With no HTTP answer, the client leaves the network error (and its stack) as the text.
  const body = typeof e.context?.responseText === 'string' ? e.context.responseText.split('\n    at ')[0].replace(/^Error: /, '').trim().slice(0, 300) : ''
  const inner = [d?.message || d?.error?.message, typeof d === 'number' && d > 0 && `HTTP ${d}`, body].filter(Boolean).join(' · ')
  return [e.message, inner, e.data && JSON.stringify(e.data)].filter(Boolean).join(' · ')
}

export class IoSessions {
  declare open: Map<string, Socket>
  declare emit: (e: WsEvent) => void
  constructor(emit: (e: WsEvent) => void) {
    this.open = new Map()
    this.emit = emit
  }
  private say(id: string, s: Socket, type: WsEvent['type'], text: string, event?: string): void {
    if (this.open.get(id) === s) this.emit({ id, type, text, at: Date.now(), ...(event !== undefined && { event }) })
  }
  private end(id: string, s: Socket, reason: string): void {
    this.say(id, s, 'close', reason)
    if (this.open.get(id) === s) this.open.delete(id)
    s.disconnect()
  }
  connect(id: string, to: IoTarget): void {
    this.close(id)
    const s = connect(to, true)
    this.open.set(id, s)
    let was = false
    s.on('connect', () => { was = true; this.say(id, s, 'open', to.url) })
    s.onAny((event, ...args) => this.say(id, s, 'in', show(args), String(event)))
    s.on('connect_error', (e) => {
      this.say(id, s, 'error', why(e))
      // Only a connection that already worked is worth insisting on; a refusal by the server is final.
      if (!was || !s.active) this.end(id, s, t('não conectou'))
    })
    s.on('disconnect', (reason) => (s.active ? this.say(id, s, 'retry', reason) : this.end(id, s, reason)))
    s.connect()
  }
  send(id: string, m: IoMessage): void {
    const s = this.open.get(id)
    if (!s?.connected) throw new Error(t('A conexão não está aberta'))
    if (!m.event.trim()) throw new Error(t('Informe o nome do evento'))
    const args = ioArgs(m.args)
    if (m.ack) s.emit(m.event, ...args, (...back: unknown[]) => this.say(id, s, 'ack', show(back), m.event))
    else s.emit(m.event, ...args)
    this.say(id, s, 'out', show(args), m.event)
  }
  close(id: string): void {
    const s = this.open.get(id)
    if (s) this.end(id, s, t('por você'))
  }
  closeAll(): void {
    for (const s of this.open.values()) s.disconnect()
    this.open.clear()
  }
}

/** Connects, emits one event (if any) and collects what comes back for `waitMs`. */
export function ioExchange(to: IoTarget, m: IoMessage, waitMs: number, max = 50): Promise<string[]> {
  const args = ioArgs(m.args)
  const s = connect(to, false)
  return new Promise((resolve, reject) => {
    const got: string[] = []
    const end = () => { clearTimeout(timer); s.disconnect(); resolve(got) }
    const add = (label: string, a: unknown[]) => { if (got.push(`${label}: ${show(a)}`) >= max) end() }
    let timer = setTimeout(() => { s.disconnect(); reject(new Error(t('O servidor não respondeu a tempo'))) }, to.timeoutMs)
    s.onAny((event, ...a) => add(String(event), a))
    s.on('connect', () => {
      clearTimeout(timer)
      timer = setTimeout(end, waitMs)
      if (m.event.trim()) m.ack ? s.emit(m.event, ...args, (...a: unknown[]) => add(`(ack) ${m.event}`, a)) : s.emit(m.event, ...args)
    })
    s.on('disconnect', end)
    s.on('connect_error', (e) => { clearTimeout(timer); s.disconnect(); reject(new Error(why(e))) })
    s.connect()
  })
}
