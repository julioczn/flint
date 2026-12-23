<script setup lang="ts">
// Tests of the response, one per row; a blank one is always waiting at the end.
import { computed } from 'vue'
import { CHECK_OF, CHECK_OPS, opsFor } from '../../shared/checks.mts'
import type { Check } from '../../shared/model.mts'
import { t } from '../lib/store'
import Icon from './Icon.vue'
import VarInput from './VarInput.vue'

const props = defineProps<{ rows: Check[] }>()
const FIRST: Record<Check['of'], Partial<Check>> = { status: { op: 'eq', value: '200' }, time: { op: 'lt', value: '1000' }, json: { op: 'exists', value: '' }, header: { op: 'exists', value: '' }, body: { op: 'has', value: '' } }
const keyOf = (of: Check['of']) => CHECK_OF.find((x) => x.id === of)!.key
const shown = computed(() => [...props.rows, null])
const ops = (of: Check['of']) => CHECK_OPS.filter((o) => opsFor(of).includes(o.id))
const add = (of: string) => { if (of) props.rows.push({ on: true, of: of as Check['of'], key: '', op: 'eq', value: '', ...FIRST[of as Check['of']] }) }
function change(c: Check, of: Check['of']) {
  Object.assign(c, { of, ...(!keyOf(of) && { key: '' }), ...(!opsFor(of).includes(c.op) && FIRST[of]) })
}
const val = (e: Event) => (e.target as HTMLSelectElement).value
</script>

<template>
  <div class="ck">
    <div v-for="(c, i) in shown" :key="i" class="row" :class="{ off: c && !c.on, blank: !c }">
      <template v-if="c">
        <input v-model="c.on" type="checkbox" :aria-label="t('Usar')" />
        <select class="of" :value="c.of" :aria-label="t('O que testar')" @change="change(c, val($event) as Check['of'])"><option v-for="o in CHECK_OF" :key="o.id" :value="o.id">{{ o.label }}</option></select>
        <div v-if="keyOf(c.of)" class="cell key"><VarInput v-model="c.key" :placeholder="c.of === 'json' ? t('Caminho, ex.: data.id') : t('Nome do header')" /></div>
        <select v-model="c.op" class="op" :aria-label="t('Comparação')"><option v-for="o in ops(c.of)" :key="o.id" :value="o.id">{{ o.label }}</option></select>
        <div class="cell"><VarInput v-if="c.op !== 'exists'" v-model="c.value" :placeholder="t('Valor')" /></div>
        <button class="x" :title="t('Remover')" @click="rows.splice(i, 1)"><Icon name="close" :size="12" /></button>
      </template>
      <select v-else class="new" value="" :aria-label="t('Novo teste')" @change="add(val($event)); ($event.target as HTMLSelectElement).value = ''">
        <option value="">{{ t('Novo teste…') }}</option><option v-for="o in CHECK_OF" :key="o.id" :value="o.id">{{ o.label }}</option>
      </select>
    </div>
  </div>
</template>

<style scoped>
.ck { border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); overflow: hidden; }
.row { display: flex; align-items: center; min-height: 31px; }
.row + .row { border-top: 1px solid var(--line); }
.row > input { flex: none; margin: 0 8px 0 10px; width: 13px; height: 13px; accent-color: #d6d6d6; }
select { height: 30px; padding: 0 6px; border: 0; border-right: 1px solid var(--line); background: transparent; color: var(--fg); font: inherit; font-size: 12px; outline: 0; cursor: pointer; }
select:focus-visible { background: var(--sel); }
select option { background: var(--surface-3); }
.of { flex: none; width: 112px; }
.op { flex: none; width: 74px; border-left: 0; }
.new { flex: 1; margin-left: 28px; border: 0; color: var(--fg-4); }
.cell { display: flex; flex: 1; align-items: center; min-width: 0; height: 30px; padding: 0 8px; }
.key { flex: 1.8; }
.cell + .op { border-left: 1px solid var(--line); }
.off .cell, .off select { opacity: 0.4; }
.x { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border: 0; background: transparent; color: var(--fg-4); cursor: pointer; opacity: 0; }
.row:hover .x, .x:focus-visible { opacity: 1; }
.x:hover { color: var(--fg); }
</style>
