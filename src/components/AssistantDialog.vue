<script setup lang="ts">
// The built-in assistant's provider, model and key.
import { ref, reactive, computed, watch } from 'vue'
import { ai, keyIdOf, updateAi } from '../lib/ai'
import { call, t } from '../lib/store'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

const PRESETS = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', model: '' },
  { label: 'Ollama (local)', url: 'http://localhost:11434/v1', model: '' },
  { label: 'LM Studio (local)', url: 'http://localhost:1234/v1', model: '' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: '' },
]

const a = computed(() => ai.settings!.assistant)
const hasKey = computed(() => a.value.keyIds.includes(keyIdOf(form.provider, form.baseUrl.trim())))
const form = reactive({ provider: 'anthropic', model: '', baseUrl: '', apiKey: '' })
const msg = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)
const busy = ref('')

function loadForm() {
  Object.assign(form, { provider: a.value.provider, model: a.value.model, baseUrl: a.value.baseUrl, apiKey: '' })
}
watch(() => ai.settings, loadForm, { immediate: true })

function setProvider(p: string) {
  if (form.provider === p) return
  form.provider = p
  form.model = p === 'anthropic' ? 'claude-opus-5-6' : ''
  form.baseUrl = p === 'anthropic' ? '' : form.baseUrl || PRESETS[1].url
  msg.value = null
}

function preset(p: (typeof PRESETS)[number]) {
  form.baseUrl = p.url
  msg.value = null
}

// Model dropdown: listed live by the main process (Anthropic Models API with
// the saved or typed key; GET /models on OpenAI-compatible servers).
interface ModelInfo { id: string; name?: string; created?: string }
interface ModelList { models: ModelInfo[]; source: string; error?: string }
const CUSTOM = '__custom__'
const models = reactive({ list: [] as ModelInfo[], source: '', error: '', loading: false })
const customModel = ref(false)
let modelsSeq = 0
let modelsTimer: ReturnType<typeof setTimeout> | undefined

async function loadModels() {
  clearTimeout(modelsTimer)
  const seq = ++modelsSeq
  models.loading = true
  try {
    const r: ModelList = await call('ai.models', { provider: form.provider, baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim() })
    if (seq === modelsSeq) Object.assign(models, { list: r.models, source: r.source, error: r.error || '' })
  } catch (e) {
    if (seq === modelsSeq) Object.assign(models, { list: [], source: 'none', error: e.message })
  } finally {
    if (seq === modelsSeq) models.loading = false
  }
}
watch(() => [form.provider, form.baseUrl], () => {
  clearTimeout(modelsTimer)
  modelsTimer = setTimeout(loadModels, 350)
}, { immediate: true })

const modelOptions = computed(() => {
  const opts = models.list.map((m) => ({ id: m.id, label: m.name && m.name !== m.id ? `${m.name} — ${m.id}` : m.id }))
  const cur = form.model.trim()
  if (cur && !opts.some((o) => o.id === cur)) opts.unshift({ id: cur, label: t('{model} (atual)', { model: cur }) })
  return opts
})
const selectValue = computed(() => (customModel.value ? CUSTOM : form.model.trim()))
function pickModel(e: Event) {
  if ((e.target as HTMLSelectElement).value === CUSTOM) customModel.value = true
  else { customModel.value = false; form.model = (e.target as HTMLSelectElement).value }
}
watch(() => form.provider, () => { customModel.value = false })
const modelsHint = computed(() => {
  if (models.loading) return t('Carregando modelos…')
  if (models.error) return models.error
  if (form.provider === 'anthropic') {
    return models.source === 'api'
      ? t('{n} modelo disponível para a sua chave, direto da API da Anthropic.|{n} modelos disponíveis para a sua chave, direto da API da Anthropic.', { n: models.list.length })
      : t('Lista padrão. Salve a chave para ver todos os modelos que a sua conta pode usar.')
  }
  if (!form.baseUrl.trim()) return t('Informe a URL base para listar os modelos do servidor.')
  return models.list.length ? t('{n} modelo encontrado no servidor.|{n} modelos encontrados no servidor.', { n: models.list.length }) : t('O servidor não listou modelos; digite o ID em "Outro ID…".')
})

async function save({ test = false }: { test?: boolean } = {}) {
  busy.value = test ? 'test' : 'save'
  msg.value = null
  try {
    const patch: { provider: string; model: string; baseUrl: string; apiKey?: string } = { provider: form.provider, model: form.model.trim(), baseUrl: form.baseUrl.trim() }
    if (form.apiKey) patch.apiKey = form.apiKey.trim()
    await updateAi({ assistant: patch })
    form.apiKey = ''
    if ('apiKey' in patch) loadModels()
    msg.value = test ? { kind: 'ok', text: await await call('ai.test') } : { kind: 'ok', text: t('Salvo') }
  } catch (e) {
    msg.value = { kind: 'error', text: e.message }
  } finally {
    busy.value = ''
  }
}

async function removeKey() {
  if (!confirm(t('Remover a chave de API salva para este provedor?'))) return
  await updateAi({ assistant: { provider: form.provider, baseUrl: form.baseUrl.trim(), apiKey: '' } })
  msg.value = { kind: 'ok', text: t('Chave removida') }
  loadModels()
}
</script>

