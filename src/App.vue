<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ai, initAi } from './lib/ai'
import { activeEnv, call, createRequest, go, isMac, mod, store, t } from './lib/store'
import Icon from './components/Icon.vue'
import Modal from './components/Modal.vue'
import Sidebar from './components/Sidebar.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import RequestView from './components/RequestView.vue'
import ResponseView from './components/ResponseView.vue'
import QuickSearch from './components/QuickSearch.vue'
import EnvDialog from './components/EnvDialog.vue'
import GitHubDialog from './components/GitHubDialog.vue'
import RunDialog from './components/RunDialog.vue'
import NetworkDialog from './components/NetworkDialog.vue'
import ImportDialog from './components/ImportDialog.vue'
import CollectionDialog from './components/CollectionDialog.vue'
import AiPanel from './components/AiPanel.vue'
import AiApproval from './components/AiApproval.vue'
import AssistantDialog from './components/AssistantDialog.vue'
import McpDialog from './components/McpDialog.vue'

const size = (k: string, or: number) => ref(Number(localStorage.getItem(k)) || or)
const side = size('side', 260)
const split = size('split', 50) // % of the width for the request
const splitBelow = size('splitBelow', 50) // % of the height, with the response below
const chat = size('chat', 360)
const work = ref<HTMLElement | null>(null)

// The response goes beside the request or below it, as chosen; below anyway when there is no room.
const below = ref(localStorage.getItem('response') === 'below')
const narrow = ref(false)
const stacked = computed(() => below.value || narrow.value)
const layoutTitle = computed(() => (below.value ? t('Resposta ao lado') : narrow.value ? t('Sem espaço para a resposta ao lado') : t('Resposta embaixo')))
function toggleLayout() {
  if (narrow.value && !below.value) return
  below.value = !below.value
  localStorage.setItem('response', below.value ? 'below' : 'side')
}
const room = new ResizeObserver(([e]) => { narrow.value = e.contentRect.width <= 640 })
watch(work, (el) => { room.disconnect(); if (el) room.observe(el) })

