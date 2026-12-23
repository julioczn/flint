// What was sent, from the window and by agents. The list survives restarts
// (userData/history.json); responses stay in memory.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import type { Req } from '../../shared/model.mts'
import type { HistoryEntry, RunResult } from '../../shared/bridge.mts'

export class History extends EventEmitter {
  declare file: string
  declare entries: HistoryEntry[]
  declare results: Map<string, RunResult>
  declare timer: NodeJS.Timeout | undefined

  constructor(userData: string) {
    super()
    this.file = path.join(userData, 'history.json')
    this.results = new Map()
    try {
      this.entries = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    } catch {
      this.entries = []
    }
  }
  add(req: Req, r: RunResult): void {
    // The URL as written, with its {{variables}}: resolved ones may carry secrets.
    const e: HistoryEntry = { id: r.runId, at: r.at, source: r.source, requestId: req.id, name: req.name, kind: req.kind, method: req.method, url: req.url, status: r.status, statusText: r.statusText, ok: r.ok, ms: r.ms }
    this.entries.unshift(e)
    this.entries.length = Math.min(this.entries.length, 200)
    this.results.set(r.runId, r)
    if (this.results.size > 40) this.results.delete(this.results.keys().next().value!)
    this.emit('add', e, r)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 1000)
  }
  last(requestId: string): RunResult | undefined {
    return [...this.results.values()].reverse().find((r) => r.requestId === requestId)
  }
  clear(): void {
    this.entries = []
    this.results.clear()
    this.flush()
  }
  flush(): void {
    clearTimeout(this.timer)
    fs.writeFileSync(this.file, JSON.stringify(this.entries), { mode: 0o600 })
  }
}
