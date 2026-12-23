<script setup lang="ts">
import { ref } from 'vue'
import { clone } from '../../shared/model.mts'
import { attempt, call, store, t } from '../lib/store'
import AuthEditor from './AuthEditor.vue'
import Modal from './Modal.vue'

const props = defineProps<{ id: string }>()
const c = ref(clone(store.doc.collections.find((x) => x.id === props.id)!))
async function save() {
  await attempt(call('collection.save', clone(c.value)))
  store.dialog = null
}
</script>

<template>
  <Modal :title="c.name" :subtitle="t('Autenticação usada pelas requisições marcadas como &quot;Da collection&quot;')" width="620px" @close="store.dialog = null">
    <AuthEditor :auth="c.auth" @change="c.auth = $event" />
    <template #foot><span class="grow" /><button class="btn" @click="store.dialog = null">{{ t('Cancelar') }}</button><button class="btn primary" @click="save">{{ t('Salvar') }}</button></template>
  </Modal>
</template>
