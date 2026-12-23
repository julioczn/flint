<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { formatJson, KINDS, METHODS } from '../../shared/model.mts'
import type { BodyType, Kind, KV } from '../../shared/model.mts'
import type { GrpcMethod } from '../../shared/bridge.mts'
import { fromCurl, isCurl, splitUrl } from '../../shared/importers.mts'
import { attempt, call, cancel, copy, inheritedAuth, mod, send, store, t, toast, wsOf, wsToggle } from '../lib/store'
import Icon from './Icon.vue'
import Section from './Section.vue'
import KvTable from './KvTable.vue'
import AuthEditor from './AuthEditor.vue'
import CodeEditor from './CodeEditor.vue'
import VarInput from './VarInput.vue'

const r = computed(() => store.req!)
const collection = computed(() => store.doc.collections.find((c) => c.id === r.value.collection))
const count = (l: KV[]) => { const n = l.filter((x) => x.on && x.key).length; return n ? String(n) : '' }
const http = computed(() => ['http', 'graphql', 'jsonrpc'].includes(r.value.kind))
const ws = computed(() => wsOf(r.value.id))
const sending = computed(() => store.running?.requestId === r.value.id)
const URLS: Record<Kind, string> = { http: 'https://api.exemplo.com/users', graphql: 'https://api.exemplo.com/graphql', jsonrpc: 'https://api.exemplo.com/rpc', grpc: 'grpc://localhost:50051', ws: 'wss://api.exemplo.com/socket' }
const BODIES: { id: BodyType; label: string }[] = [
  { id: 'none', label: t('Nenhum') }, { id: 'json', label: 'JSON' }, { id: 'form', label: t('Formulário') }, { id: 'multipart', label: t('Multipart (arquivos)') }, { id: 'xml', label: 'XML' }, { id: 'text', label: t('Texto') },
]

// Method and protocol are one choice: "GET", "POST"… or "GraphQL", "gRPC"…
const verb = computed(() => (r.value.kind === 'http' ? r.value.method : r.value.kind))
const methods = computed(() => (METHODS.includes(r.value.method) ? METHODS : [...METHODS, r.value.method]))
function setVerb(v: string) {
  const kind = KINDS.find((k) => k.id === v && k.id !== 'http')
  if (kind) r.value.kind = kind.id
  else Object.assign(r.value, { kind: 'http', method: v })
}

function onPaste(text: string, done: () => void) {
  if (isCurl(text)) {
    done()
    const { name: _n, ...patch } = fromCurl(text)
    Object.assign(r.value, { kind: 'http', params: [], headers: [], bodyType: 'none', body: '', fields: [], auth: { type: 'inherit' } }, patch)
    toast(t('Requisição preenchida a partir do cURL'), 'success')
  }
}
// ?a=b typed or pasted in the URL goes to the parameters.
function onUrlBlur() {
  if (!r.value.url.includes('?') || r.value.kind === 'grpc') return
  const s = splitUrl(r.value.url)
  r.value.url = s.url
  r.value.params.push(...s.params)
}

// The scheme says the protocol.
watch(() => r.value.url, (u) => {
  const kind = /^wss?:\/\//i.test(u) ? 'ws' : /^grpcs?:\/\//i.test(u) ? 'grpc' : null
  if (kind) r.value.kind = kind
})

const body = computed({ get: () => r.value.body, set: (v) => { r.value.body = v } })
const format = (k: 'body' | 'variables') => { r.value[k] = formatJson(r.value[k]) }

// --- GraphQL schema and gRPC methods, asked from the server ---
const schemas = reactive<Record<string, string>>({})
const services = reactive<Record<string, GrpcMethod[]>>({})
const loading = ref(false)
const where = computed(() => `${r.value.url}|${r.value.proto}|${store.activeEnv}`)
const schema = computed(() => (r.value.kind === 'graphql' ? schemas[where.value] : undefined))
const grpc = computed(() => (r.value.kind === 'grpc' ? services[where.value] : undefined))
const method = computed(() => grpc.value?.find((m) => m.path === r.value.rpcMethod))
const TYPES = { unary: '', server: t('servidor envia vários'), client: t('cliente envia vários: use uma lista'), bidi: t('os dois enviam vários: use uma lista') }

