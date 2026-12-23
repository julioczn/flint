<script setup lang="ts">
// A part of the request: always on the page, one below the other (no tabs).
import { ref, watch } from 'vue'
import Icon from './Icon.vue'
const props = defineProps<{ title: string; note?: string; open?: boolean }>()
const on = ref(!!props.open)
watch(() => props.open, (v) => { if (v) on.value = true })
</script>

<template>
  <section class="sec">
    <div class="head">
      <button class="tg" :aria-expanded="on" @click="on = !on">
        <Icon name="chevron" :size="11" class="chev" :class="{ open: on }" />
        <span class="title">{{ title }}</span>
        <span v-if="note" class="note">{{ note }}</span>
      </button>
      <slot v-if="on" name="tools" />
    </div>
    <div v-if="on" class="body"><slot /></div>
  </section>
</template>

<style scoped>
.sec { padding: 0 14px; }
.head { display: flex; align-items: center; gap: 6px; min-height: 34px; }
.tg { display: flex; align-items: center; gap: 7px; flex: 1; min-width: 0; height: 34px; padding: 0; border: 0; background: transparent; color: var(--fg-3); cursor: pointer; text-align: left; }
.tg:hover { color: var(--fg); }
.chev { transition: transform 0.12s; color: var(--fg-4); }
.chev.open { transform: rotate(90deg); }
.title { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; }
.note { font: 11px var(--mono); color: var(--fg-4); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.body { padding-bottom: 10px; }
</style>
