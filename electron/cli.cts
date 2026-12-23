// Runs the requests of a repository (what the app syncs or exports) from the
// command line. Bundled by scripts/build-cli.mts into one file, flint-cli.mjs.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { inOrder } from '../shared/model.mts'
import type { Doc, Req, Variable } from '../shared/model.mts'
import type { SuiteStep } from '../shared/bridge.mts'
import { fromFiles, OURS } from './lib/files.cts'
import type { Files } from './lib/files.cts'
import { Runner } from './net/run.cts'
import type { Workspace } from './net/run.cts'
import { runSuite } from './net/suite.cts'

const HELP = `Uso: flint-cli run [pasta] [opções]

Envia em sequência as requisições de uma pasta do Flint (a que tem flint.yml) e
confere os testes. Sai com 0 se tudo passou, 1 se algo falhou, 2 se não pôde rodar.

  -e, --env <nome>          ambiente a usar
      --var <nome=valor>    define uma variável (pode repetir)
  -c, --collection <nome>   só esta collection (pode repetir)
  -f, --folder <caminho>    só esta pasta da collection
      --bail                para na primeira falha
      --delay <ms>          espera entre uma e outra
      --junit <arquivo>     grava o resultado em JUnit XML
  -h, --help

Segredos não ficam nos arquivos: passe cada um por --var ou pela variável de
ambiente FLINT_VAR_<NOME> (em maiúsculas, com _ no lugar de outros símbolos).
Proxy: HTTP_PROXY, HTTPS_PROXY e NO_PROXY.`

class Usage extends Error {}

function readDir(dir: string): Files {
  const files: Files = {}
  const walk = (at: string) => {
    for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true })) {
      const p = at ? `${at}/${e.name}` : e.name
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(p)
      else if (e.isFile() && OURS.test(p)) files[p] = fs.readFileSync(path.join(dir, p), 'utf8')
    }
  }
  walk('')
  return files
}
/** The files as a workspace; what is captured lives as long as the run. */
export class Memory implements Workspace {
  declare doc: Doc
  declare values: Map<string, Variable>
  constructor(doc: Doc, vars: Variable[]) {
    this.doc = doc
    this.values = new Map(vars.map((v) => [v.name, v]))
  }
  vars(): Variable[] { return [...this.values.values()] }
  collection(id: string) { return this.doc.collections.find((c) => c.id === id) }
  request(id: string) { return this.doc.requests.find((r) => r.id === id) }
  setVar(name: string, value: string): void { this.values.set(name, { name, value }) }
}