async function describe() {
  const key = where.value
  loading.value = true
  if (r.value.kind === 'graphql') {
    const s = await attempt(call<string>('graphql.schema', r.value))
    if (s) { schemas[key] = s; toast(t('Schema carregado: o editor completa os campos'), 'success') }
  } else {
    const l = await attempt(call<GrpcMethod[]>('grpc.methods', r.value))
    if (l) {
      services[key] = l
      if (!r.value.rpcMethod && l.length) pickMethod(l[0].path)
      toast(t('{n} método encontrado|{n} métodos encontrados', { n: l.length }), 'success')
    }
  }
  loading.value = false
}
function pickMethod(path: string) {
  const old = method.value
  r.value.rpcMethod = path
  const m = grpc.value?.find((x) => x.path === path)
  // Fill the example in, but never over something the user wrote.
  if (m && (!r.value.body.trim() || r.value.body === old?.template)) r.value.body = m.template
}
async function addProto() {
  const ids = await attempt(call<string[]>('proto.add'))
  if (ids?.length) { r.value.proto = ids[0]; describe() }
}
async function onProto(v: string) {
  if (v === '+') return addProto()
  r.value.proto = v
}
async function curl() {
  const c = await attempt(call<string>('curl', r.value))
  if (c) copy(c)
}

const optionsNote = computed(() => [r.value.timeout !== 30 && `${r.value.timeout} s`, !r.value.redirects && t('sem redirecionar'), !r.value.verifyTls && t('TLS sem verificar')].filter(Boolean).join(' · '))
const main = ref<HTMLElement | null>(null)
watch(() => r.value.id, () => main.value?.scrollTo(0, 0))
</script>

