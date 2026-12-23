<script setup lang="ts">
// The MCP server for external agents: switch, ready-to-paste client configs
// and what the agents have been doing.
import { ref, computed, watch } from 'vue'
import { ai, updateAi } from '../lib/ai'
import { copy, t } from '../lib/store'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

const fmtTime = (at: number) => new Date(at).toLocaleTimeString('pt-BR')
const m = computed(() => ai.settings!.mcp)
const port = ref<number | string>(7331) // v-model on a text input: a string once edited
const showToken = ref(false)
const client = ref('claude-code')
watch(() => m.value.port, (p) => { if (p) port.value = p }, { immediate: true })

const url = computed(() => `http://127.0.0.1:${m.value.port}/mcp`)
const auth = computed(() => `Bearer ${m.value.token}`)
const clients = computed(() => [
  { id: 'claude-code', label: 'Claude Code', where: t('Rode no terminal:') },
  { id: 'cursor', label: 'Cursor', where: t('Em ~/.cursor/mcp.json (ou .cursor/mcp.json do projeto):') },
  { id: 'vscode', label: 'VS Code', where: t('Em .vscode/mcp.json do projeto (ou no mcp.json do usuário):') },
  { id: 'desktop', label: 'Claude Desktop', where: t('Em claude_desktop_config.json (precisa do Node.js; usa a ponte mcp-remote):') },
  { id: 'other', label: t('Outro'), where: t('Qualquer cliente MCP com transporte HTTP (Streamable HTTP):') },
])
const snippet = computed(() => {
  const u = url.value
  const h = auth.value
  switch (client.value) {
    case 'claude-code':
      return `claude mcp add --transport http flint ${u} --header "Authorization: ${h}"`
    case 'cursor':
      return JSON.stringify({ mcpServers: { flint: { url: u, headers: { Authorization: h } } } }, null, 2)
    case 'vscode':
      return JSON.stringify({ servers: { flint: { type: 'http', url: u, headers: { Authorization: h } } } }, null, 2)
    case 'desktop':
      return JSON.stringify({ mcpServers: { flint: { command: 'npx', args: ['-y', 'mcp-remote', u, '--header', 'Authorization:${AUTH_HEADER}'], env: { AUTH_HEADER: h } } } }, null, 2)
    default:
      return `URL:    ${u}\nHeader: Authorization: ${h}`
  }
})

async function toggleMcp() {
  await updateAi({ mcp: { enabled: !m.value.enabled } })
}
async function savePort() {
  if (Number(port.value) !== m.value.port) await updateAi({ mcp: { port: Number(port.value) } })
}
async function regenerate() {
  if (!confirm(t('Gerar um novo token? Os agentes configurados com o token atual deixam de conectar até você atualizar a configuração deles.'))) return
  await updateAi({ regenerateToken: true })
}

function statusLabel(s: string) {
  switch (s) {
    case 'running': return t('rodando')
    case 'ok': return 'ok'
    case 'error': return t('erro')
    case 'pending': return t('aguardando aprovação')
    case 'approved': return t('aprovado')
    case 'rejected': return t('recusado')
    default: return s
  }
}
</script>

