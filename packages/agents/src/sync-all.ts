import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { NEEDS_SIGN_IN, type CredentialVault } from '@weftotum/mcp'
import { mcpServers, resolvePreferences, users, type SyncAllResult } from '@weftotum/schema'
import type { CommitmentExtractor } from './extractor'
import type { MeetingPrepAgent } from './meeting-prep'
import { syncCalendar, syncConnection } from './sync'

/** The sources a sync pass reads: mail and chat through the extractor, calendars through calendar sync */
export const SYNCED_SOURCES = ['gmail', 'google-chat', 'google-calendar']

type Server = typeof mcpServers.$inferSelect

/**
 * Syncs a set of connections, a few at a time. One failing connection never stops the others;
 * a refused Google sign-in is reported by account so the caller can say "sign in again".
 * Without an extractor (no Anthropic credentials) calendars still sync and mail and chat are skipped.
 */
export async function syncServers(o: {
  db: Db
  vault: CredentialVault
  servers: Server[]
  extractor?: Pick<CommitmentExtractor, 'extract'> | undefined
  prepAgent?: Pick<MeetingPrepAgent, 'propose'> | undefined
  concurrency?: number
}): Promise<SyncAllResult> {
  const out: SyncAllResult = { connections: o.servers.length, failed: 0, fetched: 0, proposed: 0, needsSignIn: [], errors: [] }
  const queue = [...o.servers]
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try {
        let result
        if (s.catalogSlug === 'google-calendar') result = await syncCalendar({ db: o.db, vault: o.vault, userId: s.userId, server: s, prepAgent: o.prepAgent })
        else if (o.extractor) result = await syncConnection({ db: o.db, vault: o.vault, extractor: o.extractor, userId: s.userId, serverId: s.id })
        else throw new Error('reading mail and chat needs Anthropic credentials')
        out.fetched += result.fetched
        out.proposed += result.proposed
      } catch (err) {
        out.failed++
        const [row] = await o.db.select({ lastError: mcpServers.lastError }).from(mcpServers).where(eq(mcpServers.id, s.id)).limit(1)
        if (row?.lastError === NEEDS_SIGN_IN) out.needsSignIn.push(s.label)
        else out.errors.push({ account: s.label, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) })
      }
    }
  }
  await Promise.all(Array.from({ length: o.concurrency ?? 3 }, worker))
  return out
}

/** One user's synced connections: those connected, plus those waiting on "Sign in again" (reported, not tried) */
export async function userSources(db: Db, userId: string): Promise<{ connected: Server[]; needsSignIn: Server[] }> {
  const rows = await db.select().from(mcpServers).where(and(eq(mcpServers.userId, userId), inArray(mcpServers.catalogSlug, SYNCED_SOURCES)))
  return {
    connected: rows.filter((r) => r.status === 'connected'),
    needsSignIn: rows.filter((r) => r.status === 'error' && r.lastError === NEEDS_SIGN_IN),
  }
}

/**
 * The timed sync: every connected source of every active account whose owner has "Sync in the
 * background" on (Settings › Preferences). The Cloud Run Job runs it on a schedule in the cloud;
 * the local server runs it on a timer.
 */
export async function syncEveryone(o: Omit<Parameters<typeof syncServers>[0], 'servers'>): Promise<SyncAllResult & { skippedUsers: number }> {
  const rows = await o.db
    .select({ server: mcpServers, preferences: users.preferences })
    .from(mcpServers)
    .innerJoin(users, eq(users.id, mcpServers.userId))
    .where(and(eq(mcpServers.status, 'connected'), inArray(mcpServers.catalogSlug, SYNCED_SOURCES), isNull(users.disabledAt)))
  const on = rows.filter((r) => resolvePreferences(r.preferences).autoSync)
  const skippedUsers = new Set(rows.filter((r) => !resolvePreferences(r.preferences).autoSync).map((r) => r.server.userId)).size
  return { ...(await syncServers({ ...o, servers: on.map((r) => r.server) })), skippedUsers }
}