<template>
  <div class="rv">
    <div class="bar" data-enter-sends>
      <div class="url">
        <select class="verb" :value="verb" :aria-label="t('Método ou protocolo')" @change="setVerb(($event.target as HTMLSelectElement).value)">
          <optgroup label="HTTP"><option v-for="m in methods" :key="m" :value="m">{{ m }}</option></optgroup>
          <optgroup :label="t('Outros protocolos')"><option v-for="k in KINDS.slice(1)" :key="k.id" :value="k.id">{{ k.label }}</option></optgroup>
        </select>
        <VarInput :key="r.id" v-model="r.url" :placeholder="r.kind === 'http' ? t('Cole uma URL ou um comando cURL') : URLS[r.kind]" label="URL" @paste="onPaste" @blur="onUrlBlur" />
      </div>
      <template v-if="r.kind === 'ws'">
        <button class="btn" :class="{ primary: ws.state === 'closed' }" @click="wsToggle">{{ ws.state === 'open' ? t('Desconectar') : ws.state === 'opening' ? t('Conectando…') : t('Conectar') }}</button>
        <button v-if="ws.state === 'open'" class="btn primary" :title="`${mod}Enter`" @click="send"><Icon name="send" :size="13" /> {{ t('Enviar') }}</button>
      </template>
      <button v-else-if="sending" class="btn go" @click="cancel"><Icon name="stop" :size="13" /> {{ t('Parar') }}</button>
      <button v-else class="btn primary go" :title="`${mod}Enter`" @click="send"><Icon name="send" :size="13" /> {{ t('Enviar') }}</button>
    </div>

    <div ref="main" :key="r.id" class="parts">
      <!-- What is sent comes first -->
      <template v-if="r.kind === 'graphql'">
        <Section title="Query" open :note="schema ? t('com o schema do servidor') : ''">
          <template #tools><button class="btn ghost sm" :disabled="loading" @click="describe"><Icon name="download" :size="12" /> {{ loading ? t('Buscando…') : schema ? t('Atualizar schema') : t('Buscar schema') }}</button></template>
          <div class="ed tall"><CodeEditor v-model="r.query" lang="graphql" :schema="schema" :placeholder="'query {\n  \n}'" /></div>
        </Section>
        <Section :title="t('Variáveis da query')" :open="!!r.variables">
          <template #tools><button class="btn ghost sm" @click="format('variables')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button></template>
          <div class="ed short"><CodeEditor v-model="r.variables" lang="json" placeholder="{ }" /></div>
        </Section>
      </template>

      <template v-else-if="r.kind === 'jsonrpc'">
        <Section :title="t('Método')" open><div class="input line"><VarInput v-model="r.rpcMethod" placeholder="user.get" /></div></Section>
        <Section :title="t('Parâmetros')" open>
          <template #tools><button class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button></template>
          <div class="ed"><CodeEditor v-model="body" lang="json" placeholder="{ }  ·  [ ]" /></div>
        </Section>
      </template>

      <template v-else-if="r.kind === 'grpc'">
        <Section :title="t('Método')" open :note="method ? TYPES[method.type] : ''">
          <template #tools><button class="btn ghost sm" :disabled="loading || !r.url" @click="describe"><Icon name="refresh" :size="12" /> {{ loading ? t('Buscando…') : t('Buscar métodos') }}</button></template>
          <div class="grpc">
            <select class="input" :value="r.proto" :aria-label="t('Definição do serviço')" @change="onProto(($event.target as HTMLSelectElement).value); ($event.target as HTMLSelectElement).value = r.proto">
              <option value="">{{ t('Reflection do servidor') }}</option>
              <option v-for="p in store.doc.protos" :key="p.id" :value="p.id">{{ p.id }}</option>
              <option value="+">{{ t('Adicionar .proto…') }}</option>
            </select>
            <select v-if="grpc?.length" class="input mono" :value="r.rpcMethod" :aria-label="t('Método')" @change="pickMethod(($event.target as HTMLSelectElement).value)">
              <option v-if="!method" :value="r.rpcMethod">{{ r.rpcMethod || t('Escolha') }}</option>
              <option v-for="m in grpc" :key="m.path" :value="m.path">{{ m.path }}</option>
            </select>
            <div v-else class="input line"><VarInput v-model="r.rpcMethod" :placeholder="t('pacote.Servico/Metodo')" /></div>
          </div>
        </Section>
        <Section :title="t('Mensagem')" open>
          <template #tools>
            <button v-if="method" class="btn ghost sm" @click="r.body = method.template">{{ t('Exemplo') }}</button>
            <button class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button>
          </template>
          <div class="ed"><CodeEditor v-model="body" lang="json" placeholder="{ }" /></div>
        </Section>
      </template>

      <Section v-else-if="r.kind === 'ws'" :title="t('Mensagem')" open>
        <div class="ed"><CodeEditor v-model="body" :lang="/^\s*[{[]/.test(body) ? 'json' : 'text'" /></div>
      </Section>

      <Section v-if="r.kind !== 'grpc'" :title="t('Parâmetros da URL')" :note="count(r.params)" :open="r.kind === 'http' || r.params.length > 0"><KvTable :rows="r.params" /></Section>

      <Section v-if="r.kind === 'http'" :title="t('Corpo')" :open="r.bodyType !== 'none' || !['GET', 'HEAD', 'OPTIONS'].includes(r.method)">
        <template #tools>
          <button v-if="r.bodyType === 'json'" class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button>
          <select v-model="r.bodyType" class="input small" :aria-label="t('Tipo do corpo')"><option v-for="b in BODIES" :key="b.id" :value="b.id">{{ b.label }}</option></select>
        </template>
        <KvTable v-if="r.bodyType === 'form' || r.bodyType === 'multipart'" :rows="r.fields" :files="r.bodyType === 'multipart'" />
        <div v-else-if="r.bodyType !== 'none'" class="ed"><CodeEditor v-model="body" :lang="r.bodyType === 'json' || r.bodyType === 'xml' ? r.bodyType : 'text'" /></div>
        <div v-else class="hint">{{ t('Sem corpo.') }}</div>
      </Section>

      <Section :title="r.kind === 'grpc' ? 'Metadata' : 'Headers'" :note="count(r.headers)" :open="r.headers.length > 0"><KvTable :rows="r.headers" /></Section>
      <Section :title="t('Autenticação')" :note="r.auth.type === 'inherit' ? (inheritedAuth.type === 'none' ? '' : t('da collection {name}', { name: collection?.name })) : r.auth.type" :open="!['inherit', 'none'].includes(r.auth.type)">
        <AuthEditor :auth="r.auth" :inherited="inheritedAuth" @change="r.auth = $event" />
      </Section>
      <Section v-if="r.kind !== 'ws'" :title="t('Guardar da resposta')" :note="count(r.captures)" :open="r.captures.length > 0">
        <KvTable :rows="r.captures" :key-label="t('Variável, ex.: token')" :value-label="t('Caminho no JSON, ex.: data.token')" />
        <div class="hint">{{ t('Depois de cada envio com sucesso, o valor vai para a variável no ambiente ativo.') }}</div>
      </Section>
      <Section :title="t('Opções')" :note="optionsNote">
        <div class="opts">
          <label class="check">{{ t('Tempo limite') }} <input v-model.number="r.timeout" class="input num" type="number" min="1" max="600" /> s</label>
          <label v-if="http" class="check"><input v-model="r.redirects" type="checkbox" /> {{ t('Seguir redirecionamentos') }}</label>
          <label class="check"><input v-model="r.verifyTls" type="checkbox" /> {{ t('Verificar TLS') }}</label>
          <button v-if="http" class="btn sm" @click="curl"><Icon name="copy" :size="12" /> {{ t('Copiar como cURL') }}</button>
        </div>
      </Section>
    </div>
  </div>
