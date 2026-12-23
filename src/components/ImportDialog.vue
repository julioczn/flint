<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { fromCurl, isCurl } from '../../shared/importers.mts'
import type { ImportResult, ImportSource } from '../../shared/bridge.mts'
import { attempt, call, createRequest, openRequest, store, t, toast } from '../lib/store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import Tabs from './Tabs.vue'

const TABS = [{ id: 'apps', label: t('Neste computador') }, { id: 'file', label: t('Arquivo ou pasta') }, { id: 'postman', label: t('Conta do Postman') }, { id: 'curl', label: 'cURL' }]
const tab = ref('apps')
/** null: nothing looked for yet. */
const sources = ref<ImportSource[] | null>(null)
const chosen = reactive(new Set<string>())
const busy = ref(false)
const key = ref('')
const text = ref('')
const notes = ref<string[] | null>(null)

const items = computed(() => (sources.value || []).flatMap((s) => s.items))
const FORMATS = 'Postman, Insomnia, Bruno, Yaak, Hoppscotch, Thunder Client, OpenAPI/Swagger, HAR, .http'

async function load(get: () => Promise<ImportSource[] | null>) {
  busy.value = true
  const r = await attempt(get())
  busy.value = false
  if (!r) return
  sources.value = r
  chosen.clear()
  for (const i of items.value) if (!i.exists) chosen.add(i.id)
}
const one = (name: string, args?: unknown) => load(async () => { const s = await call<ImportSource | null>(name, args); return s && [s] })
const scan = () => load(() => call<ImportSource[]>('import.apps'))
onMounted(scan)
watch(tab, (now) => { sources.value = null; chosen.clear(); if (now === 'apps') scan() })

const toggle = (id: string) => (chosen.has(id) ? chosen.delete(id) : chosen.add(id))
const all = (s: ImportSource) => s.items.every((i) => chosen.has(i.id))
const toggleAll = (s: ImportSource) => { const on = !all(s); for (const i of s.items) if (on) chosen.add(i.id); else chosen.delete(i.id) }

async function add() {
  busy.value = true
  const r = await attempt(call<ImportResult>('import.add', items.value.map((i) => i.id).filter((id) => chosen.has(id))))
  busy.value = false
  if (!r) return
  toast(t('Importei {n} requisição e {e} ambiente(s)|Importei {n} requisições e {e} ambiente(s)', { n: r.requests, e: r.environments }), 'success', 5000)
  if (r.first) openRequest(r.first)
  if (r.notes.length) notes.value = r.notes
  else store.dialog = null
}
async function curl() {
  const r = fromCurl(text.value)
  let name = r.url || ''
  try { name = new URL(r.url!).pathname.split('/').filter(Boolean).pop() || new URL(r.url!).host } catch {}
  store.dialog = null
  await createRequest({ ...r, name }, { rename: true })
}
</script>

