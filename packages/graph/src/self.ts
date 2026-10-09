import { and, asc, eq, inArray } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { masterKeyFromEnv, openString } from '@weftotum/mcp'
import { mcpServers, users } from '@weftotum/schema'

/** The fixed address of the single local user; not a real mailbox */
export const LOCAL_EMAIL = 'local@weftotum.local'

/** The user's own sign-in identifier, decrypted; null if unknown or the key is missing */
export async function ownContact(db: Db, userId: string, key: Buffer | null = masterKeyFromEnv()): Promise<{ kind: 'email' | 'phone'; value: string } | null> {
  const [u] = await db.select({ email: users.email, kind: users.identifierKind, enc: users.contactEnc }).from(users).where(eq(users.id, userId)).limit(1)
  if (!u) return null
  if (u.enc && u.kind && key) {
    const value = openString(key, u.enc)
    if (value) return { kind: u.kind, value }
  }
  if (u.email && u.email !== LOCAL_EMAIL) return { kind: 'email', value: u.email }
  return null
}

/**
 * The user's own email address, for agents that need to know who "I" is: the sign-in email when it
 * is one, else the first connected Google account, else null (signed in by phone with nothing
 * connected). Agents must cope with null.
 */
export async function selfAddress(db: Db, userId: string, key: Buffer | null = masterKeyFromEnv()): Promise<string | null> {
  const contact = await ownContact(db, userId, key)
  if (contact?.kind === 'email') return contact.value
  const [first] = await db.select({ label: mcpServers.label }).from(mcpServers)
    .where(and(eq(mcpServers.userId, userId), inArray(mcpServers.catalogSlug, ['gmail', 'google-calendar', 'google-chat'])))
    .orderBy(asc(mcpServers.createdAt))
    .limit(1)
  return first?.label?.includes('@') ? first.label.toLowerCase() : null
}