function resize(e: MouseEvent, move: (dx: number, ev: MouseEvent) => void, cursor = 'col-resize') {
  const x0 = e.clientX
  const on = (ev: MouseEvent) => move(ev.clientX - x0, ev)
  const up = () => {
    window.removeEventListener('mousemove', on)
    window.removeEventListener('mouseup', up)
    document.body.style.cursor = ''
    for (const [k, v] of Object.entries({ side, split, splitBelow, chat })) localStorage.setItem(k, String(v.value))
  }
  document.body.style.cursor = cursor
  window.addEventListener('mousemove', on)
  window.addEventListener('mouseup', up)
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const dragSide = (e: MouseEvent) => { const w = side.value; resize(e, (d) => { side.value = clamp(w + d, 180, 520) }) }
const dragChat = (e: MouseEvent) => { const w = chat.value; resize(e, (d) => { chat.value = clamp(w - d, 280, 620) }) }
function dragSplit(e: MouseEvent) {
  const b = work.value!.getBoundingClientRect()
  if (stacked.value) resize(e, (_d, ev) => { splitBelow.value = clamp(((ev.clientY - b.top) / b.height) * 100, 25, 75) }, 'row-resize')
  else resize(e, (_d, ev) => { split.value = clamp(((ev.clientX - b.left) / b.width) * 100, 25, 75) })
}

const crumbs = computed(() => {
  const r = store.req
  return r ? [store.doc.collections.find((c) => c.id === r.collection)?.name || '', ...r.folder.split('/').filter(Boolean)].filter(Boolean) : []
})
const gh = computed(() => store.github)
const ghText = computed(() => {
  const g = gh.value
  if (!g?.login || !g.repo) return t('Salvar no GitHub')
  if (g.syncing) return t('Sincronizando…')
  if (g.lastError) return t('Erro ao sincronizar')
  return g.repo
})
const panel = (p: 'collections' | 'history') => { store.panel = store.panel === p ? null : p }

const SHORTCUTS = [
  [`${mod}Enter`, t('Enviar')], [`${mod}K`, t('Ir para requisição ou ambiente')], [`${mod}N`, t('Nova requisição')], [`${mod}E`, t('Ambientes')],
  [`${mod}J`, t('Assistente')], [`${mod}B`, t('Mostrar ou esconder a lateral')], [`${mod}L`, t('Resposta ao lado ou embaixo')], [`${isMac ? '⌘' : 'Alt+'}[`, t('Requisição anterior')], [`${isMac ? '⌘' : 'Alt+'}]`, t('Próxima requisição')], [`${mod}F`, t('Buscar na resposta ou no corpo')],
]
function onKey(e: KeyboardEvent) {
  if (ai.approvals.length || store.dialog || ai.dialog) return
  const m = isMac ? e.metaKey : e.ctrlKey
  const nav = isMac ? e.metaKey : e.altKey
  const run = (fn: () => void) => { e.preventDefault(); fn() }
  if (nav && e.key === '[') return run(() => go('back'))
  if (nav && e.key === ']') return run(() => go('forward'))
  if (!m || e.shiftKey || e.altKey) return
  const k = e.key.toLowerCase()
  if (k === 'k') run(() => { store.search = !store.search })
  else if (k === 'n') run(() => { createRequest({}, { rename: true }) })
  else if (k === 'e') run(() => { store.dialog = { type: 'env' } })
  else if (k === 'j') run(() => { ai.panel = !ai.panel })
  else if (k === 'b') run(() => panel(store.panel || 'collections'))
  else if (k === 'l') run(toggleLayout)
  else if (k === '/') run(() => { store.dialog = { type: 'shortcuts' } })
}
function pickEnv(e: Event) {
  const el = e.target as HTMLSelectElement
  if (el.value === '+') { store.dialog = { type: 'env' }; el.value = store.activeEnv || '' }
  else call('env.activate', el.value || null)
}
onMounted(() => { window.addEventListener('keydown', onKey, true); initAi().catch((e) => console.error(e)) })
onBeforeUnmount(() => { window.removeEventListener('keydown', onKey, true); room.disconnect() })
</script>

<template>
  <div class="app">
    <div class="body">
      <nav class="rail">
        <button class="act" :class="{ on: store.panel === 'collections' }" title="Collections" @click="panel('collections')"><Icon name="folder" :size="18" /></button>
        <button class="act" :class="{ on: store.panel === 'history' }" :title="t('Histórico')" @click="panel('history')"><Icon name="history" :size="18" /></button>
        <span class="grow" />
        <button class="act" :class="{ on: ai.panel }" :title="`${t('Assistente')} (${mod}J)`" @click="ai.panel = !ai.panel"><Icon name="sparkle" :size="18" /></button>
        <button class="act" :title="t('Agentes externos (MCP)')" @click="ai.dialog = 'mcp'"><Icon name="server" :size="18" /></button>
        <button class="act" :title="t('Salvar no GitHub')" @click="store.dialog = { type: 'github' }"><Icon name="github" :size="18" /></button>
        <button class="act" :title="t('Rede: cookies, proxy e certificados')" @click="store.dialog = { type: 'network' }"><Icon name="globe" :size="18" /></button>
        <button class="act" :title="`${t('Buscar')} (${mod}K)`" @click="store.search = true"><Icon name="search" :size="18" /></button>
        <button class="act" :title="`${t('Atalhos')} (${mod}/)`" @click="store.dialog = { type: 'shortcuts' }"><Icon name="keyboard" :size="18" /></button>
      </nav>

      <aside v-if="store.panel" class="side" :style="{ width: side + 'px' }">
        <Sidebar v-if="store.panel === 'collections'" /><HistoryPanel v-else />
        <div class="grip right" @mousedown.prevent="dragSide" />
      </aside>

      <main class="content">
        <header>
          <button class="btn ghost icon sm" :disabled="!store.back.length" :title="t('Requisição anterior')" @click="go('back')"><Icon name="left" :size="14" /></button>
          <button class="btn ghost icon sm" :disabled="!store.forward.length" :title="t('Próxima requisição')" @click="go('forward')"><Icon name="right" :size="14" /></button>
          <div v-if="store.req" class="crumbs">
            <template v-for="(c, i) in crumbs" :key="i"><span class="muted">{{ c }}</span><Icon name="chevron" :size="10" /></template>
            <input v-model="store.req.name" class="title" :aria-label="t('Nome da requisição')" spellcheck="false" />
          </div>
          <span v-else class="grow" />
          <button v-if="store.req" class="btn ghost icon sm" :disabled="narrow && !below" :title="`${layoutTitle} (${mod}L)`" :aria-label="layoutTitle" @click="toggleLayout"><Icon :name="below ? 'splitSide' : 'splitBelow'" :size="14" /></button>
          <div class="env">
            <select :value="store.activeEnv || ''" :aria-label="t('Ambiente')" @change="pickEnv">
              <option value="">{{ t('Sem ambiente') }}</option>
              <option v-for="e in store.doc.environments" :key="e.id" :value="e.id">{{ e.name }}</option>
              <option value="+">{{ t('Gerenciar…') }}</option>
            </select>
            <button :title="`${t('Editar variáveis')} (${mod}E)`" @click="store.dialog = { type: 'env' }"><Icon name="edit" :size="13" /></button>
          </div>
        </header>
        <div v-if="store.req" ref="work" class="work" :class="{ stacked }">
          <div class="half" :style="{ flexBasis: (stacked ? splitBelow : split) + '%' }"><RequestView /></div>
          <div class="half rest"><ResponseView /><div class="grip" @mousedown.prevent="dragSplit" /></div>
        </div>
        <div v-else class="empty">
          <Icon name="send" :size="28" /><div>{{ t('Nenhuma requisição aberta') }}</div>
          <button class="btn primary" @click="createRequest({}, { rename: true })"><Icon name="plus" :size="13" /> {{ t('Nova requisição') }}</button>
          <button class="btn ghost" @click="store.dialog = { type: 'import' }">{{ t('Importar de outro app') }}</button>
        </div>
      </main>

      <aside v-if="ai.panel" class="side chat" :style="{ width: chat + 'px' }"><AiPanel /><div class="grip" @mousedown.prevent="dragChat" /></aside>
    </div>

    <footer>
      <button @click="store.dialog = { type: 'env' }"><Icon name="layout" :size="12" /> {{ activeEnv?.name || t('Sem ambiente') }}</button>
      <button :class="{ strong: gh?.repo && gh.lastError }" :title="gh?.lastError || ''" @click="store.dialog = { type: 'github' }"><Icon :name="gh?.repo && gh.lastError ? 'alert' : 'github'" :size="12" /> {{ ghText }}</button>
      <span class="grow" />
      <button v-if="ai.approvals.length" class="strong">{{ t('{n} aprovação pendente|{n} aprovações pendentes', { n: ai.approvals.length }) }}</button>
      <button @click="ai.dialog = 'mcp'"><span class="dot" :class="{ on: ai.mcp.running }" /> MCP {{ ai.mcp.running ? (ai.mcp.clients.length ? ai.mcp.clients.join(', ') : ':' + ai.mcp.port) : t('desligado') }}</button>
    </footer>
  </div>

  <QuickSearch v-if="store.search" />
  <EnvDialog v-if="store.dialog?.type === 'env'" />
  <GitHubDialog v-if="store.dialog?.type === 'github' && store.github" />
  <RunDialog v-if="store.dialog?.type === 'run'" :collection="store.dialog.collection" :folder="store.dialog.folder" />
  <NetworkDialog v-if="store.dialog?.type === 'network'" />
  <ImportDialog v-if="store.dialog?.type === 'import'" />
  <CollectionDialog v-if="store.dialog?.type === 'collection'" :id="store.dialog.id" />
  <Modal v-if="store.dialog?.type === 'shortcuts'" :title="t('Atalhos')" width="420px" @close="store.dialog = null">
    <div v-for="[k, l] in SHORTCUTS" :key="k" class="sc"><span>{{ l }}</span><span class="kbd">{{ k }}</span></div>
  </Modal>
  <AssistantDialog v-if="ai.dialog === 'assistant' && ai.settings" />
  <McpDialog v-if="ai.dialog === 'mcp' && ai.settings" />
  <AiApproval />

  <div class="toasts" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="item in store.toasts" :key="item.id" class="toast" :class="item.kind">
        <Icon :name="item.kind === 'error' ? 'alert' : item.kind === 'success' ? 'check' : 'info'" :size="15" /><span>{{ item.text }}</span>
        <button v-if="item.action" class="btn sm" @click="item.action.run()">{{ item.action.label }}</button>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; }
