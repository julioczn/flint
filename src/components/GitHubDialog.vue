<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Repo, SyncResult } from '../../shared/bridge.mts'
import { call, flush, store, t, toast } from '../lib/store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const gh = computed(() => store.github!)
const token = ref('')
const typing = ref(!gh.value.gh)
const repos = ref<Repo[] | null>(null)
const repo = ref('')
const dir = ref(gh.value.dir)
const name = ref('flint-workspace')
const busy = ref('')
const error = ref('')
const SECRETS = t('Segredos não vão: isso vale para as variáveis com cadeado e as credenciais digitadas em autenticação, headers e parâmetros. Texto no corpo ou na URL vai como está; ali, use {{variavel}}.')
const TOKENS = 'https://github.com/settings/personal-access-tokens/new'

async function run<T>(kind: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (busy.value) return
  busy.value = kind
  error.value = ''
  try {
    return await fn()
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = ''
  }
}
const load = () => run('repos', async () => { repos.value = await call<Repo[]>('github.repos') })
watch(() => gh.value.login, (l) => { if (l && !gh.value.repo) load(); else repos.value = null }, { immediate: true })
const login = () => run('login', async () => { await call('github.token', token.value); token.value = '' })
const loginGh = () => run('login', () => call('github.gh'))

function report(r?: SyncResult) {
  if (!r) return
  if (r.conflicts.length) toast(t('Mudou dos dois lados: {names}. Ficou a versão daqui; a outra requisição ganhou "(GitHub)" no nome.', { names: r.conflicts.join(', ') }), 'info', 9000)
  else toast(r.pushed || r.pulled ? t('Sincronizado') : t('Já estava tudo igual'), 'success')
}
const link = (to = repo.value) => run('link', async () => { await flush(); report(await call<SyncResult>('github.link', { repo: to, dir: dir.value })) })
const create = async () => {
  const r = await run('create', () => call<string>('github.create', name.value))
  if (r) await link(r)
}
const sync = () => run('sync', async () => { await flush(); report(await call<SyncResult>('github.sync')) })
const when = computed(() => (gh.value.lastSyncAt ? new Date(gh.value.lastSyncAt).toLocaleString('pt-BR') : t('ainda não')))
</script>

<template>
  <Modal :title="t('Salvar no GitHub')" width="560px" @close="store.dialog = null">
    <p class="lead">{{ t('Collections, ambientes e arquivos .proto ficam num repositório privado seu, em arquivos YAML fáceis de ler e revisar. Outras máquinas e o seu time abrem o mesmo.') }}</p>
    <div class="tnote"><Icon name="lock" :size="14" /><span>{{ SECRETS }}</span></div>

    <section>
      <h4><span class="n">1</span> {{ t('Conta') }}</h4>
      <div v-if="gh.login" class="row"><span class="grow">{{ t('Conectado como') }} <b>@{{ gh.login }}</b></span><button class="btn sm" @click="call('github.logout')">{{ t('Sair') }}</button></div>
      <template v-else>
        <div class="row">
          <button v-if="gh.gh" class="btn primary" :disabled="!!busy" @click="loginGh"><Icon name="github" :size="14" /> {{ busy === 'login' ? t('Conectando…') : t('Usar o login do gh CLI') }}</button>
          <button v-if="gh.gh" class="btn ghost" @click="typing = !typing">{{ t('Usar um token') }}</button>
        </div>
        <div v-if="typing" class="tok">
          <div class="row"><input v-model="token" class="input mono" type="password" autocomplete="off" placeholder="github_pat_…" @keydown.enter="login" /><button class="btn" :disabled="!!busy || !token" @click="login">{{ t('Entrar') }}</button></div>
          <p class="hint"><a href="#" @click.prevent="call('open', TOKENS)">{{ t('Criar um token') }}</a> {{ t('com acesso ao repositório e permissão Contents: Read and write.') }}</p>
        </div>
      </template>
    </section>

    <section :class="{ off: !gh.login }">
      <h4><span class="n">2</span> {{ t('Repositório') }}</h4>
      <template v-if="gh.repo">
        <div class="row"><Icon name="github" :size="14" /><b class="grow">{{ gh.repo }}<span class="muted"> /{{ gh.dir }}</span></b>
          <button class="btn ghost sm" @click="call('open', `https://github.com/${gh.repo}/tree/${gh.branch}/${gh.dir}`)">{{ t('Abrir') }}</button>
          <button class="btn sm" @click="call('github.unlink')">{{ t('Trocar') }}</button>
        </div>
        <p class="hint">{{ t('Última sincronização: {when}', { when }) }}</p>
        <label class="check"><input type="checkbox" :checked="gh.auto" @change="call('github.auto', ($event.target as HTMLInputElement).checked)" /> {{ t('Sincronizar sozinho (ao editar e a cada 10 minutos)') }}</label>
      </template>
      <template v-else-if="gh.login">
        <div class="row">
          <input v-model="repo" class="input" list="gh-repos" :placeholder="busy === 'repos' ? t('Carregando repositórios…') : t('dono/repositorio (privado)')" spellcheck="false" />
          <datalist id="gh-repos"><option v-for="r in repos || []" :key="r.fullName" :value="r.fullName" /></datalist>
          <span class="muted">/</span><input v-model="dir" class="input dir" :aria-label="t('Pasta')" :title="t('Pasta no repositório')" spellcheck="false" />
          <button class="btn primary" :disabled="!!busy || !repo" @click="link()">{{ busy === 'link' ? t('Salvando…') : t('Salvar aqui') }}</button>
        </div>
        <div class="row new"><span class="muted">{{ t('ou crie um privado:') }}</span><input v-model="name" class="input" :aria-label="t('Nome do novo repositório')" spellcheck="false" /><button class="btn" :disabled="!!busy || !name" @click="create">{{ busy === 'create' ? t('Criando…') : t('Criar e salvar') }}</button></div>
      </template>
    </section>
    <div v-if="error || gh.lastError" class="tnote bad"><Icon name="alert" :size="14" /><span>{{ error || gh.lastError }}</span></div>
    <template #foot>
      <span class="grow" />
      <button class="btn" @click="store.dialog = null">{{ t('Fechar') }}</button>
      <button v-if="gh.login && gh.repo" class="btn primary" :disabled="gh.syncing" @click="sync"><Icon name="refresh" :size="13" /> {{ gh.syncing ? t('Sincronizando…') : t('Sincronizar agora') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.lead { margin: 0 0 12px; color: var(--fg-2); line-height: 1.55; }
section { padding: 14px 0; border-top: 1px solid var(--line-2); }
.off { opacity: 0.45; }
h4 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 13px; }
.n { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--surface-1); border: 1px solid var(--line-3); font-size: 11px; }
.row { display: flex; align-items: center; gap: 8px; }
.row .input { flex: 1; min-width: 0; }
.row .dir { flex: none; width: 90px; }
.new, .tok { margin-top: 10px; }
.new .muted { white-space: nowrap; }
.hint { margin: 8px 0; color: var(--fg-3); font-size: 12px; }
a { color: var(--fg); }
</style>
