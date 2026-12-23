<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { formatJson } from '../../shared/model.mts'
import { query } from '../../shared/query.mts'
import { ask } from '../lib/ai'
import { attempt, call, copy, mod, store, t, toast, wsOf } from '../lib/store'
import CodeEditor from './CodeEditor.vue'
import type { Lang } from './CodeEditor.vue'
import Icon from './Icon.vue'
import Tabs from './Tabs.vue'

const r = computed(() => store.req!)
const res = computed(() => (store.result?.requestId === r.value.id ? store.result : null))
const running = computed(() => (store.running?.requestId === r.value.id ? store.running : null))
const tab = ref('body')
const raw = ref(false)
const wrap = ref(true)

const lang = computed<Lang>(() => {
  const x = res.value
  if (!x) return 'text'
  if (/json/i.test(x.contentType) || (/^\s*[{[]/.test(x.body) && !/html|xml|event-stream/i.test(x.contentType))) return 'json'
  return /xml|html/i.test(x.contentType) ? 'xml' : 'text'
})
// --- filter: each request keeps its own ---
const filters = reactive<Record<string, string>>({})
const filter = computed({ get: () => filters[r.value.id] || '', set: (v) => { filters[r.value.id] = v } })
const canFilter = computed(() => !!res.value?.body && lang.value === 'json' && !res.value.truncated)
// Numbers that don't fit in a double stay as they came.
const exact = (_k: string, v: unknown, c?: { source: string }) => (typeof v === 'number' && c && !Number.isSafeInteger(v) && String(v) !== c.source ? (JSON as any).rawJSON(c.source) : v)
const parsed = computed(() => { try { return { v: JSON.parse(res.value!.body, exact as any) } } catch { return null } })
const found = computed<{ text?: string; error?: string } | null>(() => {
  if (!filter.value.trim() || !canFilter.value || !parsed.value) return null
  try {
    const v = query(parsed.value.v, filter.value)
    return { text: v === undefined || (Array.isArray(v) && !v.length) ? '' : JSON.stringify(v, null, 2) }
  } catch (e) {
    return { error: e.message }
  }
})
const checks = computed(() => res.value?.checks || [])
const tabs = computed(() => [
  { id: 'body', label: t('Corpo') }, { id: 'headers', label: 'Headers', note: String(res.value!.headers.length + (res.value!.trailers?.length || 0)) },
  ...(checks.value.length ? [{ id: 'checks', label: t('Testes'), note: `${checks.value.filter((c) => c.ok).length}/${checks.value.length}` }] : []),
])
const shown = computed(() => (tabs.value.some((x) => x.id === tab.value) ? tab.value : 'body'))

const body = computed(() => found.value?.text ?? plain.value)
const plain = computed(() => (res.value ? (lang.value === 'json' && !raw.value && !res.value.truncated ? formatJson(res.value.body) : res.value.body) : ''))
// Built here: braces inside a template expression would end it.
const missing = computed(() => (res.value?.missing || []).map((n) => '{' + '{' + n + '}' + '}').join(', '))
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const time = (n: number) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(2)} s`)

const clock = ref(0)
const tick = setInterval(() => { clock.value = running.value ? Date.now() - running.value.at : 0 }, 100)
onBeforeUnmount(() => clearInterval(tick))

async function save() {
  const ext = lang.value === 'json' ? 'json' : /html/i.test(res.value!.contentType) ? 'html' : /^image\/(\w+)/.exec(res.value!.contentType)?.[1] || (res.value!.binary ? 'bin' : 'txt')
  const f = await attempt(call<string | null>('response.save', { runId: res.value!.runId, name: `${r.value.name.replace(/[^\p{L}\p{N} _-]/gu, '') || 'resposta'}.${ext}` }))
  if (f) toast(t('Salvo em {file}', { file: f }), 'success')
}

// --- WebSocket log and live streams: follow the end unless scrolled up ---
const log = computed(() => (r.value.kind === 'ws' || r.value.kind === 'socketio' ? wsOf(r.value.id) : null))
const list = ref<HTMLElement | null>(null)
let stick = true
const onScroll = () => { const el = list.value!; stick = el.scrollHeight - el.scrollTop - el.clientHeight < 40 }
watch(() => [log.value?.log.length, running.value?.live.length], () => nextTick(() => { if (stick && list.value) list.value.scrollTop = list.value.scrollHeight }))
const ICON = { in: 'arrowDown', out: 'arrowUp', open: 'check', close: 'close', error: 'alert', ack: 'check', retry: 'refresh' }
const hour = (at: number) => new Date(at).toLocaleTimeString('pt-BR')
</script>

<template>
  <div class="res">
    <!-- WebSocket and Socket.IO -->
    <template v-if="log">
      <div class="status">
        <span class="dot" :class="{ on: log.state === 'open' }" />
        <b>{{ log.state === 'open' ? t('Conectado') : log.state === 'opening' ? t('Conectando…') : t('Desconectado') }}</b>
        <span class="grow" />
        <button class="btn ghost sm" :disabled="!log.log.length" @click="log.log = []">{{ t('Limpar') }}</button>
      </div>
      <div v-if="log.log.length" ref="list" class="log" @scroll="onScroll">
        <div v-for="(e, i) in log.log" :key="i" class="msg" :class="e.type">
          <Icon :name="ICON[e.type]" :size="12" /><span class="at">{{ hour(e.at) }}</span>
          <span v-if="e.event !== undefined" class="event">{{ e.type === 'ack' ? t('resposta de {event}', { event: e.event }) : e.event }}</span>
          <pre>{{ e.type === 'open' ? t('Conectado a {url}', { url: e.text }) : e.type === 'close' ? t('Conexão fechada ({code})', { code: e.text }) : e.type === 'retry' ? t('Conexão perdida ({reason}). Reconectando…', { reason: e.text }) : e.text }}</pre>
        </div>
      </div>
      <div v-else class="empty"><Icon name="transfer" :size="26" />{{ t('As mensagens aparecem aqui') }}</div>
    </template>

    <!-- Sending -->
    <template v-else-if="running">
      <div class="status"><span class="spin" /> {{ running.live ? t('Recebendo…') : t('Enviando…') }} <span class="meta">{{ time(clock) }}</span></div>
      <pre v-if="running.live" ref="list" class="live" @scroll="onScroll">{{ running.live }}</pre>
    </template>

    <template v-else-if="res">
      <div class="status">
        <b v-if="res.status !== null" class="code" :class="{ bad: !res.ok }">{{ res.status }} {{ res.statusText }}</b>
        <b v-else class="code bad">{{ t('Sem resposta') }}</b>
        <span class="meta">{{ time(res.ms) }}</span>
        <span v-if="res.status !== null" class="meta">{{ size(res.size) }}</span>
        <span v-if="res.source !== t('Você')" class="meta by" :title="res.source"><Icon name="sparkle" :size="11" /> {{ res.source }}</span>
        <span class="grow" />
        <template v-if="res.body">
          <button v-if="lang === 'json'" class="btn ghost sm" :title="raw ? t('Mostrar formatado') : t('Mostrar como veio')" @click="raw = !raw">{{ raw ? t('Formatado') : t('Original') }}</button>
          <button class="btn ghost icon sm" :title="t('Quebrar linhas')" :aria-pressed="wrap" @click="wrap = !wrap"><Icon name="undo" :size="13" :style="{ opacity: wrap ? 1 : 0.4 }" /></button>
          <button class="btn ghost icon sm" :title="t('Copiar')" @click="copy(body)"><Icon name="copy" :size="13" /></button>
        </template>
        <button v-if="res.size" class="btn ghost icon sm" :title="t('Salvar num arquivo')" @click="save"><Icon name="download" :size="13" /></button>
      </div>

      <div v-if="res.error" class="err">
        <Icon name="alert" :size="14" /><span>{{ res.error }}</span>
        <button class="btn sm" @click="ask(t('Por que esta requisição falhou e como corrijo?'))"><Icon name="sparkle" :size="12" /> {{ t('Perguntar ao assistente') }}</button>
      </div>
      <div v-if="res.missing" class="err soft"><Icon name="info" :size="14" />{{ t('Foi no corpo sem valor: {names}', { names: missing }) }}</div>
      <div v-if="res.truncated && !/event-stream/.test(res.contentType)" class="err soft"><Icon name="info" :size="14" />{{ t('Resposta grande: aqui está só o começo. Salve num arquivo para ver tudo.') }}</div>

      <div v-if="res.headers.length || checks.length" class="parts">
        <Tabs :model-value="shown" :label="t('Partes da resposta')" :tabs="tabs" @update:model-value="tab = $event" />
        <div v-if="canFilter && shown === 'body'" class="filter" :class="{ on: filter, bad: found?.error }"><Icon name="filter" :size="12" /><input v-model="filter" :placeholder="t('Filtrar: items[*].id')" :title="found?.error || t('Exemplos: data.id · items[0] · items[*].name · ..email · items[?(@.price > 10)]')" :aria-label="t('Filtrar o JSON')" spellcheck="false" @keydown.esc="filter = ''" /></div>
      </div>
      <div v-if="shown === 'checks'" class="tests">
        <div v-for="(c, i) in checks" :key="i" :class="{ no: !c.ok }"><Icon :name="c.ok ? 'check' : 'close'" :size="13" /><span>{{ c.label }}</span><span v-if="!c.ok" class="got">{{ t('veio {got}', { got: c.got }) }}</span></div>
      </div>
      <div v-else-if="shown === 'headers' && res.headers.length" class="heads">
        <div v-for="([k, v], i) in [...res.headers, ...(res.trailers || [])]" :key="i"><span>{{ k }}</span><span>{{ v }}</span></div>
      </div>

      <div v-else-if="res.image" class="img"><img :src="res.image" alt="" /></div>
      <div v-else-if="res.binary" class="empty"><Icon name="file" :size="26" />{{ t('Conteúdo binário ({type})', { type: res.contentType || '?' }) }}<button class="btn" @click="save">{{ t('Salvar num arquivo') }}</button></div>
      <div v-else-if="found?.error || found?.text === ''" class="empty">{{ found.error || t('Nada encontrado') }}</div>
      <div v-else-if="res.body" class="body"><CodeEditor :key="res.runId" :model-value="body" :lang="lang" read-only :wrap="wrap" /></div>
      <div v-else-if="res.status !== null" class="empty">{{ t('Resposta sem corpo') }}</div>
    </template>

    <div v-else class="empty">
      <Icon name="send" :size="26" />
      <div>{{ t('A resposta aparece aqui') }}</div>
      <div><span class="kbd">{{ mod }}Enter</span> {{ t('envia') }}</div>
    </div>
  </div>
</template>

<style scoped>
.res { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; background: var(--surface-1); }
.status { display: flex; align-items: center; gap: 10px; flex: none; height: 40px; padding: 0 8px 0 14px; border-bottom: 1px solid var(--line); white-space: nowrap; overflow: hidden; }
.code { padding: 2px 9px; border-radius: 5px; background: var(--surface-5); font: 700 12px var(--mono); overflow: hidden; text-overflow: ellipsis; }
.code.bad { background: var(--fg); color: var(--accent-fg); }
.meta { color: var(--fg-3); font: 12px var(--mono); }
.by { display: inline-flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.err { display: flex; align-items: center; gap: 10px; flex: none; padding: 9px 12px; border-left: 3px solid var(--fg); border-bottom: 1px solid var(--line); background: var(--surface-3); user-select: text; }
.err span { flex: 1; min-width: 0; word-break: break-word; }
.err .icon, .err .btn { flex: none; }
.err.soft { border-left-color: var(--fg-4); color: var(--fg-2); font-size: 12px; }

.parts { display: flex; flex: none; border-bottom: 1px solid var(--line); }
.parts :deep(.tabs) { flex: none; height: 35px; border: 0; }
.filter { display: flex; flex: 1; align-items: center; gap: 7px; min-width: 0; margin-left: 6px; padding: 0 12px; border-left: 1px solid var(--line); color: var(--fg-4); }
.filter input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--fg); font: 12px var(--mono); }
.filter input::placeholder { color: var(--fg-4); }
.filter.on, .filter:focus-within { color: var(--fg-2); }
.filter.bad input { text-decoration: underline wavy var(--fg-3); }
.tests { flex: 1; min-height: 0; overflow: auto; padding: 6px 0; user-select: text; }
.tests div { display: flex; align-items: baseline; gap: 10px; padding: 5px 14px; color: var(--fg-2); font: 12px var(--mono); }
.tests .icon { flex: none; align-self: center; }
.tests .no { color: var(--fg); font-weight: 700; }
.tests .got { min-width: 0; color: var(--fg-3); font-weight: 400; word-break: break-word; }
.heads { flex: 1; min-height: 0; overflow: auto; padding: 8px 14px; font: 11.5px/1.7 var(--mono); user-select: text; }
.heads div { display: flex; gap: 12px; }
.heads span:first-child { flex: none; width: 190px; color: var(--fg-3); overflow: hidden; text-overflow: ellipsis; }
.heads span:last-child { min-width: 0; word-break: break-all; }
.body { flex: 1; min-height: 0; }
.img { flex: 1; min-height: 0; display: grid; place-items: center; padding: 16px; overflow: auto; }
.img img { max-width: 100%; max-height: 100%; }
.empty { flex: 1; height: auto; }
.live, .log { flex: 1; min-height: 0; margin: 0; overflow: auto; user-select: text; }
.live { padding: 10px 14px; font: 12.5px/1.6 var(--mono); white-space: pre-wrap; word-break: break-word; }
.msg { display: flex; align-items: flex-start; gap: 10px; padding: 6px 14px; border-bottom: 1px solid var(--line); color: var(--fg-3); }
.msg .icon { margin-top: 3px; }
.msg pre { flex: 1; min-width: 0; margin: 0; font: 12px/1.55 var(--mono); white-space: pre-wrap; word-break: break-word; }
.msg.in pre, .msg.ack pre { color: var(--fg); }
.msg.out { background: var(--sel); }
.msg.error { border-left: 3px solid var(--fg); color: var(--fg); }
.event { flex: none; max-width: 40%; padding: 1px 7px; border-radius: 4px; background: var(--surface-5); color: var(--fg); font: 700 11px/1.5 var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; user-select: text; }
.at { color: var(--fg-4); font: 11px/1.7 var(--mono); }
.dot { width: 7px; height: 7px; border-radius: 50%; border: 1px solid var(--fg-3); }
.dot.on { background: var(--fg); }
.spin { width: 11px; height: 11px; border: 1.5px solid var(--fg-4); border-top-color: var(--fg); border-radius: 50%; animation: spin 0.7s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
