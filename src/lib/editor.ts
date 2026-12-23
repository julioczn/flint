// CodeMirror pieces shared by the text editors and the one-line inputs: the
// gray theme and {{variables}} (marked, completed, explained on hover).
import { Decoration, EditorView, MatchDecorator, ViewPlugin, hoverTooltip } from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { StateEffect } from '@codemirror/state'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { tags } from '@lezer/highlight'
import { DYNAMIC_NAMES, VAR } from '../../shared/model.mts'
import { t } from '../../shared/i18n.mts'
import { vars } from './store'

export const varsChanged = StateEffect.define<null>()
const known = (name: string) => DYNAMIC_NAMES.includes(name) || vars.value.some((v) => v.name === name && !(v.secret && !v.value))

const matcher = new MatchDecorator({
  regexp: new RegExp(VAR.source, 'g'),
  decoration: (m) => Decoration.mark({ class: known(m[1]) ? 'cm-var' : 'cm-var cm-var-missing' }),
})
const marks = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(v: EditorView) { this.decorations = matcher.createDeco(v) }
  update(u: ViewUpdate) {
    this.decorations = u.transactions.some((tr) => tr.effects.some((e) => e.is(varsChanged))) ? matcher.createDeco(u.view) : matcher.updateDeco(u, this.decorations)
  }
}, { decorations: (v) => v.decorations })

const hover = hoverTooltip((view, pos) => {
  const line = view.state.doc.lineAt(pos)
  for (const m of line.text.matchAll(VAR)) {
    const from = line.from + m.index
    if (pos < from || pos > from + m[0].length) continue
    const v = vars.value.find((x) => x.name === m[1])
    const dom = document.createElement('div')
    dom.className = 'var-tip'
    dom.textContent = DYNAMIC_NAMES.includes(m[1]) ? t('gerado a cada envio') : !v ? t('não existe no ambiente ativo') : !v.value ? t('sem valor') : v.secret ? t('segredo (só neste computador)') : v.value
    return { pos: from, end: from + m[0].length, above: true, create: () => ({ dom }) }
  }
  return null
}, { hoverTime: 250 })
export const variables = [marks, hover]

export function completeVars(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/\{\{\s*[$\w.-]*/)
  if (!m) return null
  const close = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === '}}' ? 2 : 0
  const item = (label: string, detail: string) => ({ label, detail, type: 'variable', apply: (v: EditorView, _c: unknown, from: number, to: number) => {
    v.dispatch({ changes: { from, to: to + close, insert: label + '}}' }, selection: { anchor: from + label.length + 2 } })
  } })
  return {
    from: m.from + /^\{\{\s*/.exec(m.text)![0].length,
    options: [...vars.value.map((v) => item(v.name, v.secret ? '••••' : v.value.slice(0, 40))), ...DYNAMIC_NAMES.map((n) => item(n, t('gerado')))],
    validFor: /^[$\w.-]*$/,
  }
}

export const highlight = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.keyword, color: '#ffffff', fontWeight: '600' },
  { tag: [tags.propertyName, tags.attributeName, tags.tagName], color: '#ececec' },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue], color: '#9e9e9e' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#d4d4d4', fontWeight: '600' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#5e5e5e', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation, tags.bracket, tags.separator, tags.angleBracket], color: '#7c7c7c' },
  { tag: [tags.typeName, tags.definition(tags.variableName)], color: '#c8c8c8', fontStyle: 'italic' },
]))

const popup = {
  '.cm-tooltip': { backgroundColor: 'var(--surface-4)', border: '1px solid var(--line-3)', borderRadius: '6px', color: 'var(--fg)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', fontSize: '12px', maxHeight: '240px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 10px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--surface-6)', color: '#fff' },
  '.cm-completionIcon': { display: 'none' },
  '.cm-completionDetail': { color: 'var(--fg-3)', fontStyle: 'normal', marginLeft: '14px' },
  '.cm-completionMatchedText': { textDecoration: 'none', color: '#fff', fontWeight: '700' },
  '.var-tip': { padding: '4px 9px', maxWidth: '420px', font: '12px var(--mono)', wordBreak: 'break-all' },
  '.cm-var': { color: '#fff', backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: '3px', fontWeight: '600' },
  '.cm-var *': { color: '#fff' },
  '.cm-var-missing': { backgroundColor: 'transparent', textDecoration: 'underline dashed', textUnderlineOffset: '3px', color: '#b3b3b3' },
  '.cm-var-missing *': { color: '#b3b3b3' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgba(255,255,255,0.18) !important' },
}
export const editorTheme = EditorView.theme({
  ...popup,
  '&': { height: '100%', color: '#d9d9d9', fontSize: '12.5px', backgroundColor: 'transparent' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: '#fff', padding: '8px 0' },
  '.cm-cursor': { borderLeftColor: '#fff', borderLeftWidth: '2px' },
  '.cm-gutters': { backgroundColor: 'transparent', color: '#4d4d4d', border: 'none', paddingLeft: '4px' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#a0a0a0' },
  '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.025)' },
  '.cm-selectionMatch': { backgroundColor: 'rgba(255,255,255,0.07)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'rgba(255,255,255,0.14)', outline: '1px solid #555' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--surface-5)', border: 'none', color: 'var(--fg-3)', padding: '0 6px' },
  '.cm-foldGutter .cm-gutterElement': { color: '#5c5c5c', cursor: 'pointer' },
  '.cm-placeholder': { color: 'var(--fg-4)' },
  '.cm-panels': { backgroundColor: 'var(--surface-3)', color: 'var(--fg-2)', borderColor: 'var(--line-2)' },
  '.cm-panels input, .cm-panels button': { background: 'var(--surface-2)', border: '1px solid var(--line-3)', borderRadius: '4px', color: 'var(--fg)', backgroundImage: 'none' },
  '.cm-searchMatch': { backgroundColor: 'rgba(255,255,255,0.18)' },
  '.cm-searchMatch-selected': { backgroundColor: 'rgba(255,255,255,0.4)' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy #b3b3b3', textUnderlineOffset: '3px' },
  '.cm-diagnostic': { borderLeft: '3px solid var(--fg)', fontFamily: 'var(--font)', fontSize: '12px' },
}, { dark: true })
export const inputTheme = EditorView.theme({
  ...popup,
  '&': { width: '100%', color: 'var(--fg)', fontSize: '12.5px', backgroundColor: 'transparent' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '20px', overflow: 'auto hidden', scrollbarWidth: 'none' },
  '.cm-content': { caretColor: '#fff', padding: '0' },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--fg-4)' },
}, { dark: true })
