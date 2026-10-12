import { decryptParts, encryptParts, keyFromBase64 } from './crypto'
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
    this.key = keyFromBase64(masterKeyBase64, 'CREDENTIAL_MASTER_KEY')
  }

  async put(userId: string, serverId: string, secret: Secret) {
    const { ciphertext, nonce } = encryptParts(this.key, secret.value)
    await this.db
      .insert(credentials)
      .values({
        userId,
        serverId,
        kind: secret.kind,
        ciphertext,
        nonce,
        expiresAt: secret.expiresAt ?? null,
      })
      .onConflictDoUpdate({
        target: [credentials.serverId, credentials.kind],
        set: { ciphertext, nonce, expiresAt: secret.expiresAt ?? null, updatedAt: new Date() },
      })
  }

  async get(userId: string, serverId: string, kind: string): Promise<Secret | null> {
    const [row] = await this.db
      .select()
      .from(credentials)
      .where(and(eq(credentials.userId, userId), eq(credentials.serverId, serverId), eq(credentials.kind, kind)))
      .limit(1)
    if (!row) return null
    const value = decryptParts(this.key, row.ciphertext, row.nonce)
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
