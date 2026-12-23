// Text encrypted with the OS keychain (Electron's safeStorage).
export interface Safe { isEncryptionAvailable(): boolean; encryptString(s: string): Buffer; decryptString(b: Buffer): string }

export function encrypt(safe: Safe, plain: string): string {
  if (!plain) return ''
  if (safe.isEncryptionAvailable()) return 'enc:' + safe.encryptString(plain).toString('base64')
  return 'b64:' + Buffer.from(plain, 'utf8').toString('base64')
}
export function decrypt(safe: Safe, stored: string | null | undefined): string {
  if (!stored) return ''
  if (stored.startsWith('enc:')) return safe.decryptString(Buffer.from(stored.slice(4), 'base64'))
  if (stored.startsWith('b64:')) return Buffer.from(stored.slice(4), 'base64').toString('utf8')
  return stored
}