const xml = (s: string): string => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)
export function junit(rows: { step: SuiteStep; group: string; name: string }[]): string {
  const groups = Map.groupBy(rows, (r) => r.group)
  const why = (s: SuiteStep) => [s.error, ...s.checks.filter((c) => !c.ok).map((c) => `${c.label} (veio ${c.got})`)].filter(Boolean).join('\n') || `${s.status} ${s.statusText}`
  const count = (l: typeof rows, state: SuiteStep['state']) => l.filter((r) => r.step.state === state).length
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${[...groups].map(([g, l]) => `  <testsuite name="${xml(g)}" tests="${l.length}" failures="${count(l, 'failed')}" skipped="${count(l, 'skipped')}" time="${(l.reduce((n, r) => n + r.step.ms, 0) / 1000).toFixed(3)}">\n${l.map(({ step, name }) => {
    const inner = step.state === 'failed' ? `<failure message="${xml(why(step).split('\n')[0])}">${xml(why(step))}</failure>` : step.state === 'skipped' ? '<skipped/>' : ''
    return `    <testcase classname="${xml(g)}" name="${xml(name)}" time="${(step.ms / 1000).toFixed(3)}">${inner}</testcase>`
  }).join('\n')}\n  </testsuite>`).join('\n')}\n</testsuites>\n`
}

export async function main(argv: string[], out: (line: string) => void = console.log): Promise<number> {
  let a
  try {
    a = parseArgs({
      args: argv, allowPositionals: true,
      options: { env: { type: 'string', short: 'e' }, var: { type: 'string', multiple: true }, collection: { type: 'string', short: 'c', multiple: true }, folder: { type: 'string', short: 'f' }, bail: { type: 'boolean' }, delay: { type: 'string' }, junit: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    })
  } catch (e) {
    throw new Usage(e.message)
  }
  const { values: o, positionals: [command, dir = '.'] } = a
  if (o.help || !command) { out(HELP); return o.help ? 0 : 2 }
  if (command !== 'run') throw new Usage(`Comando desconhecido: ${command}`)
  if (!fs.existsSync(path.join(dir, 'flint.yml'))) throw new Usage(`Não achei flint.yml em ${path.resolve(dir)}`)
  const delayMs = Number(o.delay || 0)
  if (!(delayMs >= 0)) throw new Usage('--delay precisa ser um número')

  const doc = fromFiles(readDir(dir))
  const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase()
  const env = o.env === undefined ? (doc.environments.length === 1 ? doc.environments[0] : null) : doc.environments.find((e) => same(e.name, o.env!))
  if (env === undefined) throw new Usage(`Ambiente "${o.env}" não encontrado. Há: ${doc.environments.map((e) => e.name).join(', ') || 'nenhum'}`)
  const given = (o.var || []).map((v): Variable => {
    const i = v.indexOf('=')
    if (i < 1) throw new Usage(`--var precisa ser nome=valor: ${v}`)
    return { name: v.slice(0, i), value: v.slice(i + 1) }
  })
  // FLINT_VAR_API_KEY fills {{apiKey}}-like names only when they match letter by letter: api_key, API.KEY…
  const outer = Object.entries(process.env).filter(([k, v]) => k.startsWith('FLINT_VAR_') && v !== undefined).map(([k, v]) => [k.slice(10).toUpperCase(), v!] as const)
  const known = new Set([...(env?.vars || []).map((v) => v.name), ...[...JSON.stringify([doc.requests, doc.collections]).matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1])])
  const fromEnv = [...known].flatMap((name): Variable[] => { const hit = outer.find(([k]) => k === name.toUpperCase().replace(/[^A-Z0-9]/g, '_')); return hit ? [{ name, value: hit[1] }] : [] })
  const store = new Memory(doc, [...(env?.vars || []), ...fromEnv, ...given])

  for (const n of o.collection || []) if (!doc.collections.some((c) => same(c.name, n))) throw new Usage(`Collection "${n}" não encontrada. Há: ${doc.collections.map((c) => c.name).join(', ')}`)
  const chosen = doc.collections.filter((c) => !o.collection || o.collection.some((n) => same(c.name, n))).sort((x, y) => x.name.localeCompare(y.name))
  const requests = chosen.flatMap((c) => inOrder(doc.requests, c.id, (o.folder || '').replace(/^\/+|\/+$/g, '')))
  if (!requests.length) throw new Usage('Nenhuma requisição para rodar')

  const color = process.stdout.isTTY && !process.env.NO_COLOR
  const paint = (n: number, s: string) => (color ? `\x1b[${n}m${s}\x1b[0m` : s)
  const where = (r: Req) => [store.collection(r.collection)!.name, r.folder].filter(Boolean).join('/')
  const rows: { step: SuiteStep; group: string; name: string }[] = []
  let group = ''
  const steps = await runSuite(new Runner(store), requests, {
    source: 'CLI', bail: o.bail, delayMs,
    onStep: (s, r) => {
      if (where(r) !== group) out(paint(1, `\n${(group = where(r))}`))
      out(`  ${s.state === 'ok' ? paint(32, '✓') : s.state === 'failed' ? paint(31, '✗') : '-'} ${r.name} ${paint(2, s.state === 'skipped' ? `(${s.error})` : `${s.status ?? 'sem resposta'} · ${s.ms} ms`)}`)
      if (s.state === 'failed' && s.error) out(`      ${s.error}`)
      for (const c of s.checks) if (!c.ok) out(`      ${paint(31, '✗')} ${c.label} ${paint(2, `(veio ${c.got})`)}`)
      rows.push({ step: s, group: where(r), name: r.name })
    },
  })
  const n = (state: SuiteStep['state']) => steps.filter((s) => s.state === state).length
  const checks = steps.flatMap((s) => s.checks)
  out(`\n${n('ok')} passaram, ${n('failed')} falharam${n('skipped') ? `, ${n('skipped')} puladas` : ''}${requests.length > steps.length ? `, ${requests.length - steps.length} não rodaram` : ''} · ${checks.filter((c) => c.ok).length} de ${checks.length} testes`)
  if (o.junit) fs.writeFileSync(o.junit, junit(rows))
  return n('failed') ? 1 : 0
}

export async function cli(): Promise<void> {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof Usage ? `${e.message}\nVeja: flint-cli --help` : e.message)
    process.exitCode = 2
  }
}
