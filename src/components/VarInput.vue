<script setup lang="ts">
// One-line input that knows {{variables}}.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorView, drawSelection, keymap, placeholder } from '@codemirror/view'
import { EditorState, Prec } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { acceptCompletion, autocompletion, completionKeymap, completionStatus } from '@codemirror/autocomplete'
import { completeVars, inputTheme, variables, varsChanged } from '../lib/editor'
import { send, vars } from '../lib/store'

const props = defineProps<{ modelValue: string; placeholder?: string; label?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; /** Return true to take the text. */ paste: [text: string, done: () => void]; blur: [] }>()
const host = ref<HTMLElement | null>(null)
let view: EditorView | undefined

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        // A single line: line breaks that arrive (paste) are dropped.
        EditorState.transactionFilter.of((tr) => (tr.docChanged && tr.newDoc.lines > 1 ? [{ changes: { from: 0, to: tr.startState.doc.length, insert: tr.newDoc.toString().replace(/\s*\n\s*/g, '') }, selection: { anchor: tr.newDoc.toString().replace(/\s*\n\s*/g, '').length } }] : tr)),
        Prec.highest(keymap.of([
          { key: 'Mod-Enter', run: () => (send(), true) },
          { key: 'Enter', run: (v) => (completionStatus(v.state) === 'active' ? acceptCompletion(v) : (host.value?.closest('[data-enter-sends]') && send(), true)) },
        ])),
        EditorView.domEventHandlers({
          paste(e) {
            let taken = false
            emit('paste', e.clipboardData?.getData('text/plain') || '', () => { taken = true })
            if (taken) e.preventDefault()
            return taken
          },
          blur: () => emit('blur'),
        }),
        EditorView.contentAttributes.of({ 'aria-label': props.label || props.placeholder || '' }),
        history(), drawSelection(), variables, inputTheme,
        autocompletion({ override: [completeVars] }),
        ...(props.placeholder ? [placeholder(props.placeholder)] : []),
        keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((u) => { if (u.docChanged) emit('update:modelValue', u.state.doc.toString()) }),
      ],
    }),
  })
})
watch(vars, () => view?.dispatch({ effects: varsChanged.of(null) }), { deep: true })
watch(() => props.modelValue, (v) => {
  if (view && v !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } })
})
onBeforeUnmount(() => view?.destroy())
defineExpose({ focus: () => view?.focus() })
</script>

<template><div ref="host" class="vi" /></template>

<style scoped>
.vi { display: flex; align-items: center; flex: 1; min-width: 0; user-select: text; }
.vi :deep(.cm-scroller::-webkit-scrollbar) { display: none; }
</style>
