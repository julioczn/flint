// Tests without code: "status = 200", "data.token exists".
import type { Check } from './model.mts'
import { jsonPath } from './model.mts'
import { t } from './i18n.mts'

export interface CheckResult { label: string; ok: boolean; /** What came, when it isn't what was expected. */ got?: string }
export interface Checked { status: number | null; ms: number; headers: [string, string][]; body: string }

export const CHECK_OF: { id: Check['of']; label: string; key?: string }[] = [
  { id: 'status', label: 'Status' }, { id: 'json', label: t('Valor no JSON'), key: 'data.id' }, { id: 'header', label: 'Header', key: 'content-type' }, { id: 'body', label: t('Corpo') }, { id: 'time', label: t('Tempo (ms)') },
]
export const CHECK_OPS: { id: Check['op']; label: string }[] = [
  { id: 'eq', label: '=' }, { id: 'ne', label: '≠' }, { id: 'lt', label: '<' }, { id: 'gt', label: '>' }, { id: 'has', label: t('contém') }, { id: 'exists', label: t('existe') },
]
/** What makes sense for each: a status always exists. */
export const opsFor = (of: Check['of']): Check['op'][] => (of === 'status' ? ['eq', 'ne', 'lt', 'gt'] : of === 'time' ? ['lt', 'gt'] : of === 'body' ? ['has', 'eq', 'ne', 'exists'] : ['eq', 'ne', 'has', 'exists', 'lt', 'gt'])

/** "status = 200", "json data.id exists", "header content-type contains json": one per line. */
export function parseChecks(text: string): Check[] {
  const ops: Record<string, Check['op']> = { '=': 'eq', '==': 'eq', '!=': 'ne', '<': 'lt', '>': 'gt', contains: 'has', exists: 'exists' }
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(status|time|body|json\s+(\S.*?)|header\s+(\S+))\s+(==?|!=|<|>|contains|exists)(?:\s+(.*))?$/i.exec(line)
    const of = m?.[1].split(/\s/)[0].toLowerCase() as Check['of']
    const op = m ? ops[m[4].toLowerCase()] : 'eq'
    if (!m || !opsFor(of).includes(op) || (op !== 'exists' && !m[5])) throw new Error(`Invalid test: "${line}". Use e.g. "status = 200", "json data.id exists", "header content-type contains json", "time < 500".`)
    return { on: true, of, key: m[2] || m[3] || '', op, value: op === 'exists' ? '' : m[5] }
  })
}

/** With its {{variables}} as written: one may be a secret, and this goes to logs. */
export function checkLabel(c: Check): string {
  const what = c.of === 'json' || c.of === 'header' ? c.key : CHECK_OF.find((x) => x.id === c.of)!.label
  return [what, CHECK_OPS.find((x) => x.id === c.op)!.label, c.op !== 'exists' && c.value].filter(Boolean).join(' ')
}
const text = (v: unknown): string => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v))
const num = (s: string): number => (s.trim() ? Number(s) : NaN)
function same(got: unknown, want: string): boolean {
  if (text(got) === want) return true
  // 1 and 1.0; { "a": 1 } however it is spaced.
  try { return JSON.stringify(got) === JSON.stringify(JSON.parse(want)) } catch { return false }
}

export function runChecks(list: Check[], r: Checked, fill: (s: string) => string = (s) => s): CheckResult[] {
  let json: unknown
  let read = false
  const parsed = () => {
    if (!read) try { json = JSON.parse(r.body) } catch {}
    read = true
    return json
  }
  return list.filter((c) => c.on).map((c) => {
    const want = fill(c.value)
    const got: unknown = c.of === 'status' ? r.status ?? undefined : c.of === 'time' ? r.ms : c.of === 'body' ? r.body || undefined
      : c.of === 'header' ? r.headers.filter(([k]) => k.toLowerCase() === c.key.trim().toLowerCase()).map(([, v]) => v).join(', ') || undefined
      : jsonPath(parsed(), c.key)
    const ok = r.status === null ? false
      : c.op === 'exists' ? got !== undefined
      : c.op === 'eq' ? got !== undefined && same(got, want)
      : c.op === 'ne' ? !same(got, want)
      : c.op === 'has' ? (Array.isArray(got) ? got.some((x) => same(x, want)) : got !== undefined && text(got).includes(want))
      : c.op === 'lt' ? num(text(got)) < num(want) : num(text(got)) > num(want)
    const came = got === undefined ? t('nada') : text(got)
    return { label: checkLabel(c), ok, ...(!ok && { got: came.length > 200 ? came.slice(0, 200) + '…' : came }) }
  })
}
