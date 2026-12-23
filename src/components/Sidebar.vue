<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { clone, cleanFolder, newId } from '../../shared/model.mts'
import type { Collection, Req } from '../../shared/model.mts'
import { attempt, call, copy, createRequest, deleteRequests, flush, mod, openRequest, store, t, toast } from '../lib/store'
import ContextMenu from './ContextMenu.vue'
import type { Menu, MenuEntry } from './ContextMenu.vue'
import Icon from './Icon.vue'
import { KINDS } from '../../shared/model.mts'

type Row =
  | { type: 'collection'; key: string; depth: 0; c: Collection; n: number }
  | { type: 'folder'; key: string; depth: number; collection: string; path: string; name: string }
  | { type: 'request'; key: string; depth: number; r: Req }

const filter = ref('')
const closed = reactive<Record<string, boolean>>(JSON.parse(localStorage.getItem('closed') || '{}'))
watch(closed, (v) => localStorage.setItem('closed', JSON.stringify(v)))
const toggle = (key: string) => { if (closed[key]) delete closed[key]; else closed[key] = true }
const by = (a: string, b: string) => a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' })
// The open request may be a few keystrokes ahead of the saved one.
const live = (r: Req) => (store.req?.id === r.id ? store.req : r)

const rows = computed(() => {
  const q = filter.value.trim().toLowerCase()
  const out: Row[] = []
  for (const c of [...store.doc.collections].sort((a, b) => by(a.name, b.name))) {
    const all = store.doc.requests.filter((r) => r.collection === c.id).map(live).filter((r) => !q || `${c.name} ${r.folder} ${r.name} ${r.url}`.toLowerCase().includes(q))
    if (q && !all.length) continue
    out.push({ type: 'collection', key: c.id, depth: 0, c, n: all.length })
    if (closed[c.id] && !q) continue
    const walk = (path: string, depth: number) => {
      const under = path ? path + '/' : ''
      const subs = [...new Set(all.filter((r) => r.folder.startsWith(under) && r.folder !== path).map((r) => r.folder.slice(under.length).split('/')[0]))].sort(by)
      for (const s of subs) {
        const key = `${c.id}/${under}${s}`
        out.push({ type: 'folder', key, depth, collection: c.id, path: under + s, name: s })
        if (!closed[key] || q) walk(under + s, depth + 1)
      }
      for (const r of all.filter((x) => x.folder === path).sort((a, b) => by(a.name, b.name))) out.push({ type: 'request', key: r.id, depth, r })
    }
    walk('', 1)
  }
  return out
})
const badge = (r: Req) => (r.kind === 'http' ? ({ DELETE: 'DEL', OPTIONS: 'OPT', PATCH: 'PAT' } as Record<string, string>)[r.method] || r.method : KINDS.find((k) => k.id === r.kind)!.short)

// --- names, edited in place. "pasta/nome" moves a request into the folder ---
const editing = ref<{ key: string; value: string } | null>(null)
const setInput = (el: unknown) => { if (el instanceof HTMLInputElement && document.activeElement !== el) { el.focus(); nextTick(() => el.select()) } } // v-model fills it in after this
const edit = (key: string, value: string) => { editing.value = { key, value } }
watch(() => store.renaming, async (id) => {
  if (!id) return
  store.renaming = null
  await nextTick()
  edit(id, store.doc.requests.find((r) => r.id === id)?.name || '')
}, { immediate: true })

async function saveRequest(r: Req, patch: Partial<Req>) {
  if (store.req?.id === r.id) {
    Object.assign(store.req, patch)
    return flush()
  }
  await attempt(call('request.save', { ...clone(r), ...patch }))
}
async function commit(row: Row) {
  const e = editing.value
  editing.value = null
  const value = e?.value.trim()
  if (!e || !value) return
  if (row.type === 'collection') await attempt(call('collection.save', { ...clone(row.c), name: value }))
  else if (row.type === 'request') {
    const parts = cleanFolder(value).split('/')
    const name = parts.pop() || value
    await saveRequest(row.r, { name, ...(parts.length && { folder: [row.r.folder, ...parts].filter(Boolean).join('/') }) })
  } else {
    const parent = row.path.split('/').slice(0, -1).join('/')
    const to = cleanFolder(`${parent}/${value}`)
    for (const r of inFolder(row)) await saveRequest(r, { folder: to + r.folder.slice(row.path.length) })
  }
}
const inFolder = (f: { collection: string; path: string }) => store.doc.requests.filter((r) => r.collection === f.collection && (r.folder === f.path || r.folder.startsWith(f.path + '/')))

