import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * AES-256-GCM for small secrets at rest (connector credentials, the user's own contact). One sealed
 * value is base64(nonce(12) | ciphertext | tag(16)).
 */
export function keyFromBase64(base64: string, name = 'key'): Buffer {
  const key = Buffer.from(base64, 'base64')
  if (key.length !== 32) throw new Error(`${name} must decode to 32 bytes`)
  return key
}

/** CREDENTIAL_MASTER_KEY as a key, or null when it is not set (local runs without persistence) */
export function masterKeyFromEnv(env: Record<string, string | undefined> = process.env): Buffer | null {
  const v = env.CREDENTIAL_MASTER_KEY
  return v ? keyFromBase64(v, 'CREDENTIAL_MASTER_KEY') : null
}

export function encryptParts(key: Buffer, plaintext: string): { ciphertext: string; nonce: string } {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]).toString('base64'), nonce: nonce.toString('base64') }
}

export function decryptParts(key: Buffer, ciphertextB64: string, nonceB64: string): string {
  const data = Buffer.from(ciphertextB64, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonceB64, 'base64'))
  decipher.setAuthTag(data.subarray(data.length - 16))
  return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8')
}

/** One self-contained sealed string */
export function sealString(key: Buffer, plaintext: string): string {
  const { ciphertext, nonce } = encryptParts(key, plaintext)
  return `${nonce}.${ciphertext}`
}

/** Opens a sealed string; null if it was sealed with another key or tampered with */
export function openString(key: Buffer, sealed: string): string | null {
  const dot = sealed.indexOf('.')
  if (dot < 0) return null
  try { return decryptParts(key, sealed.slice(dot + 1), sealed.slice(0, dot)) } catch { return null }
}
