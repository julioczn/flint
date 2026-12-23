<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { clone, SECRET_NAME } from '../../shared/model.mts'
import type { Environment, Variable } from '../../shared/model.mts'
import { attempt, call, store, t, toast } from '../lib/store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const id = ref(store.activeEnv || store.doc.environments[0]?.id || '')
const env = ref<Environment | null>(null)
const shown = ref<Record<string, boolean>>({})
const nameIn = ref<HTMLInputElement | null>(null)
let saved = ''
let timer: ReturnType<typeof setTimeout> | undefined

function load() {
  const e = store.doc.environments.find((x) => x.id === id.value)
  env.value = e ? clone(e) : null
  saved = JSON.stringify(env.value)
}
load()
async function flush() {
  clearTimeout(timer)
  const text = JSON.stringify(env.value)
  if (!env.value || text === saved) return
  saved = text
  const e: Environment = JSON.parse(text)
  await attempt(call('env.save', { ...e, vars: e.vars.filter((v) => v.name.trim() || v.value).map((v) => ({ ...v, name: v.name.trim() })) }))
}
watch(env, () => { clearTimeout(timer); timer = setTimeout(flush, 300) }, { deep: true })

async function select(to: string) {
  await flush()
  id.value = to
  shown.value = {}
  load()
}
async function add(from?: Environment) {
  await flush()
  const e = await attempt(call<Environment>('env.save', from ? { name: t('{name} (cópia)', { name: from.name }), vars: clone(from.vars) } : { name: t('Novo ambiente'), vars: [] }))
  if (!e) return
  if (!store.activeEnv) await call('env.activate', e.id)
  await select(e.id)
  await nextTick()
  nameIn.value?.select()
}
async function remove() {
  if (!env.value || !confirm(t('Excluir o ambiente "{name}"?', { name: env.value.name }))) return
  clearTimeout(timer)
  const gone = env.value.id
  env.value = null
  await attempt(call('env.delete', gone))
  id.value = store.doc.environments.find((e) => e.id !== gone)?.id || ''
  load()
}
function set(i: number, patch: Partial<Variable>) {
  const { vars } = env.value!
  if (i < vars.length) {
    // A name that looks like a credential starts out as a secret.
    if (patch.name !== undefined && !vars[i].value && !vars[i].secret && SECRET_NAME.test(patch.name)) patch.secret = true
    Object.assign(vars[i], patch)
  } else if (patch.name || patch.value) vars.push({ name: '', value: '', ...patch, ...(SECRET_NAME.test(patch.name || '') && { secret: true }) })
}
async function exportEnv() {
  await flush()
  const file = await attempt(call<string | null>('export.env', id.value))
  if (file) toast(t('Salvo em {file}, sem os segredos', { file }), 'success')
}
async function close() {
  await flush()
  store.dialog = null
}
</script>

