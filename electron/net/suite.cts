// Several requests, one after the other: values captured by one serve the next.
import crypto from 'node:crypto'
import type { Req, Variable } from '../../shared/model.mts'
import type { RunResult, SuiteStep } from '../../shared/bridge.mts'
import { t } from '../../shared/i18n.mts'
import { prepare } from './run.cts'
import type { Prepared, Runner } from './run.cts'

export interface SuiteOptions { source: string; bail?: boolean; delayMs?: number; vars?: Variable[]; signal?: AbortSignal; onStart?: (r: Req) => void; onStep?: (s: SuiteStep, r: Req, result: RunResult | null) => void; /** Asked before each one goes out: why it may not, or null. */ allow?: (p: Prepared) => Promise<string | null> | null }

export async function runSuite(runner: Runner, requests: Req[], o: SuiteOptions): Promise<SuiteStep[]> {
  const steps: SuiteStep[] = []
  for (const [i, r] of requests.entries()) {
    if (o.signal?.aborted) break
    let step: SuiteStep
    let result: RunResult | null = null
    if (r.kind === 'ws' || r.kind === 'socketio') step = { id: r.id, state: 'skipped', status: null, statusText: '', ms: 0, checks: [], error: t('conexão aberta: não roda em sequência') }
    else {
      if (i && o.delayMs) await new Promise((ok) => { const timer = setTimeout(ok, o.delayMs); o.signal?.addEventListener('abort', () => { clearTimeout(timer); ok(null) }, { once: true }) })
      if (o.signal?.aborted) break
      o.onStart?.(r)
      try {
        const p = prepare(runner.store, r, o.vars)
        const no = await o.allow?.(p)
        if (no) throw new Error(no)
        result = await runner.run(p, { runId: crypto.randomUUID(), source: o.source, signal: o.signal, vars: o.vars })
        const checks = result.checks || []
        // With tests, they decide: one may expect a 404.
        const ok = result.status !== null && (checks.length ? checks.every((c) => c.ok) : result.ok)
        step = { id: r.id, state: ok ? 'ok' : 'failed', status: result.status, statusText: result.statusText, ms: result.ms, checks, ...(result.error && { error: result.error }) }
      } catch (e) {
        step = { id: r.id, state: 'failed', status: null, statusText: '', ms: 0, checks: [], error: e.message }
      }
      if (o.signal?.aborted) break
    }
    steps.push(step)
    o.onStep?.(step, r, result)
    if (o.bail && step.state === 'failed') break
  }
  return steps
}
