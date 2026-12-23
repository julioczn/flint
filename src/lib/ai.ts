// Window side of the AI features: settings, MCP status, approvals, activity
// and the chat. The work happens in the main process (electron/ai/).
import { reactive } from 'vue'
import { bridge, call, flush, t } from './store'

export interface AiSettings {
  mcp: { enabled: boolean; port: number; token: string }
  assistant: { provider: string; model: string; baseUrl: string; keyIds: string[] }
}
export interface McpStatus { running: boolean; port: number | null; url: string | null; error: string | null; clients: string[] }
export interface Approval { id: string; source: string; kind: 'send' | 'edit'; title: string; target: string; detail: string; reasons: string[]; remember?: string }
export interface ActivityEntry { id: string; at: number; source: string; tool: string; target: string | null; status: string; detail?: string; ms?: number }
export type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; input: any; done: boolean; ok?: boolean; status?: string; text?: string }
  | { type: 'note'; text: string }
  | { type: 'error'; text: string }
export type ChatItem = { role: 'user'; text: string } | { role: 'assistant'; parts: ChatPart[] }
type ChatEvent = { convId: string } & (
  | { type: 'start' }
  | { type: 'status'; text: string }
  | { type: 'text'; delta: string }
  | { type: 'tool'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; ok: boolean; status?: string; text?: string }
  | { type: 'done'; stopped?: boolean }
  | { type: 'error'; message: string })

const newChat = () => ({ id: crypto.randomUUID(), items: [] as ChatItem[], busy: false, status: '' })
export const ai = reactive({
  settings: null as AiSettings | null,
  mcp: { running: false, port: null, url: null, error: null, clients: [] } as McpStatus,
  approvals: [] as Approval[],
  activity: [] as ActivityEntry[],
  panel: false,
  dialog: null as null | 'assistant' | 'mcp',
  chat: newChat(),
})

// Same rule as the main process (electron/ai/hub.cts keyId): one key per destination.
export function keyIdOf(provider: string, baseUrl: string): string {
  if (provider === 'anthropic') return 'anthropic'
  try { return 'openai:' + new URL(baseUrl).origin } catch { return 'openai:' + (baseUrl || '') }
}

export async function initAi() {
  bridge.on('ai:approval', (r: Approval) => { if (!ai.approvals.some((a) => a.id === r.id)) ai.approvals.push(r) })
  bridge.on('ai:approvalDone', ({ id }: { id: string }) => { ai.approvals = ai.approvals.filter((a) => a.id !== id) })
  bridge.on('ai:activity', (e: ActivityEntry) => {
    const i = ai.activity.findIndex((x) => x.id === e.id)
    if (i >= 0) ai.activity.splice(i, 1, e)
    else ai.activity = [e, ...ai.activity].slice(0, 200)
  })
  bridge.on('ai:mcp', (s: McpStatus) => { ai.mcp = s })
  bridge.on('ai:chat', onChat)
  Object.assign(ai, await call('ai'))
}
export async function updateAi(patch: unknown) {
  Object.assign(ai, await call('ai.update', patch))
}

function onChat(ev: ChatEvent) {
  if (ev.convId !== ai.chat.id) return
  const items = ai.chat.items
  const last = items[items.length - 1]
  const parts = () => {
    if (last?.role === 'assistant') return last.parts
    items.push({ role: 'assistant', parts: [] })
    return (items[items.length - 1] as Extract<ChatItem, { role: 'assistant' }>).parts
  }
  ai.chat.status = ev.type === 'status' ? ev.text : ''
  if (ev.type === 'start') parts()
  else if (ev.type === 'text') {
    const p = parts()
    const end = p[p.length - 1]
    if (end?.type === 'text') end.text += ev.delta
    else p.push({ type: 'text', text: ev.delta })
  } else if (ev.type === 'tool') parts().push({ type: 'tool', id: ev.id, name: ev.name, input: ev.input, done: false })
  else if (ev.type === 'tool_result') {
    const p = parts().find((x) => x.type === 'tool' && x.id === ev.id)
    if (p) Object.assign(p, { done: true, ok: ev.ok, status: ev.status, text: ev.text })
  } else if (ev.type === 'done') {
    ai.chat.busy = false
    if (ev.stopped) parts().push({ type: 'note', text: t('Interrompido.') })
  } else if (ev.type === 'error') {
    ai.chat.busy = false
    parts().push({ type: 'error', text: ev.message })
  }
}

export async function ask(text: string) {
  text = text.trim()
  if (!text || ai.chat.busy) return
  ai.panel = true
  await flush() // the assistant sees the request as it is on screen
  ai.chat.items.push({ role: 'user', text })
  ai.chat.busy = true
  ai.chat.status = t('enviando…')
  const convId = ai.chat.id
  try {
    await call('ai.send', { convId, text })
  } catch (e) {
    onChat({ convId, type: 'error', message: e.message })
  }
}
export function resetChat() {
  call('ai.reset', ai.chat.id)
  ai.chat = newChat()
}