<template>
  <Modal :title="t('Agentes externos (MCP)')" width="760px" @close="ai.dialog = null">
    <!-- MCP ------------------------------------------------------------------>
    <div class="pane">
      <p class="lead">{{ t('Deixa agentes como Claude Code, Cursor e Claude Desktop usarem as suas requisições e ambientes enquanto o Flint está aberto. Leituras vão direto; o que pode alterar dados aparece aqui para você aprovar.') }}</p>

      <div class="mcp-head">
        <label class="switch">
          <input type="checkbox" :checked="m.enabled" @change="toggleMcp" />
          <span>{{ t('Servidor MCP') }}</span>
        </label>
        <span class="status" :class="{ on: ai.mcp.running, err: ai.mcp.error }">
          <template v-if="ai.mcp.running">{{ t('Rodando em') }} <code>{{ ai.mcp.url }}</code></template>
          <template v-else-if="ai.mcp.error">{{ ai.mcp.error }}</template>
          <template v-else>{{ t('Desligado') }}</template>
        </span>
        <span v-if="ai.mcp.clients?.length" class="muted">· {{ t('conectados: {names}', { names: ai.mcp.clients.join(', ') }) }}</span>
      </div>

      <div class="grid2">
        <div class="field">
          <label for="mcp-port">{{ t('Porta') }}</label>
          <input id="mcp-port" v-model="port" class="input mono" inputmode="numeric" @change="savePort" @keydown.enter="savePort" />
        </div>
        <div class="field">
          <label>Token</label>
          <div class="row">
            <input class="input mono" :type="showToken ? 'text' : 'password'" :value="m.token" readonly />
            <button class="btn sm" :title="showToken ? t('Ocultar') : t('Mostrar')" @click="showToken = !showToken"><Icon name="view" :size="12" /></button>
            <button class="btn sm" :title="t('Copiar')" @click="copy(m.token!)"><Icon name="copy" :size="12" /></button>
            <button class="btn sm" :title="t('Gerar novo token')" @click="regenerate"><Icon name="refresh" :size="12" /></button>
          </div>
        </div>
      </div>

      <div class="field">
        <label>{{ t('Configurar o agente') }}</label>
        <select v-model="client" class="input pick"><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.label }}</option></select>
        <div class="hint">{{ clients.find((c) => c.id === client)!.where }}</div>
        <div class="code">
          <pre>{{ snippet }}</pre>
          <button class="btn sm" @click="copy(snippet)"><Icon name="copy" :size="12" /> {{ t('Copiar') }}</button>
        </div>
        <div class="hint">{{ t('O token deixa enviar as suas requisições: trate como uma senha. O servidor só aceita conexões deste computador.') }}</div>
      </div>
    </div>
    <!-- Activity -------------------------------------------------------------->
    <div class="field act"><label>{{ t('Atividade dos agentes') }}</label>
      <div v-if="!ai.activity.length" class="none">{{ t('Nenhuma atividade ainda.') }}</div>
      <div v-for="e in ai.activity" :key="e.id" class="entry" :class="e.status">
        <div class="entry-head">
          <span class="t">{{ fmtTime(e.at) }}</span>
          <span class="src">{{ e.source }}</span>
          <span class="tool">{{ e.tool }}</span>
          <span v-if="e.target" class="conn">{{ e.target }}</span>
          <span class="grow" />
          <span class="badge">{{ statusLabel(e.status) }}</span>
          <span v-if="e.ms != null" class="ms">{{ e.ms }} ms</span>
        </div>
        <div v-if="e.detail" class="detail">{{ e.detail }}</div>
      </div>
    </div>
    <template #foot><span class="grow" /><button class="btn" @click="ai.dialog = null">{{ t('Fechar') }}</button></template>
  </Modal>
</template>

<style scoped>
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--fg); }
.pane { display: flex; flex-direction: column; gap: 14px; min-height: 300px; }
.lead { margin: 0; color: var(--fg-2); font-size: 12.5px; line-height: 1.55; }
.row { display: flex; gap: 6px; align-items: center; }
.row .input { flex: 1; min-width: 0; }
.presets { display: flex; flex-wrap: wrap; gap: 4px; }
.hint { font-size: 11.5px; color: var(--fg-4); }
.msg { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line-2); border-radius: 6px; font-size: 12.5px; }
.msg.error { border-left: 3px solid var(--fg); }
.msg.ok { color: var(--fg-2); }
.mcp-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.switch { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; cursor: pointer; }
.switch input { accent-color: #d6d6d6; width: 15px; height: 15px; margin: 0; }
.status { font-size: 12px; color: var(--fg-3); }
.status.on { color: var(--fg); }
.status.err { color: var(--fg); font-weight: 600; }
.status code, .code pre { font-family: var(--mono); }
.grid2 { display: grid; grid-template-columns: 140px 1fr; gap: 12px; }
.code { position: relative; border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.code pre { margin: 0; padding: 10px 12px; padding-right: 90px; font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-all; user-select: text; max-height: 220px; overflow: auto; }
.code .btn { position: absolute; top: 8px; right: 8px; }
.none { color: var(--fg-4); text-align: center; padding: 40px; }
.entry { border: 1px solid var(--line-2); border-radius: 7px; background: var(--surface-1); }
.entry.rejected, .entry.error { border-left: 3px solid var(--fg-3); }
.entry.pending { border-left: 3px solid var(--fg); }
.entry-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 11.5px; color: var(--fg-3); }
.entry-head .src { color: var(--fg-2); font-weight: 600; }
.entry-head .tool { font-family: var(--mono); color: var(--fg); }
.entry-head .grow { flex: 1; }
.badge { padding: 0 6px; border-radius: 4px; background: var(--surface-4); color: var(--fg-2); font-size: 10.5px; }
.entry.pending .badge, .entry.rejected .badge, .entry.error .badge { background: var(--fg); color: var(--accent-fg); }
.sql { margin: 0; padding: 6px 10px; border-top: 1px solid var(--line-2); font: 11.5px/1.45 var(--mono); white-space: pre-wrap; word-break: break-word; max-height: 120px; overflow: auto; user-select: text; }
.detail { padding: 4px 10px 6px; font-size: 11.5px; color: var(--fg-3); }
.act { margin-top: 18px; }
.conn { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pick { width: 220px; }
</style>
