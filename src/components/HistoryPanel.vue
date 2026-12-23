<script setup lang="ts">
import { call, openRequest, store, t } from '../lib/store'
import { KINDS } from '../../shared/model.mts'
import type { HistoryEntry } from '../../shared/bridge.mts'
import Icon from './Icon.vue'

const exists = (e: HistoryEntry) => store.doc.requests.some((r) => r.id === e.requestId)
const when = (at: number) => {
  const d = new Date(at)
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}
async function clear() {
  await call('history.clear')
  store.history = []
}
</script>

<template>
  <div class="hp">
    <div class="head"><span class="label">{{ t('Histórico') }}</span><button v-if="store.history.length" class="btn ghost icon sm" :title="t('Limpar histórico')" @click="clear"><Icon name="trash" :size="13" /></button></div>
    <div class="list">
      <button v-for="e in store.history" :key="e.id" class="it" :disabled="!exists(e)" :title="exists(e) ? e.url : t('Não está salva')" @click="openRequest(e.requestId, { result: e.id })">
        <span class="top"><b>{{ e.kind === 'http' ? e.method : KINDS.find((k) => k.id === e.kind)?.label }}</b><span class="name">{{ e.name || e.url }}</span><span class="st" :class="{ bad: !e.ok }">{{ e.status ?? t('erro') }}</span></span>
        <span class="sub">{{ when(e.at) }} · {{ e.ms }} ms<template v-if="e.source !== t('Você')"> · {{ e.source }}</template></span>
      </button>
      <div v-if="!store.history.length" class="none">{{ t('O que você enviar aparece aqui') }}</div>
    </div>
  </div>
</template>

<style scoped>
.hp { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.head { display: flex; align-items: center; height: 40px; padding: 0 8px 0 14px; }
.label { flex: 1; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-2); }
.list { flex: 1; overflow: auto; padding: 0 6px 12px; }
.it { display: block; width: 100%; padding: 6px 8px; border: 0; border-radius: 6px; background: transparent; color: var(--fg-2); text-align: left; cursor: pointer; }
.it:hover:enabled { background: var(--sel); color: var(--fg); }
.it:disabled { opacity: 0.55; cursor: default; }
.top { display: flex; align-items: center; gap: 8px; }
.top b { font: 700 10px var(--mono); color: var(--fg-3); }
.name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st { font: 600 11px var(--mono); color: var(--fg-3); }
.st.bad { padding: 0 5px; border-radius: 4px; background: var(--fg); color: var(--accent-fg); }
.sub { color: var(--fg-4); font-size: 11.5px; }
.none { padding: 20px; text-align: center; color: var(--fg-4); }
</style>
