// WebSocket connections opened from the window (one per request), and the
// short-lived ones an agent uses.
import WebSocket from 'ws'
import type { Agent } from 'node:http'
import type { TlsFiles } from './network.cts'
import type { WsEvent } from '../../shared/bridge.mts'

export interface WsTarget { url: string; headers: [string, string][]; verifyTls: boolean; timeoutMs: number; agent?: Agent; tls?: TlsFiles }

function connect(to: WsTarget): WebSocket {
  // The subprotocol is not a plain header for the handshake.
  const proto = to.headers.filter(([k]) => k.toLowerCase() === 'sec-websocket-protocol').flatMap(([, v]) => v.split(',').map((x) => x.trim()))
  const headers = Object.fromEntries(to.headers.filter(([k]) => k.toLowerCase() !== 'sec-websocket-protocol'))
  return new WebSocket(to.url, proto, { headers, agent: to.agent, ...to.tls, rejectUnauthorized: to.verifyTls, handshakeTimeout: to.timeoutMs, maxPayload: 32 * 1024 * 1024 })
}

const text = (d: WebSocket.RawData, binary: boolean): string => {
  const b = Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d as Buffer)
  return binary ? `[${b.length} bytes] ${b.subarray(0, 512).toString('hex')}` : b.toString('utf8')
}

export class WsSessions {
  declare open: Map<string, WebSocket>
  declare emit: (e: WsEvent) => void
  constructor(emit: (e: WsEvent) => void) {
    this.open = new Map()
    this.emit = emit
  }
  connect(id: string, to: WsTarget): void {
    this.close(id)
    const ws = connect(to)
    this.open.set(id, ws)
    const say = (type: WsEvent['type'], tx: string) => { if (this.open.get(id) === ws) this.emit({ id, type, text: tx, at: Date.now() }) }
    ws.on('open', () => say('open', to.url))
    ws.on('message', (d, bin) => say('in', text(d, bin)))
    ws.on('error', (e: any) => say('error', e.message || e.code || String(e)))
    ws.on('close', (code, reason) => {
      say('close', `${code}${reason.length ? ` · ${reason.toString('utf8')}` : ''}`)
      if (this.open.get(id) === ws) this.open.delete(id)
    })
  }
  send(id: string, msg: string): void {
    const ws = this.open.get(id)
    if (ws?.readyState !== WebSocket.OPEN) throw new Error('A conexão não está aberta')
    ws.send(msg)
    this.emit({ id, type: 'out', text: msg, at: Date.now() })
  }
  close(id: string): void {
    this.open.get(id)?.close(1000)
  }
  closeAll(): void {
    for (const ws of this.open.values()) ws.terminate()
  }
}

/** Connects, sends one message and collects what comes back for `waitMs`. */
export function wsExchange(to: WsTarget, msg: string, waitMs: number, max = 50): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const ws = connect(to)
    const got: string[] = []
    const end = () => { clearTimeout(timer); ws.terminate(); resolve(got) }
    let timer = setTimeout(end, to.timeoutMs)
    ws.on('open', () => {
      clearTimeout(timer)
      timer = setTimeout(end, waitMs)
      if (msg) ws.send(msg)
    })
    ws.on('message', (d, bin) => { if (got.push(text(d, bin)) >= max) end() })
    ws.on('close', end)
    ws.on('error', (e) => { clearTimeout(timer); reject(e) })
  })
}
