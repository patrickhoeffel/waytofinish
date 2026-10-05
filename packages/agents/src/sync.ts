import { and, eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { ADAPTERS, chatViaRest, connect, gmailViaRest, googleAccessToken, googleProfileName, isPreviewGated, loadGoogleTokens, type CredentialVault, type FetchedItem } from '@weftotum/mcp'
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
  let [u] = await o.db.select().from(users).where(eq(users.id, o.userId)).limit(1)
  if (!u) throw new Error('user not found')
  // The user's own name lets the extractor tell "I" from others and lets chat channels leave you out
  if (!u.displayName && server.catalogSlug && ['gmail', 'google-chat'].includes(server.catalogSlug)) {
    const token = await googleAccessToken(o.vault, o.userId, server.id).catch(() => null)
    const name = token ? await googleProfileName(token).catch(() => null) : null
    if (name) [u] = await o.db.update(users).set({ displayName: name }).where(eq(users.id, u.id)).returning()
    if (!u) throw new Error('user not found')
  }

  const startedAt = new Date()
  const max = o.max ?? 25
  const account = (await loadGoogleTokens(o.vault, o.userId, server.id))?.email
  const opts = { since: server.lastSyncedAt, max, ...(account ? { account } : {}) }

  // Google's Gmail and Chat MCP servers require the Developer Preview Program. GMAIL_INGEST /
  // CHAT_INGEST = auto (default) try MCP and fall back to the product's REST API only when Google says
  // the project is not enrolled; "mcp" never falls back; "rest" skips MCP. Remove once enrolled.
  const fallbacks: Record<string, { mode: string; via: 'gmail-api' | 'chat-api'; run: (token: string) => Promise<FetchedItem[]> }> = {
    gmail: { mode: process.env.GMAIL_INGEST ?? 'auto', via: 'gmail-api', run: (token) => gmailViaRest({ token, ...opts }) },
    'google-chat': { mode: process.env.CHAT_INGEST ?? 'auto', via: 'chat-api', run: (token) => chatViaRest({ token, ...opts }) },
  }
  const fallback = server.catalogSlug ? fallbacks[server.catalogSlug] : undefined
  const viaRest = async (): Promise<FetchedItem[]> => {
    const token = await googleAccessToken(o.vault, o.userId, server.id)
    if (!token || !fallback) throw new Error('this connection has no Google sign-in')
    return fallback.run(token)
  }

  let items: FetchedItem[]
  let via: 'mcp' | 'gmail-api' | 'chat-api' = 'mcp'
  if (fallback?.mode === 'rest') {
    items = await viaRest()
    via = fallback.via
  } else {
    const client = await connect({ id: server.id, userId: o.userId, transport: server.transport, endpoint: server.endpoint }, o.vault)
    try {
      items = await adapter(client, opts)
    } catch (err) {
      if (!fallback || fallback.mode !== 'auto' || !isPreviewGated(err)) throw err
      items = await viaRest()
      via = fallback.via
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
