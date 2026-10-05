import { and, eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { ADAPTERS, connect, gmailViaRest, googleAccessToken, isPreviewGated, loadGoogleTokens, type CredentialVault, type FetchedItem } from '@weftotum/mcp'
import { mcpServers, users, type SyncResult } from '@weftotum/schema'
import type { CommitmentExtractor } from './extractor'
import { ingestItem } from './index'

/**
 * One pass over one connection: fetch what is new through its MCP server, run each item through
 * ingestItem, advance the cursor. Used by the Temporal poll and by "Sync now" on the Setup page.
 * The cursor (lastSyncedAt) only moves when the whole fetch succeeded, so a failed pass is retried
 * from the same point next time; items already done are skipped by the ingested_items ledger.
 */
export async function syncConnection(o: {
  db: Db
  vault: CredentialVault
  extractor: Pick<CommitmentExtractor, 'extract'>
  userId: string
  serverId: string
  max?: number
  concurrency?: number
}): Promise<SyncResult> {
  const [server] = await o.db.select().from(mcpServers).where(and(eq(mcpServers.id, o.serverId), eq(mcpServers.userId, o.userId))).limit(1)
  if (!server) throw new Error('connection not found')
  const adapter = server.catalogSlug ? ADAPTERS[server.catalogSlug] : undefined
  if (!adapter) throw new Error(`no ingestion for ${server.catalogSlug ?? 'custom servers'} yet`)
  const [u] = await o.db.select().from(users).where(eq(users.id, o.userId)).limit(1)
  if (!u) throw new Error('user not found')

  const startedAt = new Date()
  const max = o.max ?? 25
  const account = (await loadGoogleTokens(o.vault, o.userId, server.id))?.email
  const opts = { since: server.lastSyncedAt, max, ...(account ? { account } : {}) }

  // Gmail: GMAIL_INGEST=auto (default) tries Google's Gmail MCP server and falls back to the Gmail
  // REST API only when Google says the project is not in the Developer Preview Program. "mcp" never
  // falls back; "rest" skips MCP. Remove the fallback once the project is enrolled.
  const gmailMode = process.env.GMAIL_INGEST ?? 'auto'
  const viaRest = async (): Promise<FetchedItem[]> => {
    const token = await googleAccessToken(o.vault, o.userId, server.id)
    if (!token) throw new Error('this Gmail connection has no Google sign-in')
    return gmailViaRest({ token, ...opts })
  }

  let items: FetchedItem[]
  let via: 'mcp' | 'gmail-api' = 'mcp'
  if (server.catalogSlug === 'gmail' && gmailMode === 'rest') {
    items = await viaRest()
    via = 'gmail-api'
  } else {
    const client = await connect({ id: server.id, userId: o.userId, transport: server.transport, endpoint: server.endpoint }, o.vault)
    try {
      items = await adapter(client, opts)
    } catch (err) {
      if (server.catalogSlug !== 'gmail' || gmailMode !== 'auto' || !isPreviewGated(err)) throw err
      items = await viaRest()
      via = 'gmail-api'
    } finally {
      await client.close()
    }
  }

  const graph = new Graph(o.db, o.userId)
  const ctx = { userId: u.id, user: { name: u.displayName, email: u.email, timezone: u.timezone }, graph, extractor: o.extractor }
  const result: SyncResult = { fetched: items.length, proposed: 0, duplicates: 0, skipped: 0, errors: [], via }

  // A few items at a time: fast enough for "Sync now", gentle on rate limits.
  const queue = [...items]
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        const r = await ingestItem.run(ctx, { serverId: server.id, source: server.catalogSlug ?? 'custom', ...item })
        if (r.status === 'proposed') result.proposed += r.created.length
        else if (r.status === 'duplicate') result.duplicates++
        else result.skipped++
      } catch (err) {
        result.errors.push(`${item.externalId}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: o.concurrency ?? 4 }, worker))

  if (result.errors.length === 0) {
    await o.db.update(mcpServers).set({ lastSyncedAt: startedAt, updatedAt: new Date() }).where(eq(mcpServers.id, server.id))
  }
  return result
}