<template>
  <Modal :title="t('Ambientes')" :subtitle="t('Use {{variavel}} em qualquer campo da requisição')" width="860px" @close="close">
    <div class="wrap">
      <nav>
        <button v-for="e in store.doc.environments" :key="e.id" class="env" :class="{ on: e.id === id }" @click="select(e.id)">
          <span class="dot" :class="{ on: e.id === store.activeEnv }" :title="e.id === store.activeEnv ? t('Ativo') : ''" /><span class="nm">{{ e.id === id && env ? env.name : e.name }}</span>
        </button>
        <button class="btn ghost sm" @click="add()"><Icon name="plus" :size="12" /> {{ t('Novo ambiente') }}</button>
      </nav>
      <div v-if="env" class="main">
        <div class="top">
          <input ref="nameIn" v-model="env.name" class="input" :aria-label="t('Nome do ambiente')" />
          <button v-if="env.id !== store.activeEnv" class="btn" @click="call('env.activate', env.id)">{{ t('Usar este') }}</button>
          <span v-else class="tbadge strong">{{ t('ativo') }}</span>
          <button class="btn ghost icon" :title="t('Duplicar')" @click="add(env)"><Icon name="copy" :size="13" /></button>
          <button class="btn ghost icon" :title="t('Exportar para o Postman, sem os segredos')" @click="exportEnv"><Icon name="export" :size="13" /></button>
          <button class="btn ghost icon" :title="t('Excluir')" @click="remove"><Icon name="trash" :size="13" /></button>
        </div>
        <div class="vars">
          <div v-for="(v, i) in [...env.vars, null]" :key="i" class="row">
            <input class="k" :value="v?.name || ''" :placeholder="v ? '' : t('nova variável')" spellcheck="false" @input="set(i, { name: ($event.target as HTMLInputElement).value.replace(/[^\w.-]/g, '') })" />
            <input class="v" :value="v?.value || ''" :type="v?.secret && !shown[i] ? 'password' : 'text'" autocomplete="off" :placeholder="v?.secret ? t('preencha neste computador') : ''" spellcheck="false" @input="set(i, { value: ($event.target as HTMLInputElement).value })" />
            <template v-if="v">
              <button v-if="v.secret" class="ic" :title="shown[i] ? t('Ocultar') : t('Mostrar')" @click="shown[i] = !shown[i]"><Icon name="view" :size="13" /></button>
              <button class="ic" :class="{ on: v.secret }" :aria-pressed="!!v.secret" :title="v.secret ? t('Segredo: o valor não vai para o GitHub nem para a AI') : t('Marcar como segredo')" @click="v.secret ? delete v.secret : (v.secret = true)"><Icon name="lock" :size="13" /></button>
              <button class="ic" :title="t('Remover')" @click="env.vars.splice(i, 1); shown = {}"><Icon name="close" :size="12" /></button>
            </template>
          </div>
        </div>
        <p class="hint"><Icon name="lock" :size="12" /> {{ t('Segredos ficam cifrados neste computador. No GitHub vai só o nome da variável; cada pessoa preenche o seu valor.') }}</p>
      </div>
      <div v-else class="empty">{{ t('Crie um ambiente para guardar URLs e tokens, como "local" e "produção"') }}</div>
    </div>
    <template #foot><span class="grow" /><button class="btn primary" @click="close">{{ t('Pronto') }}</button></template>
  </Modal>
</template>

<style scoped>
.wrap { display: flex; gap: 18px; min-height: 320px; }
nav { flex: none; width: 180px; display: flex; flex-direction: column; gap: 2px; }
.env { display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent; color: var(--fg-2); cursor: pointer; text-align: left; }
.env:hover { background: var(--sel); }
.env.on { background: var(--sel-2); color: var(--fg); }
.nm { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dot { flex: none; width: 6px; height: 6px; border-radius: 50%; }
.dot.on { background: var(--fg); }
.main { flex: 1; min-width: 0; }
.top { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.top .input { flex: 1; font-weight: 600; }
.vars { border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); overflow: hidden; }
.row { display: flex; align-items: center; height: 32px; }
.row + .row { border-top: 1px solid var(--line); }
.row input { height: 100%; min-width: 0; padding: 0 10px; border: 0; outline: 0; background: transparent; font: 12.5px var(--mono); user-select: text; }
.row input:focus { background: var(--sel); }
.row input::placeholder { color: var(--fg-4); }
.k { flex: none; width: 36%; border-right: 1px solid var(--line) !important; }
.v { flex: 1; }
.ic { display: grid; place-items: center; width: 28px; height: 28px; border: 0; background: transparent; color: var(--fg-4); cursor: pointer; }
.ic:hover, .ic.on { color: var(--fg); }
.hint { display: flex; gap: 7px; margin: 10px 0 0; color: var(--fg-3); font-size: 12px; line-height: 1.5; }
.hint .icon { margin-top: 2px; }
</style>
