// After-response scripts of other apps that only save values of the response:
// what Flint does by itself, as captures.
import { kv } from './model.mts'
import type { KV } from './model.mts'

const API = '(?:insomnia|pm)'
const JSON_BODY = `(?:${API}\\.response\\.json\\(\\)|JSON\\.parse\\((?:responseBody|${API}\\.response\\.(?:text\\(\\)|body))\\)|res\\.body|res\\.getBody\\(\\))`
const PATH = `((?:\\??\\.[A-Za-z_$][\\w$]*|(?:\\?\\.)?\\[(?:\\d+|"[^"\\\\]*"|'[^'\\\\]*')\\])+)`
const SETTER = `(?:${API}\\.(?:environment|baseEnvironment|collectionVariables|globals|variables)\\.set|postman\\.set(?:Environment|Global)Variable|bru\\.set(?:Env|GlobalEnv|Collection)?Var)`
const STATUS = `(?:${API}\\.response\\.code|responseCode\\.code|res\\.(?:status|getStatus\\(\\)))`

const DECLARE = new RegExp(`^(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*${JSON_BODY}$`)
const SET = new RegExp(`^${SETTER}\\(\\s*(["'\`])([^"'\`$]+)\\1\\s*,\\s*(${JSON_BODY}|[A-Za-z_$][\\w$]*)${PATH}\\s*\\)$`)
const WHOLE_BODY = new RegExp(`^${JSON_BODY}$`)
const COMPARE = new RegExp(`^${STATUS}\\s*(===?|>=|<=|<|>)\\s*(\\d+)$`)

/** if (code >= 200 && code < 300): "when it worked", as captures already are. */
function onlySuccess(condition: string): boolean {
  const parts = condition.split('&&').map((c) => COMPARE.exec(c.trim().replace(/^\((.*)\)$/, '$1')))
  if (!parts.every(Boolean)) return false
  const passes = (code: number) => parts.every((m) => {
    const n = Number(m![2])
    return m![1].startsWith('=') ? code === n : m![1] === '>=' ? code >= n : m![1] === '<=' ? code <= n : m![1] === '<' ? code < n : code > n
  })
  return passes(200) && !passes(400) && !passes(500)
}

/** The captures a script stands for; null when any part of it does something else. */
export function scriptCaptures(code: string): KV[] | null {
  let s = code.replace(/\r/g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
  // One "if it worked" around everything, or after the declarations.
  const block = /^([^{}]*?)\bif\s*\(((?:[^()]|\(\))*)\)\s*\{([^{}]*)\}\s*;?$/.exec(s)
  if (block) {
    if (!onlySuccess(block[2])) return null
    s = `${block[1]}\n${block[3]}`
  }
  const bodies = new Set<string>()
  const out: KV[] = []
  for (const line of s.split(/;|\n/).map((l) => l.trim()).filter(Boolean)) {
    const d = DECLARE.exec(line)
    if (d) { bodies.add(d[1]); continue }
    const m = SET.exec(line)
    if (!m || !(bodies.has(m[3]) || WHOLE_BODY.test(m[3]))) return null
    out.push(kv(m[2], m[4].replace(/\?\./g, '.').replace(/\.\[/g, '[').replace(/^\./, '')))
  }
  return out.length ? out : null
}