<template>
  <Modal :title="notes ? t('Importado, com ressalvas') : t('Importar')" width="640px" @close="store.dialog = null">
    <ul v-if="notes" class="notes"><li v-for="(n, i) in notes" :key="i">{{ n }}</li></ul>
    <template v-else>
      <Tabs v-model="tab" :tabs="TABS" :label="t('De onde importar')" class="tabs" />
      <div class="pane" role="tabpanel">
        <div v-if="tab === 'curl'" class="field"><label for="im">{{ t('Comando') }}</label><textarea id="im" v-model="text" class="input mono" rows="8" spellcheck="false" placeholder="curl https://api.exemplo.com/users -H 'Authorization: Bearer …'" /></div>

        <template v-if="tab === 'file'">
          <div class="line">
            <button class="btn" :disabled="busy" @click="one('import.files')"><Icon name="file" :size="13" /> {{ t('Escolher arquivos…') }}</button>
            <button class="btn" :disabled="busy" @click="one('import.folder')"><Icon name="folder" :size="13" /> {{ t('Escolher pasta…') }}</button>
          </div>
          <div class="hint">{{ FORMATS }}. {{ t('Para Bruno e projetos com vários arquivos, escolha a pasta.') }}</div>
        </template>

        <form v-if="tab === 'postman'" @submit.prevent="one('import.postman', key)">
          <div class="field"><label for="pk">{{ t('Chave de API do Postman') }}</label>
            <div class="line"><input id="pk" v-model="key" class="input mono grow" type="password" placeholder="PMAK-…" autocomplete="off" /><button class="btn" :disabled="busy || !key.trim()">{{ t('Buscar') }}</button></div>
          </div>
          <div class="hint">{{ t('O Postman guarda as collections na conta, não no computador. A chave é usada só agora e não fica salva.') }} <a href="#" @click.prevent="call('open', 'https://go.postman.co/settings/me/api-keys')">{{ t('Criar uma chave') }}</a></div>
        </form>

        <div v-if="busy" class="hint">{{ t('Lendo…') }}</div>
        <div v-else-if="tab === 'apps' && sources && !items.length && !sources.length" class="hint">{{ t('Não encontrei dados de Insomnia, Bruno, Yaak ou Thunder Client neste computador.') }}</div>
        <section v-for="s in sources || []" v-show="!busy" :key="s.app + s.detail">
          <header>
            <label v-if="s.items.length" class="check"><input type="checkbox" :checked="all(s)" @change="toggleAll(s)" /> <b>{{ s.app }}</b></label><b v-else>{{ s.app }}</b>
            <span class="hint path" :title="s.detail">{{ s.detail }}</span>
          </header>
          <div v-if="s.error" class="hint">{{ t('Não consegui ler: {error}', { error: s.error }) }}</div>
          <div v-if="s.account" class="line"><span class="hint grow">{{ t('As collections ficam na conta, não no computador.') }}</span><button class="btn sm" @click="tab = 'postman'">{{ t('Buscar na conta') }}</button></div>
          <label v-for="i in s.items" :key="i.id" class="check item">
            <input type="checkbox" :checked="chosen.has(i.id)" @change="toggle(i.id)" />
            <span class="name">{{ i.name }}</span>
            <span class="hint">{{ [i.exists && t('já existe aqui'), i.requests && t('{n} requisição|{n} requisições', { n: i.requests }), i.environments && (i.requests === 0 ? t('ambiente') : t('{n} ambiente|{n} ambientes', { n: i.environments }))].filter(Boolean).join(' · ') }}</span>
          </label>
        </section>
      </div>
    </template>
    <template #foot>
      <span class="hint grow">{{ !notes && items.length ? t('Variáveis com nome de senha ou token entram como segredo.') : '' }}</span>
      <button v-if="notes" class="btn primary" @click="store.dialog = null">{{ t('Entendi') }}</button>
      <button v-else-if="tab === 'curl'" class="btn primary" :disabled="!isCurl(text)" @click="curl">{{ t('Criar requisição') }}</button>
      <button v-else class="btn primary" :disabled="busy || !chosen.size" @click="add">{{ chosen.size ? t('Importar {n} item|Importar {n} itens', { n: chosen.size }) : t('Importar') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.tabs { margin: 0 -9px; padding: 0; }
.pane { display: flex; flex-direction: column; gap: 12px; min-height: 300px; padding-top: 14px; }
textarea.input { height: auto; padding: 10px; resize: vertical; line-height: 1.5; }
form { display: flex; flex-direction: column; gap: 8px; }
.line { display: flex; align-items: center; gap: 8px; }
.grow { flex: 1; min-width: 0; }
.hint { color: var(--fg-3); font-size: 12px; line-height: 1.5; }
.hint a { color: var(--fg); }
section { border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-1); padding: 4px 12px; }
section header { display: flex; align-items: center; gap: 10px; min-height: 32px; }
section > .line { padding-bottom: 8px; }
.path { flex: 1; min-width: 0; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item { display: flex; min-height: 30px; border-top: 1px solid var(--line); }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg); }
.notes { margin: 0; padding-left: 18px; color: var(--fg-2); line-height: 1.7; }
</style>
