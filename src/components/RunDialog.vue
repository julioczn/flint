<script setup lang="ts">
// Sends a collection or folder from top to bottom and shows what passed.
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import type { SuiteStep } from '../../shared/bridge.mts'
import { inOrder } from '../../shared/model.mts'
import { attempt, bridge, call, flush, openRequest, store, t } from '../lib/store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const props = defineProps<{ collection: string; folder: string }>()
const name = computed(() => [store.doc.collections.find((c) => c.id === props.collection)?.name, props.folder].filter(Boolean).join(' / '))
const list = computed(() => inOrder(store.doc.requests, props.collection, props.folder))
const steps = reactive<Record<string, SuiteStep>>({})
const now = ref('')
const runId = ref('')
const bail = ref(false)
const count = (state: SuiteStep['state']) => Object.values(steps).filter((s) => s.state === state).length
const checks = computed(() => Object.values(steps).flatMap((s) => s.checks))
const summary = computed(() => [
  t('{n} passou|{n} passaram', { n: count('ok') }), t('{n} falhou|{n} falharam', { n: count('failed') }),
  count('skipped') && t('{n} pulada|{n} puladas', { n: count('skipped') }),
  checks.value.length && t('{ok} de {n} teste|{ok} de {n} testes', { ok: checks.value.filter((c) => c.ok).length, n: checks.value.length }),
].filter(Boolean).join(' · '))

const off = bridge.on('suite', (e: { runId: string; id: string; step?: SuiteStep }) => {
  if (e.runId !== runId.value) return
  now.value = e.step ? '' : e.id
  if (e.step) steps[e.id] = e.step
}) as unknown
async function run() {
  await flush()
  for (const k of Object.keys(steps)) delete steps[k]
  runId.value = crypto.randomUUID()
  const all = await attempt(call<SuiteStep[]>('suite.run', { runId: runId.value, collection: props.collection, folder: props.folder, bail: bail.value }))
  for (const s of all || []) steps[s.id] = s
  runId.value = ''
  now.value = ''
}
const stop = () => call('cancel', runId.value)
onBeforeUnmount(() => { if (runId.value) stop(); if (typeof off === 'function') off() })
function open(id: string) {
  store.dialog = null
  openRequest(id)
}
const icon = (s?: SuiteStep) => (!s ? '' : s.state === 'ok' ? 'check' : s.state === 'failed' ? 'close' : 'right')
</script>

<template>
  <Modal :title="t('Rodar {name}', { name })" :subtitle="t('Uma requisição por vez, na ordem da lista. O que uma captura serve para as próximas.')" width="680px" @close="store.dialog = null">
    <div class="list">
      <div v-for="r in list" :key="r.id" class="item" :class="steps[r.id]?.state">
        <button class="line" :title="t('Abrir')" @click="open(r.id)">
          <span class="st"><span v-if="now === r.id" class="spin" /><Icon v-else-if="steps[r.id]" :name="icon(steps[r.id])" :size="13" /></span>
          <span class="nm"><i v-if="r.folder !== folder">{{ r.folder.slice(folder ? folder.length + 1 : 0) }} / </i>{{ r.name || r.url }}</span>
          <span v-if="steps[r.id]" class="meta">{{ steps[r.id].state === 'skipped' ? t('pulada') : `${steps[r.id].status ?? t('sem resposta')} · ${steps[r.id].ms} ms` }}</span>
        </button>
        <template v-if="steps[r.id]">
          <div v-if="steps[r.id].error" class="why">{{ steps[r.id].error }}</div>
          <div v-for="(c, i) in steps[r.id].checks.filter((x) => !x.ok)" :key="i" class="why"><b>{{ c.label }}</b> {{ t('veio {got}', { got: c.got }) }}</div>
        </template>
      </div>
      <div v-if="!list.length" class="none">{{ t('Nenhuma requisição aqui') }}</div>
    </div>
    <template #foot>
      <span v-if="Object.keys(steps).length" class="sum grow">{{ summary }}</span>
      <label v-else class="check grow"><input v-model="bail" type="checkbox" /> {{ t('Parar na primeira falha') }}</label>
      <button v-if="runId" class="btn" @click="stop"><Icon name="stop" :size="13" /> {{ t('Parar') }}</button>
      <button v-else class="btn primary" :disabled="!list.length" @click="run"><Icon name="play" :size="12" /> {{ Object.keys(steps).length ? t('Rodar de novo') : t('Rodar') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.list { min-height: 120px; max-height: 56vh; overflow: auto; border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.item + .item { border-top: 1px solid var(--line); }
.line { display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; padding: 0 12px 0 10px; border: 0; background: transparent; color: var(--fg-2); text-align: left; cursor: pointer; }
.line:hover, .line:focus-visible { background: var(--sel); outline: 0; }
.st { flex: none; display: grid; place-items: center; width: 16px; }
.nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nm i { color: var(--fg-4); font-style: normal; }
.failed .line { color: var(--fg); font-weight: 600; }
.skipped { opacity: 0.55; }
.meta { flex: none; color: var(--fg-3); font: 11.5px var(--mono); }
.why { padding: 0 12px 7px 34px; color: var(--fg-3); font-size: 12px; user-select: text; word-break: break-word; }
.why b { color: var(--fg); font-weight: 600; }
.sum { color: var(--fg-2); font-size: 12px; }
.none { padding: 30px; text-align: center; color: var(--fg-4); }
.spin { width: 11px; height: 11px; border: 1.5px solid var(--fg-4); border-top-color: var(--fg); border-radius: 50%; animation: spin 0.7s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
