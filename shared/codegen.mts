// The request as code, with its variables filled in, ready to run.
import type { Sent } from './bridge.mts'
import { toCurl } from './importers.mts'

export const LANGS = [{ id: 'curl', label: 'cURL' }, { id: 'js', label: 'JavaScript (fetch)' }, { id: 'python', label: 'Python (requests)' }, { id: 'go', label: 'Go' }] as const
export type CodeLang = (typeof LANGS)[number]['id']

const q = (s: string): string => JSON.stringify(s).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
const base = (p: string): string => p.split(/[\\/]/).pop() || p
/** Multipart sets its own content type, with the boundary. */
const headersOf = (s: Sent): [string, string][] => (s.fields ? s.headers.filter(([k]) => k.toLowerCase() !== 'content-type') : s.headers)
/** Same name twice: one line, as HTTP allows. */
const merged = (l: [string, string][]): [string, string][] => {
  const out = new Map<string, [string, string]>()
  for (const [k, v] of l) { const had = out.get(k.toLowerCase()); if (had) had[1] += `, ${v}`; else out.set(k.toLowerCase(), [k, v]) }
  return [...out.values()]
}

function js(s: Sent): string {
  const files = s.fields?.some((f) => f.file)
  const heads = merged(headersOf(s))
  const opts = [
    s.method !== 'GET' && `  method: ${q(s.method)},`,
    heads.length && `  headers: {\n${heads.map(([k, v]) => `    ${q(k)}: ${q(v)},`).join('\n')}\n  },`,
    s.fields ? '  body: form,' : s.body && `  body: ${q(s.body)},`,
  ].filter(Boolean)
  return [
    files && "import { openAsBlob } from 'node:fs'\n",
    s.fields && ['const form = new FormData()', ...s.fields.map((f) => (f.file ? `form.append(${q(f.key)}, await openAsBlob(${q(f.value)}), ${q(base(f.value))})` : `form.append(${q(f.key)}, ${q(f.value)})`)), ''].join('\n'),
    `const res = await fetch(${q(s.url)}${opts.length ? `, {\n${opts.join('\n')}\n}` : ''})`,
    'console.log(res.status, await res.text())',
  ].filter(Boolean).join('\n') + '\n'
}
function python(s: Sent): string {
  const heads = merged(headersOf(s))
  // Every field goes in "files", so the body is multipart even without a file.
  const args = [
    `    ${q(s.method)},`, `    ${q(s.url)},`,
    heads.length && `    headers={\n${heads.map(([k, v]) => `        ${q(k)}: ${q(v)},`).join('\n')}\n    },`,
    s.fields ? `    files=[\n${s.fields.map((f) => (f.file ? `        (${q(f.key)}, (${q(base(f.value))}, open(${q(f.value)}, "rb"))),` : `        (${q(f.key)}, (None, ${q(f.value)})),`)).join('\n')}\n    ],` : s.body && `    data=${q(s.body)}.encode(),`,
  ].filter(Boolean)
  return `import requests\n\nres = requests.request(\n${args.join('\n')}\n)\nprint(res.status_code, res.text)\n`
}
function go(s: Sent): string {
  const files = s.fields?.some((f) => f.file)
  const imports = ['fmt', 'io', 'net/http', ...(s.fields ? ['bytes', 'mime/multipart'] : s.body ? ['strings'] : []), ...(files ? ['os'] : [])].sort()
  const check = '\tif err != nil {\n\t\tpanic(err)\n\t}'
  const form = s.fields && [
    '\tvar body bytes.Buffer', '\tform := multipart.NewWriter(&body)',
    ...s.fields.map((f) => (f.file ? `\tif file, err := os.Open(${q(f.value)}); err != nil {\n\t\tpanic(err)\n\t} else {\n\t\tpart, _ := form.CreateFormFile(${q(f.key)}, ${q(base(f.value))})\n\t\tio.Copy(part, file)\n\t\tfile.Close()\n\t}` : `\tform.WriteField(${q(f.key)}, ${q(f.value)})`)),
    '\tform.Close()\n',
  ].join('\n')
  return [
    `package main\n\nimport (\n${imports.map((i) => `\t"${i}"`).join('\n')}\n)\n\nfunc main() {`,
    form,
    `\treq, err := http.NewRequest(${q(s.method)}, ${q(s.url)}, ${s.fields ? '&body' : s.body ? `strings.NewReader(${q(s.body)})` : 'nil'})`, check,
    ...headersOf(s).map(([k, v]) => `\treq.Header.Add(${q(k)}, ${q(v)})`),
    s.fields && '\treq.Header.Set("Content-Type", form.FormDataContentType())',
    '\tres, err := http.DefaultClient.Do(req)', check, '\tdefer res.Body.Close()', '\ttext, _ := io.ReadAll(res.Body)', '\tfmt.Println(res.StatusCode, string(text))', '}',
  ].filter(Boolean).join('\n') + '\n'
}
export const toCode = (s: Sent, lang: CodeLang): string => ({ curl: toCurl, js, python, go })[lang](s)