async function newCollection() {
  const c = await attempt(call<Collection>('collection.save', { name: t('Nova collection') }))
  if (c) { await nextTick(); edit(c.id, c.name) }
}

// --- drag a request to a folder or collection ---
const drag = ref<Req | null>(null)
const over = ref('')
async function drop(row: Row) {
  const r = drag.value
  drag.value = null
  over.value = ''
  if (!r) return
  const to = row.type === 'collection' ? { collection: row.c.id, folder: '' } : row.type === 'folder' ? { collection: row.collection, folder: row.path } : { collection: row.r.collection, folder: row.r.folder }
  if (to.collection !== r.collection || to.folder !== r.folder) await saveRequest(r, to)
}

async function exportTo(kind: 'postman' | 'folder', id: string) {
  await flush()
  const r = await attempt(call<string | { file: string; skipped: number } | null>(`export.${kind}`, id))
  if (!r) return
  const { file, skipped } = typeof r === 'string' ? { file: r, skipped: 0 } : r
  toast(t('Salvo em {file}, sem os segredos', { file }) + (skipped ? '. ' + t('{n} requisição ficou de fora: o Postman não lê esse protocolo em arquivo|{n} requisições ficaram de fora: o Postman não lê esses protocolos em arquivo', { n: skipped }) : ''), 'success', skipped ? 7000 : 4000)
}

const menu = ref<Menu | null>(null)
function openMenu(e: MouseEvent, row: Row) {
  let items: MenuEntry[]
  if (row.type === 'request') {
    const r = row.r
    items = [
      { label: t('Renomear'), icon: 'edit', hint: t('pasta/nome move'), run: () => edit(r.id, r.name) },
      { label: t('Duplicar'), icon: 'copy', run: () => createRequest({ ...clone(r), id: newId(), name: t('{name} (cópia)', { name: r.name }) }) },
      !['grpc', 'ws', 'socketio'].includes(r.kind) && { label: t('Copiar como cURL'), icon: 'code', run: async () => { const c = await attempt(call<string>('code', { request: r, lang: 'curl' })); if (c) copy(c) } },
      { sep: true },
      { label: t('Excluir'), icon: 'trash', danger: true, run: () => deleteRequests([r.id]) },
    ]
  } else if (row.type === 'folder') {
    items = [
      { label: t('Nova requisição aqui'), icon: 'plus', run: () => createRequest({ collection: row.collection, folder: row.path }, { rename: true }) },
      { label: t('Rodar a pasta…'), icon: 'play', run: () => { store.dialog = { type: 'run', collection: row.collection, folder: row.path } } },
      { label: t('Renomear pasta'), icon: 'edit', run: () => edit(row.key, row.name) },
      { sep: true },
      { label: t('Excluir pasta'), icon: 'trash', danger: true, run: () => deleteRequests(inFolder(row).map((r) => r.id)) },
    ]
  } else {
    const c = row.c
    items = [
      { label: t('Nova requisição aqui'), icon: 'plus', run: () => createRequest({ collection: c.id, folder: '' }, { rename: true }) },
      { label: t('Rodar a collection…'), icon: 'play', run: () => { store.dialog = { type: 'run', collection: c.id, folder: '' } } },
      { label: t('Autenticação da collection'), icon: 'lock', run: () => { store.dialog = { type: 'collection', id: c.id } } },
      { label: t('Renomear'), icon: 'edit', run: () => edit(c.id, c.name) },
      { sep: true },
      { label: t('Exportar para o Postman…'), icon: 'export', run: () => exportTo('postman', c.id) },
      { label: t('Exportar como pasta…'), icon: 'folder', hint: 'YAML', run: () => exportTo('folder', c.id) },
      { sep: true },
      { label: t('Excluir collection'), icon: 'trash', danger: true, run: async () => {
        const n = store.doc.requests.filter((r) => r.collection === c.id).length
        if (n && !confirm(t('Excluir "{name}" com {n} requisição? Não dá para desfazer.|Excluir "{name}" com {n} requisições? Não dá para desfazer.', { name: c.name, n }))) return
        await attempt(call('collection.delete', c.id))
        toast(t('Collection excluída'))
      } },
    ]
  }
  menu.value = { x: e.clientX, y: e.clientY, items }
}
</script>

