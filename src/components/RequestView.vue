<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { formatJson, KINDS, METHODS } from '../../shared/model.mts'
import type { BodyType, Kind, KV } from '../../shared/model.mts'
import type { GrpcMethod } from '../../shared/bridge.mts'
import { LANGS } from '../../shared/codegen.mts'
import type { CodeLang } from '../../shared/codegen.mts'
import { fromCurl, isCurl, splitUrl } from '../../shared/importers.mts'
import { attempt, call, cancel, copy, inheritedAuth, mod, send, store, t, toast, wsOf, wsToggle } from '../lib/store'
import Icon from './Icon.vue'
import Tabs from './Tabs.vue'
import type { TabItem } from './Tabs.vue'
import ChecksTable from './ChecksTable.vue'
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
const URLS: Record<Kind, string> = { http: 'https://api.exemplo.com/users', graphql: 'https://api.exemplo.com/graphql', jsonrpc: 'https://api.exemplo.com/rpc', grpc: 'grpc://localhost:50051', ws: 'wss://api.exemplo.com/socket', socketio: t('https://api.exemplo.com/namespace') }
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
    tab.value = r.value.bodyType === 'none' ? 'params' : 'body'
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
  if (kind && !(kind === 'ws' && r.value.kind === 'socketio')) r.value.kind = kind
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
const lang = ref((localStorage.getItem('code') || 'curl') as CodeLang)
watch(lang, (v) => localStorage.setItem('code', v))
async function code() {
  const c = await attempt(call<string>('code', { request: r.value, lang: lang.value }))
  if (c) copy(c)
}

