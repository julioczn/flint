<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { CookieInfo, NetworkSettings } from '../../shared/bridge.mts'
import { clone } from '../../shared/model.mts'
import { attempt, call, store, t, toast } from '../lib/store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import Tabs from './Tabs.vue'

const tab = ref<string>((store.dialog as { tab?: string } | null)?.tab || 'cookies')
const s = ref<NetworkSettings | null>(null)
const cookies = ref<CookieInfo[]>([])
const load = async () => { cookies.value = (await attempt(call<CookieInfo[]>('cookies'))) || [] }
onMounted(async () => { load(); s.value = (await attempt(call<NetworkSettings>('network'))) || null })

async function remove(c: CookieInfo | null) {
  await attempt(call('cookies.remove', c && clone(c)))
  load()
}
async function save() {
  const r = await attempt(call<NetworkSettings>('network.save', clone(s.value!)))
  if (r) { store.dialog = null; toast(t('Rede configurada'), 'success') }
}
async function pick(set: (f: string) => void) {
  const f = await attempt(call<string | null>('pickFile'))
  if (f) set(f)
}
const base = (f: string) => f.split(/[\\/]/).pop()
const FILES = [['cert', t('Certificado (PEM)')], ['key', t('Chave (PEM)')], ['pfx', t('ou PFX / P12')]] as ['cert' | 'key' | 'pfx', string][]
const until = (c: CookieInfo) => (c.expires ? new Date(c.expires).toLocaleDateString('pt-BR') : t('sessão'))
</script>

<template>
  <Modal :title="t('Rede')" :subtitle="t('Vale para todas as requisições. Fica só neste computador, cifrado.')" width="680px" @close="store.dialog = null">
    <Tabs v-model="tab" :label="t('Partes da rede')" :tabs="[{ id: 'cookies', label: 'Cookies', note: cookies.length ? String(cookies.length) : '' }, { id: 'proxy', label: 'Proxy' }, { id: 'certs', label: t('Certificados') }]" />
    <div class="pane">
      <template v-if="tab === 'cookies'">
        <div v-if="cookies.length" class="list">
          <div v-for="c in cookies" :key="`${c.domain}${c.path}${c.name}`" class="c">
            <span class="d">{{ c.domain }}<i v-if="c.path !== '/'">{{ c.path }}</i></span><b>{{ c.name }}</b><span class="v" :title="c.value">{{ c.value }}</span><span class="e">{{ until(c) }}</span>
            <button class="btn ghost icon sm" :title="t('Remover')" @click="remove(c)"><Icon name="close" :size="12" /></button>
          </div>
        </div>
        <div v-else class="hint">{{ t('Nenhum cookie. Os que os servidores enviarem ficam aqui e voltam nas próximas requisições; dá para desligar em Opções.') }}</div>
      </template>

      <template v-else-if="s && tab === 'proxy'">
        <label class="r"><span>Proxy</span>
          <select v-model="s.proxy" class="input"><option value="system">{{ t('O do sistema') }}</option><option value="manual">{{ t('Este:') }}</option><option value="none">{{ t('Nenhum') }}</option></select>
        </label>
        <template v-if="s.proxy === 'manual'">
          <label class="r"><span>{{ t('Endereço') }}</span><input v-model="s.url" class="input" placeholder="http://usuario:senha@proxy.empresa.com:3128" spellcheck="false" /></label>
          <label class="r"><span>{{ t('Não usar para') }}</span><input v-model="s.bypass" class="input" placeholder="localhost, *.interno.com" spellcheck="false" /></label>
        </template>
      </template>

      <template v-else-if="s">
        <div class="r"><span>{{ t('Autoridade própria') }}</span>
          <button class="btn sm file" :title="s.ca" @click="pick((f) => { s!.ca = f })"><Icon name="file" :size="12" /> {{ s.ca ? base(s.ca) : t('Escolher .pem…') }}</button>
          <button v-if="s.ca" class="btn ghost icon sm" :title="t('Remover')" @click="s.ca = ''"><Icon name="close" :size="12" /></button>
          <span class="hint">{{ t('para servidores com certificado da empresa') }}</span>
        </div>
        <div v-for="(c, i) in s.certs" :key="i" class="cert">
          <div class="r"><span>{{ t('Para o servidor') }}</span><input v-model="c.host" class="input" placeholder="api.empresa.com, *.empresa.com" spellcheck="false" /><button class="btn ghost icon sm" :title="t('Remover')" @click="s.certs.splice(i, 1)"><Icon name="close" :size="12" /></button></div>
          <div class="r"><span>{{ t('Arquivos') }}</span>
            <button v-for="[k, l] in FILES" :key="k" class="btn sm file" :title="c[k]" @click="pick((f) => { c[k] = f })"><Icon name="file" :size="12" /> {{ c[k] ? base(c[k]) : l }}</button>
          </div>
          <label class="r"><span>{{ t('Senha do arquivo') }}</span><input v-model="c.passphrase" class="input" type="password" :placeholder="t('se houver')" /></label>
        </div>
        <button class="btn sm add" @click="s.certs.push({ host: '', cert: '', key: '', pfx: '', passphrase: '' })"><Icon name="plus" :size="12" /> {{ t('Certificado de cliente') }}</button>
      </template>
    </div>
    <template #foot>
      <button v-if="tab === 'cookies' && cookies.length" class="btn ghost" @click="remove(null)">{{ t('Apagar todos') }}</button>
      <span class="grow" />
      <button class="btn" @click="store.dialog = null">{{ tab === 'cookies' ? t('Fechar') : t('Cancelar') }}</button>
      <button v-if="tab !== 'cookies'" class="btn primary" :disabled="!s" @click="save">{{ t('Salvar') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.pane { display: flex; flex-direction: column; gap: 8px; min-height: 220px; padding-top: 14px; }
.list { max-height: 50vh; overflow: auto; border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.c { display: flex; align-items: center; gap: 10px; padding: 3px 4px 3px 12px; border-top: 1px solid var(--line); font: 12px var(--mono); }
.c:first-child { border-top: 0; }
.c > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.d { flex: none; width: 170px; color: var(--fg-3); }
.d i { color: var(--fg-4); font-style: normal; }
.c b { flex: none; max-width: 150px; }
.v { flex: 1; min-width: 0; color: var(--fg-3); user-select: text; }
.e { flex: none; color: var(--fg-4); font-size: 11px; }
.r { display: flex; align-items: center; gap: 8px; }
.r > span:first-child { flex: none; width: 130px; color: var(--fg-3); font-size: 12px; }
.r > .input { flex: 1; min-width: 0; }
.file { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cert { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--line-2); border-radius: 7px; }
.add { align-self: flex-start; }
.hint { color: var(--fg-4); font-size: 12px; line-height: 1.5; }
</style>