<template>
  <div class="sb">
    <div class="head">
      <span class="label">Collections</span>
      <button class="btn ghost icon sm" :title="t('Importar')" @click="store.dialog = { type: 'import' }"><Icon name="import" :size="14" /></button>
      <button class="btn ghost icon sm" :title="t('Nova collection')" @click="newCollection"><Icon name="folder" :size="14" /></button>
      <button class="btn ghost icon sm" :title="`${t('Nova requisição')} (${mod}N)`" @click="createRequest({}, { rename: true })"><Icon name="plus" :size="15" /></button>
    </div>
    <div class="search"><Icon name="filter" :size="13" /><input v-model="filter" :placeholder="t('Filtrar')" spellcheck="false" @keydown.esc="filter = ''" /></div>

    <div class="tree">
      <div v-for="row in rows" :key="row.key" class="row" :class="[row.type, { on: row.type === 'request' && row.r.id === store.req?.id, over: over === row.key }]"
           :style="{ paddingLeft: 6 + row.depth * 12 + 'px' }" :draggable="row.type === 'request' && editing?.key !== row.key" role="button" tabindex="0"
           @click="row.type === 'request' ? openRequest(row.r.id) : toggle(row.key)" @keydown.enter.self="row.type === 'request' ? openRequest(row.r.id) : toggle(row.key)"
           @dblclick="row.type === 'request' && edit(row.key, row.r.name)" @contextmenu.prevent="openMenu($event, row)"
           @dragstart="row.type === 'request' && (drag = row.r)" @dragend="drag = null; over = ''" @dragover.prevent="over = row.key" @drop.prevent="drop(row)">
        <span v-if="row.type === 'request'" class="verb">{{ badge(row.r) }}</span>
        <Icon v-else name="chevron" :size="11" class="chev" :class="{ open: !closed[row.key] || filter }" />
        <Icon v-if="row.type === 'folder'" name="folder" :size="13" class="fi" />
        <input v-if="editing?.key === row.key" :ref="setInput" v-model="editing.value" class="name-in" spellcheck="false" @click.stop @dblclick.stop @keydown.enter.stop="commit(row)" @keydown.esc.stop="editing = null" @blur="commit(row)" />
        <span v-else class="name">{{ row.type === 'collection' ? row.c.name : row.type === 'folder' ? row.name : row.r.name || row.r.url || t('Sem nome') }}</span>
        <button class="more" :title="t('Ações')" @click.stop="openMenu($event, row)"><Icon name="more" :size="14" /></button>
      </div>
      <div v-if="!rows.length" class="none">{{ filter ? t('Nada encontrado') : t('Nenhuma collection ainda') }}</div>
    </div>
    <ContextMenu :menu="menu" @close="menu = null" />
  </div>
</template>

<style scoped>
.sb { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.head { display: flex; align-items: center; height: 40px; padding: 0 8px 0 14px; }
.label { flex: 1; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-2); }
.search { display: flex; align-items: center; gap: 8px; margin: 0 10px 8px; padding: 0 8px; height: 28px; border: 1px solid var(--line-2); border-radius: var(--radius); background: var(--surface-2); color: var(--fg-4); }
.search:focus-within { border-color: var(--fg-4); color: var(--fg-2); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--fg); }
.search input::placeholder { color: var(--fg-4); }
.tree { flex: 1; overflow: auto; padding: 0 6px 16px; }
.row { display: flex; align-items: center; gap: 7px; height: 27px; padding-right: 2px; border-radius: 5px; color: var(--fg-2); cursor: pointer; outline: 0; }
.row:hover { background: var(--sel); color: var(--fg); }
.row:focus-visible { box-shadow: inset 0 0 0 1px var(--focus); }
.row.on { background: var(--sel-2); color: var(--fg); }
.row.over { box-shadow: inset 0 0 0 1px var(--fg-4); }
.collection { margin-top: 4px; font-weight: 600; color: var(--fg); }
.chev { transition: transform 0.12s; color: var(--fg-4); }
.chev.open { transform: rotate(90deg); }
.fi { color: var(--fg-4); }
.verb { flex: none; width: 34px; font: 700 9.5px var(--mono); color: var(--fg-4); text-align: right; }
.row.on .verb { color: var(--fg-2); }
.name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.name-in { flex: 1; min-width: 0; height: 21px; padding: 0 5px; border: 1px solid var(--fg-4); border-radius: 4px; outline: 0; background: var(--bg); font-weight: 400; user-select: text; }
.more { display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 4px; background: transparent; color: var(--fg-3); cursor: pointer; opacity: 0; }
.row:hover .more, .more:focus-visible { opacity: 1; }
.more:hover { background: var(--sel-2); color: var(--fg); }
.none { padding: 20px; text-align: center; color: var(--fg-4); }
</style>
