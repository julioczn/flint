<script setup lang="ts">
// Name / value rows; a blank one is always waiting at the end.
import { computed } from 'vue'
import { kv } from '../../shared/model.mts'
import type { KV } from '../../shared/model.mts'
import { call, t } from '../lib/store'
import Icon from './Icon.vue'
import VarInput from './VarInput.vue'

const props = defineProps<{ rows: KV[]; files?: boolean; keyLabel?: string; valueLabel?: string }>()
const shown = computed(() => [...props.rows, null])

function set(i: number, patch: Partial<KV>) {
  if (i < props.rows.length) Object.assign(props.rows[i], patch)
  else if (patch.key || patch.value) props.rows.push({ ...kv(), ...patch })
}
async function pick(i: number) {
  const f = await call<string | null>('pickFile')
  if (f) set(i, { value: f, file: true })
}
</script>

<template>
  <div class="kv">
    <div v-for="(r, i) in shown" :key="i" class="row" :class="{ off: r && !r.on, blank: !r }">
      <input type="checkbox" :checked="r?.on ?? true" :disabled="!r" :aria-label="t('Usar')" @change="set(i, { on: ($event.target as HTMLInputElement).checked })" />
      <div class="cell k"><VarInput :model-value="r?.key || ''" :placeholder="r ? '' : keyLabel || t('Nome')" @update:model-value="set(i, { key: $event })" /></div>
      <div class="cell v">
        <button v-if="r?.file" class="file" :title="r.value" @click="pick(i)"><Icon name="file" :size="12" /> {{ r.value.split(/[\\/]/).pop() || t('Escolher arquivo…') }}</button>
        <VarInput v-else :model-value="r?.value || ''" :placeholder="r ? '' : valueLabel || t('Valor')" @update:model-value="set(i, { value: $event })" />
      </div>
      <button v-if="files && r" class="x show" :title="r.file ? t('Trocar por texto') : t('Enviar um arquivo')" @click="r.file ? (delete r.file, (r.value = '')) : pick(i)"><Icon :name="r.file ? 'type' : 'upload'" :size="12" /></button>
      <button v-if="r" class="x" :title="t('Remover')" @click="rows.splice(i, 1)"><Icon name="close" :size="12" /></button>
      <span v-else class="x" />
    </div>
  </div>
</template>

<style scoped>
.kv { border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); overflow: hidden; }
.row { display: flex; align-items: center; min-height: 30px; }
.row + .row { border-top: 1px solid var(--line); }
.row > input { flex: none; margin: 0 8px 0 10px; width: 13px; height: 13px; accent-color: #d6d6d6; }
.blank > input { visibility: hidden; }
.cell { display: flex; align-items: center; min-width: 0; height: 30px; padding: 0 8px; }
.k { flex: 2; border-right: 1px solid var(--line); padding-left: 2px; }
.v { flex: 3; }
.off .cell { opacity: 0.4; }
.file { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; height: 22px; padding: 0 8px; border: 1px solid var(--line-3); border-radius: 5px; background: var(--surface-3); font: 12px var(--mono); cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.x { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border: 0; background: transparent; color: var(--fg-4); cursor: pointer; opacity: 0; }
.x.show { opacity: 1; }
.row:hover .x, .x:focus-visible { opacity: 1; }
.x:hover { color: var(--fg); }
</style>
