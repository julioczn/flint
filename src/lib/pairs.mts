// What typing completes in JSON and XML bodies. Works on the text rather than on
// the syntax tree: {{variables}} are not valid JSON and would confuse it.
import { EditorView, keymap } from '@codemirror/view'
import { EditorState, Prec } from '@codemirror/state'
import type { Extension, TransactionSpec } from '@codemirror/state'

export type PairLang = 'json' | 'xml'
const insert = (at: number, text: string, cursor: number): TransactionSpec => ({ changes: { from: at, insert: text }, selection: { anchor: at + cursor }, userEvent: 'input.type', scrollIntoView: true })
const jump = (to: number): TransactionSpec => ({ selection: { anchor: to }, userEvent: 'select', scrollIntoView: true })
const NOTHING: TransactionSpec = {}

/** Where the end of `s` is, in JSON. */
function jsonAt(s: string): { inString: boolean; key: boolean; last: string } {
  const open: string[] = []
  let last = '' // last character that counts, outside strings ('"' = a string ended)
  let inString = false
  let key = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') { inString = false; last = '"' }
      continue
    }
    if (/\s/.test(c)) continue
    if (c === '"') {
      inString = true
      key = open[open.length - 1] === '{' && (last === '{' || last === ',')
      continue
    }
    const v = c === '{' && /^\{\{\s*[$\w.-]+\s*\}\}/.exec(s.slice(i, i + 200))
    if (v) { i += v[0].length - 1; last = 'v'; continue }
    if (c === '{' || c === '[') open.push(c)
    else if (c === '}' || c === ']') open.pop()
    last = c
  }
  return { inString, key: inString ? key : open[open.length - 1] === '{' && (last === '{' || last === ','), last }
}

function json(doc: string, pos: number, text: string): TransactionSpec | null {
  if (text !== '"' && text !== ':' && text !== ' ') return null
  const before = doc.slice(0, pos)
  const after = doc.slice(pos)
  if (text === ' ' && !before.endsWith('": ')) return null
  const at = jsonAt(before)
  if (text === '"') {
    if (at.inString) {
      if (after[0] !== '"' || /(^|[^\\])(\\\\)*\\$/.test(before)) return null
      return jump(pos + (at.key && after.startsWith('": ') ? 3 : 1))
    }
    // A new key: "": with the cursor inside.
    return at.key && /^[ \t]*(\r?\n|[}\],]|$)/.test(after) ? insert(pos, '"": ', 1) : null
  }
  if (at.inString) return null
  // The colon (and its space) are already there: typing them again changes nothing.
  if (before.endsWith('": ')) return NOTHING
  if (text === ':' && at.last === '"') return after.startsWith(': ') ? jump(pos + 2) : after[0] === ':' ? jump(pos + 1) : insert(pos, ': ', 2)
  return null
}

function xml(doc: string, pos: number, text: string): TransactionSpec | null {
  const before = doc.slice(0, pos)
  const next = doc[pos] || ''
  const lt = before.lastIndexOf('<')
  const tag = lt >= 0 && !/^<[^"'>]*(("[^"]*"|'[^']*')[^"'>]*)*>/.test(before.slice(lt)) ? before.slice(lt) : null // inside <…
  const inValue = tag !== null && /^[^"']*(("[^"]*"|'[^']*')[^"']*)*"[^"]*$/.test(tag)
  if (text === '<') return tag === null && /^(\s|<|$)/.test(next) ? insert(pos, '<>', 1) : null
  if (tag === null) return null
  // Closing by hand a tag that was closed automatically: go past it.
  const closed = text === '/' && tag === '<' && /^>?(<\/[^<>]+>)/.exec(doc.slice(pos))
  if (closed) return { changes: { from: lt, to: pos + closed[0].length - closed[1].length }, selection: { anchor: lt + closed[1].length }, userEvent: 'input.type', scrollIntoView: true }
  if (text === '=' && !inValue && /\s[\w:.-]+$/.test(tag) && !/["'=]/.test(next)) return insert(pos, '=""', 2)
  if (text === '"') {
    if (inValue) return next !== '"' ? null : tag.endsWith('="') ? NOTHING : jump(pos + 1)
    return tag.endsWith('=') ? insert(pos, '""', 1) : null
  }
  // </a|> and <br/|>: the > is already there. Opening tags get their closing one from lang-xml.
  if (text === '>' && next === '>' && !inValue && (tag.startsWith('</') || /[/?-]$/.test(tag))) return jump(pos + 1)
  return null
}

/** The change typing `text` makes, or null for the editor's usual one. */
export function typed(lang: PairLang, state: EditorState, text: string): TransactionSpec | null {
  const { main, ranges } = state.selection
  if (ranges.length > 1 || !main.empty || text.length !== 1) return null
  return (lang === 'json' ? json : xml)(state.doc.toString(), main.head, text)
}
/** Backspace right after an automatic pair takes all of it back. */
export function erased(lang: PairLang, state: EditorState): TransactionSpec | null {
  const { main } = state.selection
  if (!main.empty || !main.head) return null
  const at = main.head
  const near = state.sliceDoc(at - 1, at + 3)
  const n = lang === 'json' ? (near === '"": ' ? 4 : 0) : near.startsWith('<>') || (near.startsWith('""') && state.sliceDoc(at - 2, at - 1) === '=') ? 2 : 0
  return n ? { changes: { from: at - 1, to: at - 1 + n }, userEvent: 'delete.backward' } : null
}
/** Tab leaves the string (or attribute) being typed. */
export function tabbed(lang: PairLang, state: EditorState): TransactionSpec | null {
  const { main } = state.selection
  if (!main.empty || state.sliceDoc(main.head, main.head + 1) !== '"') return null
  const doc = state.doc.toString()
  if (lang === 'json') return jsonAt(doc.slice(0, main.head)).inString ? json(doc, main.head, '"') : null
  const r = xml(doc, main.head, '"')
  return r === NOTHING ? jump(main.head + 1) : r
}

export function pairs(lang: PairLang): Extension {
  const run = (f: (l: PairLang, s: EditorState) => TransactionSpec | null) => (v: EditorView) => {
    const tr = f(lang, v.state)
    if (tr) v.dispatch(tr)
    return !!tr
  }
  return [
    Prec.highest(EditorView.inputHandler.of((view, from, to, text) => {
      if (view.composing || view.state.readOnly || from !== to || from !== view.state.selection.main.head) return false
      const tr = typed(lang, view.state, text)
      if (!tr) return false
      if (tr !== NOTHING) view.dispatch(tr)
      return true
    })),
    Prec.high(keymap.of([{ key: 'Backspace', run: run(erased) }, { key: 'Tab', run: run(tabbed) }])),
    // XML quotes only pair up in attributes, which is handled above.
    ...(lang === 'xml' ? [Prec.highest(EditorState.languageData.of(() => [{ closeBrackets: { brackets: [] } }]))] : []),
  ]
}