// --- tabs: what is sent comes first; each request remembers the one it was on ---
const HANDSHAKE = '{ "token": "{{token}}" }'
const DOT = '•'
const live = computed(() => r.value.kind === 'ws' || r.value.kind === 'socketio')
const optionsChanged = computed(() => (r.value.kind === 'socketio' && !!r.value.socketPath) || r.value.timeout !== 30 || !r.value.redirects || !r.value.verifyTls || !r.value.cookies)
const tabs = computed<TabItem[]>(() => {
  const { kind } = r.value
  const params = { id: 'params', label: 'Params', note: count(r.value.params) }
  const main: TabItem[] =
    kind === 'http' ? [params, { id: 'body', label: t('Corpo'), note: r.value.bodyType === 'none' ? '' : DOT }]
    : kind === 'graphql' ? [{ id: 'body', label: 'Query' }, { id: 'variables', label: t('Variáveis'), note: r.value.variables.trim() ? DOT : '' }]
    : [{ id: 'body', label: kind === 'jsonrpc' ? t('Chamada') : kind === 'socketio' ? t('Evento') : t('Mensagem') }]
  return [
    ...main,
    ...(kind === 'socketio' ? [{ id: 'handshake', label: 'Handshake', note: r.value.handshake.trim() ? DOT : '' }] : []),
    { id: 'headers', label: kind === 'grpc' ? 'Metadata' : 'Headers', note: count(r.value.headers) },
    { id: 'auth', label: 'Auth', note: (r.value.auth.type === 'inherit' ? inheritedAuth.value : r.value.auth).type === 'none' ? '' : DOT },
    ...(kind === 'http' || kind === 'grpc' ? [] : [params]),
    ...(live.value ? [] : [{ id: 'captures', label: t('Capturar'), note: count(r.value.captures) }, { id: 'checks', label: t('Testes'), note: String(r.value.checks.filter((c) => c.on).length || '') }]),
    { id: 'description', label: t('Descrição'), note: r.value.description.trim() ? DOT : '' },
    { id: 'options', label: t('Opções'), icon: 'settings', note: optionsChanged.value ? DOT : '' },
  ]
})
const picked = reactive<Record<string, string>>({})
const tab = computed({
  get: () => {
    const want = picked[r.value.id] || (r.value.kind === 'http' && r.value.bodyType !== 'none' ? 'body' : '')
    return tabs.value.some((x) => x.id === want) ? want : tabs.value[0].id
  },
  set: (id) => { picked[r.value.id] = id },
})
// Decided when the request opens: picking a body type later doesn't move the user.
watch(() => r.value.id, () => { picked[r.value.id] ||= tab.value }, { immediate: true })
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
      <template v-if="live">
        <button class="btn" :class="{ primary: ws.state === 'closed' }" @click="wsToggle">{{ ws.state === 'open' ? t('Desconectar') : ws.state === 'opening' ? t('Conectando…') : t('Conectar') }}</button>
        <button v-if="ws.state === 'open'" class="btn primary" :title="`${mod}Enter`" @click="send"><Icon name="send" :size="13" /> {{ t('Enviar') }}</button>
      </template>
      <button v-else-if="sending" class="btn go" @click="cancel"><Icon name="stop" :size="13" /> {{ t('Parar') }}</button>
      <button v-else class="btn primary go" :title="`${mod}Enter`" @click="send"><Icon name="send" :size="13" /> {{ t('Enviar') }}</button>
    </div>

    <Tabs v-model="tab" :tabs="tabs" :label="t('Partes da requisição')" />
    <div :key="`${r.id}/${r.kind}/${tab}`" class="pane" role="tabpanel">
      <template v-if="tab === 'body'">
        <template v-if="r.kind === 'http'">
          <div class="tools">
            <select v-model="r.bodyType" class="input kind" :aria-label="t('Tipo do corpo')"><option v-for="b in BODIES" :key="b.id" :value="b.id">{{ b.label }}</option></select>
            <span class="grow" />
            <button v-if="r.bodyType === 'json'" class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button>
          </div>
          <KvTable v-if="r.bodyType === 'form' || r.bodyType === 'multipart'" :rows="r.fields" :files="r.bodyType === 'multipart'" />
          <div v-else-if="r.bodyType !== 'none'" class="ed"><CodeEditor v-model="body" :lang="r.bodyType === 'json' || r.bodyType === 'xml' ? r.bodyType : 'text'" /></div>
          <div v-else class="hint">{{ t('Sem corpo.') }}</div>
        </template>

        <template v-else-if="r.kind === 'graphql'">
          <div class="tools">
            <span class="hint grow">{{ schema ? t('com o schema do servidor') : '' }}</span>
            <button class="btn ghost sm" :disabled="loading" @click="describe"><Icon name="download" :size="12" /> {{ loading ? t('Buscando…') : schema ? t('Atualizar schema') : t('Buscar schema') }}</button>
          </div>
          <div class="ed"><CodeEditor v-model="r.query" lang="graphql" :schema="schema" :placeholder="'query {\n  \n}'" /></div>
        </template>

        <template v-else-if="r.kind === 'jsonrpc'">
          <div class="tools">
            <div class="input line"><VarInput v-model="r.rpcMethod" :placeholder="t('Método, ex.: user.get')" /></div>
            <button class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button>
          </div>
          <div class="ed"><CodeEditor v-model="body" lang="json" :placeholder="t('Parâmetros: { } ou [ ]')" /></div>
        </template>

        <template v-else-if="r.kind === 'grpc'">
          <div class="tools">
            <select class="input proto" :value="r.proto" :aria-label="t('Definição do serviço')" @change="onProto(($event.target as HTMLSelectElement).value); ($event.target as HTMLSelectElement).value = r.proto">
              <option value="">{{ t('Reflection do servidor') }}</option>
              <option v-for="p in store.doc.protos" :key="p.id" :value="p.id">{{ p.id }}</option>
              <option value="+">{{ t('Adicionar .proto…') }}</option>
            </select>
            <select v-if="grpc?.length" class="input line mono" :value="r.rpcMethod" :aria-label="t('Método')" @change="pickMethod(($event.target as HTMLSelectElement).value)">
              <option v-if="!method" :value="r.rpcMethod">{{ r.rpcMethod || t('Escolha') }}</option>
              <option v-for="m in grpc" :key="m.path" :value="m.path">{{ m.path }}</option>
            </select>
            <div v-else class="input line"><VarInput v-model="r.rpcMethod" :placeholder="t('pacote.Servico/Metodo')" /></div>
          </div>
          <div class="tools">
            <span class="hint grow">{{ method ? TYPES[method.type] : '' }}</span>
            <button class="btn ghost sm" :disabled="loading || !r.url" @click="describe"><Icon name="refresh" :size="12" /> {{ loading ? t('Buscando…') : t('Buscar métodos') }}</button>
            <button v-if="method" class="btn ghost sm" @click="r.body = method.template">{{ t('Exemplo') }}</button>
            <button class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button>
          </div>
          <div class="ed"><CodeEditor v-model="body" lang="json" placeholder="{ }" /></div>
        </template>

        <template v-else-if="r.kind === 'socketio'">
          <div class="tools">
            <div class="input line"><VarInput v-model="r.rpcMethod" :placeholder="t('Nome do evento, ex.: chat:message')" :label="t('Nome do evento')" /></div>
            <label class="check" :title="t('Pede ao servidor uma resposta para este evento')"><input v-model="r.ack" type="checkbox" /> {{ t('Pedir resposta (ack)') }}</label>
            <button class="btn ghost sm" @click="format('body')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button>
          </div>
          <div class="ed"><CodeEditor v-model="body" lang="json" placeholder="{ }" /></div>
          <div class="hint">{{ t('Uma lista envia um argumento por item: ["sala", { "id": 1 }]') }}</div>
        </template>

        <div v-else class="ed"><CodeEditor v-model="body" :lang="/^\s*[{[]/.test(body) ? 'json' : 'text'" /></div>
      </template>

      <template v-else-if="tab === 'variables'">
        <div class="tools"><span class="grow" /><button class="btn ghost sm" @click="format('variables')"><Icon name="format" :size="12" /> {{ t('Formatar') }}</button></div>
        <div class="ed"><CodeEditor v-model="r.variables" lang="json" placeholder="{ }" /></div>
      </template>

      <template v-else-if="tab === 'handshake'">
        <div class="hint">{{ t('O servidor lê em socket.handshake.auth. Vale a partir da próxima conexão.') }}</div>
        <div class="ed"><CodeEditor v-model="r.handshake" lang="json" :placeholder="HANDSHAKE" /></div>
      </template>

      <KvTable v-else-if="tab === 'params'" :rows="r.params" />
      <KvTable v-else-if="tab === 'headers'" :rows="r.headers" />
      <template v-else-if="tab === 'auth'">
        <AuthEditor :auth="r.auth" :inherited="inheritedAuth" @change="r.auth = $event" />
        <div v-if="r.auth.type === 'inherit'" class="hint">{{ t('Usa a autenticação definida na collection {name}.', { name: collection?.name }) }}</div>
      </template>
      <template v-else-if="tab === 'captures'">
        <KvTable :rows="r.captures" :key-label="t('Variável, ex.: token')" :value-label="t('Caminho no JSON, ex.: data.token')" />
        <div class="hint">{{ t('Depois de cada envio com sucesso, o valor vai para a variável no ambiente ativo.') }}</div>
      </template>
      <template v-else-if="tab === 'checks'">
        <ChecksTable :rows="r.checks" />
        <div class="hint">{{ t('Conferidos a cada envio. Para rodar todos em sequência, use "Rodar" no menu da collection.') }}</div>
      </template>
      <textarea v-else-if="tab === 'description'" v-model="r.description" class="input desc" :placeholder="t('Para que serve, o que espera, o que devolve…')" :aria-label="t('Descrição')" />
      <div v-else class="opts">
        <label class="check">{{ t('Tempo limite') }} <input v-model.number="r.timeout" class="input num" type="number" min="1" max="600" /> s</label>
        <label v-if="r.kind === 'socketio'" class="check">{{ t('Caminho no servidor') }} <input v-model="r.socketPath" class="input path" placeholder="/socket.io" spellcheck="false" /></label>
        <label v-if="http" class="check"><input v-model="r.redirects" type="checkbox" /> {{ t('Seguir redirecionamentos') }}</label>
        <label class="check"><input v-model="r.verifyTls" type="checkbox" /> {{ t('Verificar TLS') }}</label>
        <label v-if="r.kind !== 'grpc'" class="check"><input v-model="r.cookies" type="checkbox" /> {{ http ? t('Enviar e guardar cookies') : t('Enviar cookies') }}</label>
        <div v-if="http" class="check">{{ t('Copiar como') }}
          <select v-model="lang" class="input lang" :aria-label="t('Linguagem')"><option v-for="l in LANGS" :key="l.id" :value="l.id">{{ l.label }}</option></select>
          <button class="btn sm" @click="code"><Icon name="copy" :size="12" /> {{ t('Copiar') }}</button>
        </div>
        <button class="btn ghost sm" @click="store.dialog = { type: 'network' }"><Icon name="globe" :size="12" /> {{ t('Cookies, proxy e certificados…') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rv { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.bar { display: flex; gap: 8px; flex: none; padding: 12px 14px 6px; }
.bar .btn { height: 34px; }
.url { display: flex; flex: 1; align-items: center; min-width: 0; height: 34px; padding-right: 10px; border: 1px solid var(--line-2); border-radius: var(--radius); background: var(--surface-1); }
.url:hover { border-color: var(--line-3); }
.url:focus-within { border-color: var(--fg-3); }
.verb { flex: none; width: 112px; height: 100%; margin-right: 10px; padding: 0 8px 0 10px; border: 0; border-right: 1px solid var(--line-2); background: transparent; color: var(--fg); font: 700 12px var(--mono); outline: 0; cursor: pointer; }
.verb option, .verb optgroup { background: var(--surface-3); }
.go { min-width: 92px; justify-content: center; }
.pane { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 0; overflow: auto; padding: 10px 14px 14px; }
.pane > * { flex: none; }
.pane > .ed { flex: 1; min-height: 90px; overflow: hidden; border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.ed:focus-within { border-color: var(--line-3); }
.tools { display: flex; align-items: center; gap: 6px; }
.line { display: flex; flex: 1; min-width: 0; }
.kind { flex: none; width: 170px; }
.proto { flex: none; width: 190px; }
.hint { color: var(--fg-4); font-size: 12px; }
.opts { display: flex; flex-direction: column; align-items: flex-start; gap: 14px; padding: 4px 0; }
.pane > .desc { flex: 1; min-height: 90px; padding: 10px 12px; line-height: 1.6; resize: none; }

.lang { width: 170px; height: 26px; }
.path { width: 200px; height: 26px; }
.num { width: 64px; height: 26px; }
</style>
