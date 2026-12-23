import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from '../shared/bridge.mts'

// One per kind of event the window follows.
ipcRenderer.setMaxListeners(50)

const bridge: Bridge = {
  // Errors cross as { error }: Electron's own prefix ("Error invoking remote method…") never shows.
  async call(name, args) {
    const r = await ipcRenderer.invoke('call', name, args)
    if (r.error !== undefined) throw new Error(r.error)
    return r.value
  },
  on(event, fn) {
    const h = (_e: unknown, name: string, payload: unknown) => { if (name === event) fn(payload) }
    ipcRenderer.on('event', h)
    return () => ipcRenderer.off('event', h)
  },
  platform: process.platform,
}
contextBridge.exposeInMainWorld('flint', bridge)
