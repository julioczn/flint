<script setup lang="ts">
import { ref } from 'vue'
import { fromCurl, isCurl } from '../../shared/importers.mts'
import { attempt, call, createRequest, openRequest, store, t, toast } from '../lib/store'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const text = ref('')
async function curl() {
  const r = fromCurl(text.value)
  let name = r.url || ''
  try { name = new URL(r.url!).pathname.split('/').filter(Boolean).pop() || new URL(r.url!).host } catch {}
  store.dialog = null
  await createRequest({ ...r, name }, { rename: true })
}
async function postman() {
  const r = await attempt(call<{ requests: number; environments: number; first: string | null }>('import.postman'))
  if (!r || (!r.requests && !r.environments)) return
  store.dialog = null
  toast(t('Importei {n} requisição e {e} ambiente(s)|Importei {n} requisições e {e} ambiente(s)', { n: r.requests, e: r.environments }), 'success', 5000)
  if (r.first) openRequest(r.first)
}
</script>

<template>
  <Modal :title="t('Importar')" width="600px" @close="store.dialog = null">
    <div class="field"><label for="im">cURL</label><textarea id="im" v-model="text" class="input mono" rows="7" spellcheck="false" placeholder="curl https://api.exemplo.com/users -H 'Authorization: Bearer …'" autofocus /></div>
    <template #foot>
      <button class="btn" @click="postman"><Icon name="file" :size="13" /> {{ t('Arquivo do Postman…') }}</button><span class="grow" />
      <button class="btn primary" :disabled="!isCurl(text)" @click="curl">{{ t('Criar requisição') }}</button>
    </template>
  </Modal>
</template>

<style scoped>textarea.input { height: auto; padding: 10px; resize: vertical; line-height: 1.5; }</style>
