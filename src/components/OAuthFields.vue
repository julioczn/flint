<script setup lang="ts">
// OAuth 2: where the token comes from, and the one there is now.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Auth } from '../../shared/model.mts'
import type { OAuthStatus } from '../../shared/bridge.mts'
import { clone } from '../../shared/model.mts'
import { attempt, call, store, t, toast } from '../lib/store'
import Icon from './Icon.vue'
import VarInput from './VarInput.vue'

const props = defineProps<{ auth: Auth; onlyStatus?: boolean }>()
const emit = defineEmits<{ change: [patch: Partial<Auth>] }>()
const web = computed(() => props.auth.grant === 'code')
const fields = computed(() => [
  ...(web.value ? [{ k: 'authUrl', label: t('URL de autorização'), hint: 'https://login.exemplo.com/authorize' }] : []),
  { k: 'tokenUrl', label: t('URL do token'), hint: 'https://login.exemplo.com/token' },
  { k: 'clientId', label: 'Client ID', hint: '' },
  { k: 'clientSecret', label: 'Client secret', hint: web.value ? t('{{variavel}}, ou vazio se não houver') : '{{clientSecret}}' },
  ...(props.auth.grant === 'password' ? [{ k: 'user', label: t('Usuário'), hint: '' }, { k: 'password', label: t('Senha'), hint: '{{senha}}' }] : []),
  { k: 'scope', label: t('Escopos'), hint: t('separados por espaço') },
  { k: 'audience', label: 'Audience', hint: t('só se o servidor pedir') },
  ...(web.value ? [{ k: 'redirect', label: t('Endereço de retorno'), hint: 'http://127.0.0.1:49421/callback' }] : []),
] as { k: 'tokenUrl'; label: string; hint: string }[])

const status = ref<OAuthStatus | null>(null)
const busy = ref(false)
const refresh = async () => { status.value = await call<OAuthStatus>('oauth.status', clone(props.auth)).catch(() => null) }
watch(() => [JSON.stringify(props.auth), store.activeEnv, store.result], refresh, { immediate: true })
const now = ref(Date.now())
const tick = setInterval(() => { now.value = Date.now() }, 15_000)
onBeforeUnmount(() => { clearInterval(tick); if (busy.value) call('oauth.cancel') })
const text = computed(() => {
  const s = status.value
  if (busy.value) return web.value ? t('Termine o login no navegador…') : t('Buscando…')
  if (!s?.has) return web.value ? t('Você ainda não entrou') : t('O token é buscado no primeiro envio')
  if (!s.expires) return t('Token guardado')
  if (s.expires <= now.value) return s.renews ? t('Token vencido; é renovado no próximo envio') : t('Token vencido')
  return t('Token guardado, vale até {hour}', { hour: new Date(s.expires).toLocaleString('pt-BR', { hour: '2-digit', minute: '2-digit', ...(s.expires - now.value > 86_400_000 && { day: '2-digit', month: '2-digit' }) }) })
})
async function login() {
  if (busy.value) return call('oauth.cancel')
  busy.value = true
  const s = await attempt(call<OAuthStatus>('oauth.login', clone(props.auth)))
  busy.value = false
  if (s) { status.value = s; toast(t('Token recebido'), 'success') }
}
async function forget() {
  await attempt(call('oauth.forget', clone(props.auth)))
  refresh()
}
</script>

<template>
  <div class="oauth">
    <template v-if="!onlyStatus">
      <label class="r"><span>{{ t('Como entrar') }}</span>
        <select class="input" :value="auth.grant" @change="emit('change', { grant: ($event.target as HTMLSelectElement).value as Auth['grant'] })">
          <option value="client">Client credentials ({{ t('sem usuário') }})</option>
          <option value="code">Authorization code ({{ t('pelo navegador') }})</option>
          <option value="password">Password</option>
        </select>
      </label>
      <div v-for="f in fields" :key="f.k" class="r"><span>{{ f.label }}</span>
        <div class="input f"><VarInput :model-value="auth[f.k] || ''" :placeholder="f.hint" :label="f.label" @update:model-value="emit('change', { [f.k]: $event })" /></div>
      </div>
      <label class="r"><span>{{ t('Enviar o client') }}</span>
        <select class="input" :value="auth.clientIn" @change="emit('change', { clientIn: ($event.target as HTMLSelectElement).value as 'header' | 'body' })">
          <option value="header">{{ t('No header (Basic)') }}</option><option value="body">{{ t('No corpo') }}</option>
        </select>
      </label>
    </template>
    <div class="now">
      <Icon :name="status?.has ? 'check' : 'lock'" :size="13" /><span class="grow">{{ text }}</span>
      <button v-if="status?.has && !busy" class="btn ghost sm" @click="forget">{{ t('Esquecer') }}</button>
      <button class="btn sm" @click="login">{{ busy ? t('Cancelar') : web ? (status?.has ? t('Entrar de novo') : t('Entrar')) : t('Buscar token agora') }}</button>
    </div>
  </div>
</template>

<style scoped>
.oauth { display: flex; flex-direction: column; gap: 6px; }
.r { display: flex; align-items: center; gap: 10px; }
.r > span { flex: none; width: 130px; color: var(--fg-3); font-size: 12px; }
.r > .input { display: flex; flex: 1; min-width: 0; }
.now { display: flex; align-items: center; gap: 8px; margin-top: 4px; padding: 7px 8px 7px 12px; border: 1px solid var(--line-2); border-radius: 7px; color: var(--fg-2); font-size: 12px; }
</style>
