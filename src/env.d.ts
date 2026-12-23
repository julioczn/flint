/// <reference types="vite/client" />
import type { Bridge } from '../shared/bridge.mts'
declare global {
  interface Window { flint: Bridge }
}
export {}