.body { flex: 1; display: flex; min-height: 0; }
.rail { display: flex; flex-direction: column; align-items: center; gap: 4px; flex: none; width: 48px; padding: 8px 0; border-right: 1px solid var(--line); }
.act { position: relative; display: grid; place-items: center; width: 36px; height: 36px; border: 0; border-radius: 8px; background: transparent; color: var(--fg-4); cursor: pointer; }
.act:hover { color: var(--fg-2); background: var(--sel); }
.act.on { color: var(--fg); background: var(--sel-2); }
.act.on::before { content: ''; position: absolute; left: -6px; top: 8px; bottom: 8px; width: 2px; border-radius: 2px; background: var(--fg); }
.side { position: relative; flex: none; min-width: 0; background: var(--surface-1); border-right: 1px solid var(--line); }
.side.chat { border-right: 0; border-left: 1px solid var(--line); }
.grip { position: absolute; top: 0; bottom: 0; left: -3px; width: 6px; cursor: col-resize; z-index: 5; }
.grip.right { left: auto; right: -3px; }
.grip:hover { background: var(--sel-2); }
.content { flex: 1; display: flex; flex-direction: column; min-width: 0; background: var(--surface-2); }
header { display: flex; align-items: center; gap: 2px; flex: none; height: 40px; padding: 0 10px 0 8px; background: var(--surface-1); border-bottom: 1px solid var(--line); }
header .btn:disabled { opacity: 0.25; }
.crumbs { display: flex; align-items: center; gap: 7px; flex: 1; min-width: 0; margin-left: 8px; white-space: nowrap; color: var(--fg-4); }
.crumbs .muted { overflow: hidden; text-overflow: ellipsis; }
.title { flex: 1; min-width: 80px; height: 26px; margin-left: -6px; padding: 0 6px; border: 1px solid transparent; border-radius: 5px; outline: 0; background: transparent; color: var(--fg); font-weight: 600; user-select: text; text-overflow: ellipsis; }
.title:hover { border-color: var(--line-2); }
.title:focus { border-color: var(--fg-4); background: var(--surface-2); }
.env { display: flex; flex: none; height: 26px; margin-left: 10px; border: 1px solid var(--line-2); border-radius: 6px; background: var(--surface-3); }
.env select { max-width: 180px; padding: 0 4px 0 8px; border: 0; outline: 0; background: transparent; font-size: 12px; cursor: pointer; }
.env option { background: var(--surface-3); }
.env button { display: grid; place-items: center; width: 28px; border: 0; border-left: 1px solid var(--line-2); background: transparent; color: var(--fg-3); cursor: pointer; }
.env button:hover { color: var(--fg); }
.work { flex: 1; display: flex; min-height: 0; }
.half { flex: none; min-width: 0; min-height: 0; }
.rest { position: relative; flex: 1 1 0; border-left: 1px solid var(--line); }
.work.stacked { flex-direction: column; }
.stacked .rest { border-left: 0; border-top: 1px solid var(--line-2); }
.stacked .grip { top: -3px; bottom: auto; left: 0; right: 0; width: auto; height: 6px; cursor: row-resize; }
@media (max-width: 1080px) {
  .body { position: relative; }
  .side.chat { position: absolute; top: 0; right: 0; bottom: 0; z-index: 20; box-shadow: -12px 0 40px rgba(0, 0, 0, 0.6); }
}
footer { display: flex; align-items: center; flex: none; height: 26px; padding: 0 8px; background: var(--surface-4); border-top: 1px solid var(--line-2); font-size: 12px; overflow: hidden; }
footer button { display: inline-flex; align-items: center; gap: 6px; height: 100%; padding: 0 8px; border: 0; background: transparent; color: var(--fg-2); white-space: nowrap; cursor: pointer; }
footer button:hover, footer .strong { color: var(--fg); }
footer .strong { font-weight: 600; }
.dot { width: 6px; height: 6px; border-radius: 50%; border: 1px solid var(--fg-3); }
.dot.on { background: var(--fg); border-color: var(--fg); }
.sc { display: flex; justify-content: space-between; padding: 6px 0; color: var(--fg-2); }
.toasts { position: fixed; right: 16px; bottom: 42px; z-index: 3100; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; pointer-events: none; }
.toast { display: flex; align-items: center; gap: 10px; max-width: 460px; padding: 10px 14px; border: 1px solid var(--line-3); border-radius: 8px; background: var(--surface-3); box-shadow: 0 8px 28px rgba(0, 0, 0, 0.55); pointer-events: auto; user-select: text; }
.toast.error { border-left: 3px solid var(--fg); }
.toast.success { border-left: 3px solid var(--fg-2); }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateY(6px); }
.toast-enter-active, .toast-leave-active { transition: all 0.18s ease; }
</style>
