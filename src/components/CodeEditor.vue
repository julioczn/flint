<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from '@codemirror/view'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { json } from '@codemirror/lang-json'
import { xml } from '@codemirror/lang-xml'
import { graphql } from 'cm6-graphql'
import { buildSchema } from 'graphql'
import { completeVars, editorTheme, highlight, variables, varsChanged } from '../lib/editor'
import { pairs } from '../lib/pairs.mts'
import { send, vars } from '../lib/store'

export type Lang = 'json' | 'xml' | 'graphql' | 'text'
const props = defineProps<{ modelValue: string; lang?: Lang; readOnly?: boolean; schema?: string; placeholder?: string; wrap?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const host = ref<HTMLElement | null>(null)
let view: EditorView | undefined
const lang = new Compartment()
const wrap = new Compartment()

function language(): Extension {
  if (props.lang === 'json') return [json(), pairs('json')]
  if (props.lang === 'xml') return [xml(), pairs('xml')]
  if (props.lang === 'graphql') {
    try {
      return graphql(props.schema ? buildSchema(props.schema, { assumeValid: true }) : undefined)
    } catch {
      return graphql()
    }
  }
  return []
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        lineNumbers(), foldGutter({ openText: '⌄', closedText: '›' }), history(), drawSelection(), bracketMatching(), highlightSelectionMatches(), highlight,
        lang.of(language()), wrap.of(props.wrap ? EditorView.lineWrapping : []), editorTheme,
        ...(props.readOnly
          ? [EditorState.readOnly.of(true)]
          : [
              highlightActiveLine(), highlightActiveLineGutter(), indentOnInput(), closeBrackets(), variables,
              autocompletion(), EditorState.languageData.of(() => [{ autocomplete: completeVars }]),
              Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => (send(), true) }])),
              ...(props.placeholder ? [placeholder(props.placeholder)] : []),
            ]),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => { if (u.docChanged && !props.readOnly) emit('update:modelValue', u.state.doc.toString()) }),
      ],
    }),
  })
})
watch(() => [props.lang, props.schema], () => view?.dispatch({ effects: lang.reconfigure(language()) }))
watch(() => props.wrap, (on) => view?.dispatch({ effects: wrap.reconfigure(on ? EditorView.lineWrapping : []) }))
watch(vars, () => { if (!props.readOnly) view?.dispatch({ effects: varsChanged.of(null) }) }, { deep: true })
watch(() => props.modelValue, (v) => {
  if (view && v !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } })
})
onBeforeUnmount(() => view?.destroy())
</script>

<template><div ref="host" class="editor" /></template>

<style scoped>
.editor { height: 100%; min-height: 0; overflow: hidden; user-select: text; }
</style>
