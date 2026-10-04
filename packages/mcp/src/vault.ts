import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { credentials } from '@weftotum/schema'

export type Secret = { kind: string; value: string; expiresAt?: Date | null }

/**
 * Where connector secrets live. Two implementations are planned:
 *  - PostgresVault: cloud mode. AES-256-GCM, keyed from CREDENTIAL_MASTER_KEY, rows in `credentials`.
 *  - KeychainVault: local/desktop mode. OS keychain via the desktop shell. Not yet implemented.
 * The MCP client only ever sees this interface.
 */
export interface CredentialVault {
  put(userId: string, serverId: string, secret: Secret): Promise<void>
  get(userId: string, serverId: string, kind: string): Promise<Secret | null>
  remove(userId: string, serverId: string, kind: string): Promise<void>
}

export class PostgresVault implements CredentialVault {
  private readonly key: Buffer
  constructor(private readonly db: Db, masterKeyBase64: string) {
    this.key = Buffer.from(masterKeyBase64, 'base64')
    if (this.key.length !== 32) throw new Error('CREDENTIAL_MASTER_KEY must decode to 32 bytes')
  }

  async put(userId: string, serverId: string, secret: Secret) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    const body = Buffer.concat([cipher.update(secret.value, 'utf8'), cipher.final()])
    const ciphertext = Buffer.concat([body, cipher.getAuthTag()]).toString('base64')
    await this.db
      .insert(credentials)
      .values({
        userId,
        serverId,
        kind: secret.kind,
        ciphertext,
        nonce: nonce.toString('base64'),
        expiresAt: secret.expiresAt ?? null,
      })
      .onConflictDoUpdate({
        target: [credentials.serverId, credentials.kind],
        set: { ciphertext, nonce: nonce.toString('base64'), expiresAt: secret.expiresAt ?? null, updatedAt: new Date() },
      })
  }

  async get(userId: string, serverId: string, kind: string): Promise<Secret | null> {
    const [row] = await this.db
      .select()
      .from(credentials)
      .where(and(eq(credentials.userId, userId), eq(credentials.serverId, serverId), eq(credentials.kind, kind)))
      .limit(1)
    if (!row) return null
    const data = Buffer.from(row.ciphertext, 'base64')
    const tag = data.subarray(data.length - 16)
    const body = data.subarray(0, data.length - 16)
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(row.nonce, 'base64'))
    decipher.setAuthTag(tag)
    const value = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
    return { kind: row.kind, value, expiresAt: row.expiresAt }
  }

  async remove(userId: string, serverId: string, kind: string) {
    await this.db
      .delete(credentials)
      .where(and(eq(credentials.userId, userId), eq(credentials.serverId, serverId), eq(credentials.kind, kind)))
  }
}

/** Handy for tests and for local mode before the keychain vault exists. Nothing persists. */
export class MemoryVault implements CredentialVault {
  private store = new Map<string, Secret>()
  private k(u: string, s: string, kind: string) { return `${u}/${s}/${kind}` }
  async put(u: string, s: string, secret: Secret) { this.store.set(this.k(u, s, secret.kind), secret) }
  async get(u: string, s: string, kind: string) { return this.store.get(this.k(u, s, kind)) ?? null }
  async remove(u: string, s: string, kind: string) { this.store.delete(this.k(u, s, kind)) }
}