<template>
  <Modal :title="t('Assistente')" width="640px" @close="ai.dialog = null">
    <!-- Assistant ------------------------------------------------------------>
    <div class="pane">
      <p class="lead">{{ t('O assistente conversa com o seu provedor de AI usando a sua chave. Leituras ele envia sozinho; o que pode alterar dados pede sua aprovação.') }}</p>
      <div class="field">
        <label>{{ t('Provedor') }}</label>
        <select class="input" :value="form.provider" @change="setProvider(($event.target as HTMLSelectElement).value)">
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="openai">{{ t('Compatível com OpenAI (OpenRouter, Ollama, LM Studio…)') }}</option>
        </select>
      </div>

      <template v-if="form.provider === 'openai'">
        <div class="field">
          <label for="ai-url">{{ t('URL base') }}</label>
          <input id="ai-url" v-model="form.baseUrl" class="input mono" placeholder="http://localhost:11434/v1" spellcheck="false" />
          <div class="presets">
            <button v-for="p in PRESETS" :key="p.label" class="btn ghost sm" @click="preset(p)">{{ p.label }}</button>
          </div>
        </div>
      </template>

      <div class="field">
        <label for="ai-model">{{ t('Modelo') }}</label>
        <div class="row">
          <select id="ai-model" class="input mono" :value="selectValue" :disabled="models.loading && !modelOptions.length" @change="pickModel">
            <option v-if="!form.model.trim() && !customModel" value="" disabled>{{ models.loading ? t('Carregando…') : modelOptions.length ? t('Escolha um modelo') : t('Nenhum modelo listado') }}</option>
            <option v-for="o in modelOptions" :key="o.id" :value="o.id">{{ o.label }}</option>
            <option :value="CUSTOM">{{ t('Outro ID…') }}</option>
          </select>
          <button class="btn sm" :title="t('Atualizar a lista de modelos')" :disabled="models.loading" @click="loadModels"><Icon name="refresh" :size="12" /></button>
        </div>
        <input v-if="customModel" v-model="form.model" class="input mono" spellcheck="false" :aria-label="t('ID do modelo')"
               :placeholder="form.provider === 'anthropic' ? 'claude-…' : t('ex.: llama3.1, gpt-5, qwen2.5-coder')" />
        <div class="hint">{{ modelsHint }}</div>
      </div>

      <div class="field">
        <label for="ai-key">{{ t('Chave de API') }} <span v-if="form.provider === 'openai'" class="muted">{{ t('(opcional em servidores locais)') }}</span></label>
        <div class="row">
          <input id="ai-key" v-model="form.apiKey" class="input mono" type="password" autocomplete="off" spellcheck="false" @change="loadModels"
                 :placeholder="hasKey ? t('•••••••• salva — digite para trocar') : form.provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'" />
          <button v-if="hasKey" class="btn sm" :title="t('Remover a chave salva para este provedor')" @click="removeKey"><Icon name="trash" :size="12" /></button>
        </div>
        <div class="hint">{{ t('Fica cifrada neste computador (chaveiro do sistema), uma por provedor, e nunca é mostrada de volta.') }}</div>
      </div>

      <div v-if="msg" class="msg" :class="msg.kind"><Icon :name="msg.kind === 'ok' ? 'check' : 'alert'" :size="13" /> {{ msg.text }}</div>
    </div>
    <template #foot>
      <button class="btn ghost" @click="ai.dialog = 'mcp'">{{ t('Usar outro agente (MCP)') }}</button><span class="grow" />
      <button class="btn" :disabled="!!busy" @click="save({ test: true })">{{ busy === 'test' ? t('Testando…') : t('Salvar e testar') }}</button>
      <button class="btn primary" :disabled="!!busy" @click="save()">{{ t('Salvar') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--fg); }
.pane { display: flex; flex-direction: column; gap: 14px; min-height: 300px; }
.lead { margin: 0; color: var(--fg-2); font-size: 12.5px; line-height: 1.55; }
.row { display: flex; gap: 6px; align-items: center; }
.row .input { flex: 1; min-width: 0; }
.presets { display: flex; flex-wrap: wrap; gap: 4px; }
.hint { font-size: 11.5px; color: var(--fg-4); }
.msg { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line-2); border-radius: 6px; font-size: 12.5px; }
.msg.error { border-left: 3px solid var(--fg); }
.msg.ok { color: var(--fg-2); }
.mcp-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.switch { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; cursor: pointer; }
.switch input { accent-color: #d6d6d6; width: 15px; height: 15px; margin: 0; }
.status { font-size: 12px; color: var(--fg-3); }
.status.on { color: var(--fg); }
.status.err { color: var(--fg); font-weight: 600; }
.status code, .code pre { font-family: var(--mono); }
.grid2 { display: grid; grid-template-columns: 140px 1fr; gap: 12px; }
.code { position: relative; border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.code pre { margin: 0; padding: 10px 12px; padding-right: 90px; font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-all; user-select: text; max-height: 220px; overflow: auto; }
.code .btn { position: absolute; top: 8px; right: 8px; }
.none { color: var(--fg-4); text-align: center; padding: 40px; }
.entry { border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.entry.rejected, .entry.error { border-left: 3px solid var(--fg-3); }
.entry.pending { border-left: 3px solid var(--fg); }
.entry-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 11.5px; color: var(--fg-3); }
.entry-head .src { color: var(--fg-2); font-weight: 600; }
.entry-head .tool { font-family: var(--mono); color: var(--fg); }
.entry-head .grow { flex: 1; }
.badge { padding: 0 6px; border-radius: 4px; background: var(--surface-4); color: var(--fg-2); font-size: 10.5px; }
.entry.pending .badge, .entry.rejected .badge, .entry.error .badge { background: var(--fg); color: var(--accent-fg); }
.sql { margin: 0; padding: 6px 10px; border-top: 1px solid var(--line-2); font: 11.5px/1.45 var(--mono); white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; user-select: text; }
.detail { padding: 4px 10px 6px; font-size: 11.5px; color: var(--fg-3); }
</style>
