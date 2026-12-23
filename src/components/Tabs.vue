<script setup lang="ts">
// The parts of the open request (or response), one at a time.
export interface TabItem { id: string; label: string; note?: string; /** Shown instead of the label, and always in sight at the end. */ icon?: string }
import Icon from './Icon.vue'
const props = defineProps<{ tabs: TabItem[]; modelValue: string; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [id: string] }>()

function onKey(e: KeyboardEvent) {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  const i = (props.tabs.findIndex((x) => x.id === props.modelValue) + step + props.tabs.length) % props.tabs.length
  emit('update:modelValue', props.tabs[i].id)
  ;((e.currentTarget as HTMLElement).children[i] as HTMLElement).focus()
}
</script>

<template>
  <div class="tabs" role="tablist" :aria-label="label" @keydown="onKey">
    <button v-for="x in tabs" :key="x.id" class="tab" role="tab" :class="{ on: x.id === modelValue, pin: x.icon }" :title="x.icon && x.label" :aria-label="x.icon && x.label" :aria-selected="x.id === modelValue" :tabindex="x.id === modelValue ? 0 : -1" @click="emit('update:modelValue', x.id)">
      <Icon v-if="x.icon" :name="x.icon" :size="14" /><template v-else>{{ x.label }}</template><span v-if="x.note" class="note">{{ x.note }}</span>
    </button>
  </div>
</template>

<style scoped>
.tabs { display: flex; flex: none; height: 36px; padding: 0 8px; border-bottom: 1px solid var(--line); overflow: auto hidden; scrollbar-width: none; }
.tabs::-webkit-scrollbar { display: none; }
.tab { position: relative; display: flex; align-items: center; gap: 5px; flex: none; padding: 0 7px; border: 0; background: transparent; color: var(--fg-3); font-size: 12.5px; white-space: nowrap; cursor: pointer; outline: 0; }
.tab:hover, .tab:focus-visible { color: var(--fg); }
.tab:focus-visible { background: var(--sel); }
.tab.on { color: var(--fg); font-weight: 600; }
.tab.on::after { content: ''; position: absolute; left: 7px; right: 7px; bottom: 0; height: 2px; border-radius: 2px 2px 0 0; background: var(--fg); }
.pin { position: sticky; right: -8px; margin-left: auto; padding: 0 10px; background: var(--surface-2); }
.note { color: var(--fg-4); font: 11px var(--mono); }
</style>
