<script setup lang="ts">
// What an agent wants to send or change, for the user to allow. Above
// everything; one at a time, oldest first.
import { computed, nextTick, ref, watch } from 'vue'
import { ai } from '../lib/ai'
import { attempt, call, t } from '../lib/store'
import Icon from './Icon.vue'

const req = computed(() => ai.approvals[0])
const no = ref<HTMLButtonElement | null>(null)
const remember = ref(false)
// Focus starts on "Recusar": Enter right after the dialog pops up must not approve.
watch(() => req.value?.id, async (id) => {
  remember.value = false
  if (!id) return
  await nextTick()
  no.value?.focus()
}, { immediate: true })
const answer = (ok: boolean) => req.value && attempt(call('ai.decide', { id: req.value.id, ok, remember: ok && remember.value }))
</script>

<template>
  <div v-if="req" class="ap-back" @keydown.esc.prevent="answer(false)">
    <div class="ap" role="alertdialog" aria-labelledby="ap-title">
      <header>
        <Icon name="alert" :size="18" />
        <div class="h">
          <h3 id="ap-title">{{ req.kind === 'send' ? t('Enviar "{name}"?', { name: req.title }) : req.title + '?' }}</h3>
          <div class="sub"><span class="chip"><Icon name="bolt" :size="11" /> {{ req.source }}</span> {{ t('pede sua aprovação:') }} {{ req.reasons.join('; ') }}.</div>
        </div>
        <span v-if="ai.approvals.length > 1" class="more">{{ t('+{n} na fila', { n: ai.approvals.length - 1 }) }}</span>
      </header>
      <div class="body"><div class="st write">
        <div v-if="req.target" class="st-head"><span class="cmd">{{ req.target }}</span></div>
        <pre v-if="req.detail">{{ req.detail }}</pre>
      </div></div>
      <footer>
        <label v-if="req.remember" class="check rem"><input v-model="remember" type="checkbox" /> {{ t('Não perguntar de novo para {what}, até fechar o Flint', { what: req.remember }) }}</label>
        <button ref="no" class="btn" @click="answer(false)">{{ t('Recusar') }}</button>
        <button class="btn primary" @click="answer(true)">{{ req.kind === 'send' ? t('Enviar') : t('Permitir') }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.ap-back {
  position: fixed; inset: 0; z-index: 3000;
  display: grid; place-items: center;
  background: rgba(0, 0, 0, 0.6);
}
.ap {
  display: flex; flex-direction: column;
  width: min(720px, 94vw); max-height: 86vh;
  border: 1px solid var(--line-3); border-top: 3px solid var(--fg);
  border-radius: 10px;
  background: var(--surface-2);
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.7);
}
header { display: flex; align-items: flex-start; gap: 12px; padding: 16px 18px 12px; }
header > :first-child { margin-top: 2px; flex: none; }
.h { flex: 1; min-width: 0; }
h3 { margin: 0 0 6px; font-size: 15px; }
.sub { color: var(--fg-2); font-size: 12.5px; line-height: 1.7; }
.chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 0 7px; border: 1px solid var(--line-3); border-radius: 10px;
  background: var(--surface-4); color: var(--fg); font-size: 11.5px; font-weight: 600;
}
.more { flex: none; font-size: 11.5px; color: var(--fg-3); }
.body { flex: 1; min-height: 0; overflow: auto; padding: 0 18px; display: flex; flex-direction: column; gap: 8px; }
.st { border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.st.write { border-color: var(--fg-3); }
.st-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--line-2); font-size: 11.5px; }
.tag { padding: 0 6px; border-radius: 4px; background: var(--surface-4); color: var(--fg-3); font-weight: 600; text-transform: uppercase; font-size: 10px; letter-spacing: 0.05em; }
.st.write .tag { background: var(--fg); color: var(--accent-fg); }
.cmd { font: 600 11.5px var(--mono); }
.why { color: var(--fg-3); margin-left: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
pre { margin: 0; padding: 8px 10px; max-height: 220px; overflow: auto; font: 12px/1.5 var(--mono); white-space: pre-wrap; word-break: break-word; user-select: text; }
.notes { display: flex; flex-direction: column; gap: 4px; padding: 10px 18px 0; font-size: 11.5px; color: var(--fg-3); }
.notes span { display: inline-flex; align-items: center; gap: 6px; }
.warn { color: var(--fg); }
footer { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 18px 16px; }
.cmd { word-break: break-all; }
.rem { flex: 1; font-size: 12px; }
footer { align-items: center; }
</style>
