<script setup lang="ts">
import { cleanAuth } from '../../shared/model.mts'
import type { Auth, AuthType } from '../../shared/model.mts'
import { t } from '../lib/store'
import OAuthFields from './OAuthFields.vue'
import VarInput from './VarInput.vue'

const props = defineProps<{ auth: Auth; inherited?: Auth }>()
const emit = defineEmits<{ change: [auth: Auth] }>()
const LABELS: Record<AuthType, string> = { inherit: t('Da collection'), none: t('Nenhuma'), bearer: 'Bearer token', basic: 'Basic', apikey: 'API key', oauth2: 'OAuth 2' }
const types = (['inherit', 'none', 'bearer', 'basic', 'apikey', 'oauth2'] as AuthType[]).filter((x) => x !== 'inherit' || props.inherited)
const set = (p: Partial<Auth>) => emit('change', cleanAuth({ ...props.auth, ...p }, 'none'))
</script>

<template>
  <div class="auth">
    <select class="input type" :value="auth.type" :aria-label="t('Tipo de autenticação')" @change="set({ type: ($event.target as HTMLSelectElement).value as AuthType })">
      <option v-for="x in types" :key="x" :value="x">{{ LABELS[x] }}{{ x === 'inherit' && inherited ? ` (${LABELS[inherited.type]})` : '' }}</option>
    </select>
    <div v-if="auth.type === 'bearer'" class="input f"><VarInput :model-value="auth.token || ''" placeholder="{{token}}" label="Token" @update:model-value="set({ token: $event })" /></div>
    <template v-else-if="auth.type === 'basic'">
      <div class="input f"><VarInput :model-value="auth.user || ''" :placeholder="t('Usuário')" @update:model-value="set({ user: $event })" /></div>
      <div class="input f"><VarInput :model-value="auth.password || ''" :placeholder="t('Senha, ou {{variavel}}')" @update:model-value="set({ password: $event })" /></div>
    </template>
    <template v-else-if="auth.type === 'apikey'">
      <div class="input f"><VarInput :model-value="auth.key || ''" placeholder="X-Api-Key" :label="t('Nome')" @update:model-value="set({ key: $event })" /></div>
      <div class="input f"><VarInput :model-value="auth.value || ''" placeholder="{{apiKey}}" :label="t('Valor')" @update:model-value="set({ value: $event })" /></div>
      <select class="input in" :value="auth.in" :aria-label="t('Onde vai')" @change="set({ in: ($event.target as HTMLSelectElement).value as 'header' | 'query' })">
        <option value="header">Header</option><option value="query">Query</option>
      </select>
    </template>
  </div>
  <OAuthFields v-if="auth.type === 'oauth2'" :auth="auth" @change="set" />
  <OAuthFields v-else-if="auth.type === 'inherit' && inherited?.type === 'oauth2'" :auth="inherited" only-status />
</template>

<style scoped>
.auth { display: flex; flex-wrap: wrap; gap: 6px; }
.type { flex: none; width: 170px; }
.f { display: flex; flex: 1; min-width: 140px; }
.in { flex: none; width: 96px; }
</style>