</template>

<style scoped>
.rv { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.bar { display: flex; gap: 8px; flex: none; padding: 12px 14px; border-bottom: 1px solid var(--line); }
.bar .btn { height: 34px; }
.url { display: flex; flex: 1; align-items: center; min-width: 0; height: 34px; padding-right: 10px; border: 1px solid var(--line-2); border-radius: var(--radius); background: var(--surface-1); }
.url:hover { border-color: var(--line-3); }
.url:focus-within { border-color: var(--fg-3); }
.verb { flex: none; width: 112px; height: 100%; margin-right: 10px; padding: 0 8px 0 10px; border: 0; border-right: 1px solid var(--line-2); background: transparent; color: var(--fg); font: 700 12px var(--mono); outline: 0; cursor: pointer; }
.verb option, .verb optgroup { background: var(--surface-3); }
.go { min-width: 92px; justify-content: center; }
.parts { flex: 1; min-height: 0; overflow: auto; padding: 4px 0 24px; }
.ed { height: 220px; min-height: 80px; resize: vertical; overflow: hidden; border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.ed:focus-within { border-color: var(--line-3); }
.ed.tall { height: 280px; }
.ed.short { height: 110px; }
.line { display: flex; }
.grpc { display: flex; gap: 6px; }
.grpc > :first-child { flex: none; width: 200px; }
.grpc > :last-child { flex: 1; min-width: 0; }
.small { flex: none; width: auto; height: 24px; font-size: 12px; }
.hint { margin-top: 6px; color: var(--fg-4); font-size: 12px; }
.opts { display: flex; flex-wrap: wrap; align-items: center; gap: 16px; }
.num { width: 64px; height: 26px; }
</style>
