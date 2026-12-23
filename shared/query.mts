// Finds things in a JSON response: "items[*].id", "..email", "items[?(@.price > 10)]".
import { t } from './i18n.mts'

type Step = (v: unknown, out: unknown[]) => void
// Frozen: a JSON.rawJSON number, not an object to look into.
const each = (v: unknown): unknown[] => (Array.isArray(v) ? v : v && typeof v === 'object' && !Object.isFrozen(v) ? Object.values(v) : [])
const child = (v: any, k: string, out: unknown[]) => { if (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, k)) out.push(v[k]) }
const item = (v: unknown, i: number, out: unknown[]) => { if (Array.isArray(v)) { const n = i < 0 ? v.length + i : i; if (n in v) out.push(v[n]) } }

const TOKEN = /^(?:(\.\.)|\.?\*|\.?([\p{L}_$][\p{L}\p{N}_$-]*)|\.?\[\s*(?:(-?\d+)|\*|"([^"]*)"|'([^']*)'|(-?\d*):(-?\d*)|\?\(?(.*?)\)?)\s*\]|\.)/u
const TEST = /^\s*@((?:\.[\p{L}\p{N}_$-]+|\[\d+\])*)\s*(?:(==|!=|>=|<=|>|<|=~)\s*(.+?)\s*)?$/u

function condition(src: string): (v: unknown) => boolean {
  const parts = src.split('&&').map((p) => {
    const m = TEST.exec(p)
    if (!m) throw new Error(t('Não entendi o filtro "{text}"', { text: p.trim() }))
    const path = compile(m[1])
    let want: any
    if (m[2] === '=~') want = new RegExp(/^\/(.*)\/i?$/.exec(m[3])?.[1] ?? m[3], /i$/.test(m[3]) ? 'i' : '')
    else if (m[2]) try { want = JSON.parse(m[3].replace(/^'(.*)'$/, (_x, s) => JSON.stringify(s))) } catch { throw new Error(t('Não entendi o filtro "{text}"', { text: p.trim() })) }
    return (v: unknown) => {
      const [got] = path(v) as any[]
      switch (m[2]) {
        case undefined: return got !== undefined
        case '==': return got === want
        case '!=': return got !== want
        case '=~': return typeof got === 'string' && want.test(got)
        default: return typeof got === typeof want && (m[2] === '>' ? got > want : m[2] === '<' ? got < want : m[2] === '>=' ? got >= want : got <= want)
      }
    }
  })
  return (v) => parts.every((f) => f(v))
}
function compile(path: string): (v: unknown) => unknown[] {
  const steps: Step[] = []
  let s = path.trim().replace(/^\$/, '')
  while (s) {
    const m = TOKEN.exec(s)
    if (!m) throw new Error(t('Não entendi o filtro "{text}"', { text: s }))
    s = s.slice(m[0].length)
    const [whole, deep, name, index, q1, q2, from, to, test] = m
    if (deep) steps.push((v, out) => { const all = (x: unknown) => { out.push(x); each(x).forEach(all) }; all(v) })
    else if (name !== undefined) steps.push((v, out) => child(v, name, out))
    else if (index !== undefined) steps.push((v, out) => item(v, Number(index), out))
    else if (q1 !== undefined || q2 !== undefined) steps.push((v, out) => child(v, q1 ?? q2, out))
    else if (from !== undefined) steps.push((v, out) => { if (Array.isArray(v)) out.push(...v.slice(from ? Number(from) : 0, to ? Number(to) : undefined)) })
    else if (test !== undefined) { const ok = condition(test); steps.push((v, out) => { for (const x of each(v)) if (ok(x)) out.push(x) }) }
    else if (whole.includes('*')) steps.push((v, out) => { for (const x of each(v)) out.push(x) })
    else if (s) throw new Error(t('Não entendi o filtro "{text}"', { text: whole + s }))
  }
  return (v) => steps.reduce<unknown[]>((now, step) => { const out: unknown[] = []; for (const x of now) step(x, out); return out }, [v])
}
/** One value for a plain path, a list when the path may find several; undefined when nothing was found. */
export function query(value: unknown, path: string): unknown {
  const found = compile(path)(value)
  const many = /\*|\.\.|\?|\[-?\d*:/.test(path)
  return many ? found : found[0]
}
