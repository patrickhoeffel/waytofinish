import { and, eq, inArray } from 'drizzle-orm'
import { createDb, dbConfigFromEnv, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault, PostgresVault, connect, policyFor, type CredentialVault } from '@weftotum/mcp'
import { CommitmentExtractor, ingestItem } from '@weftotum/agents'
import { agentActions, mcpServers, users } from '@weftotum/schema'

let shared: { db: Db; vault: CredentialVault; extractor: CommitmentExtractor } | undefined
async function deps() {
  if (!shared) {
    const { db } = await createDb(dbConfigFromEnv())
    const key = process.env.CREDENTIAL_MASTER_KEY
    const model = process.env.WEFTOTUM_EXTRACTION_MODEL
    shared = { db, vault: key ? new PostgresVault(db, key) : new MemoryVault(), extractor: new CommitmentExtractor(model ? { model } : {}) }
  }
  return shared
}

/**
 * Activities are the only place side effects happen. Workflows orchestrate; activities touch the
 * database, the model, and MCP servers.
 */

/** Pull new items from one connector. Returns plain-text items for the extractor. */
export type FetchedItem = { externalId: string; externalUrl?: string; observedAt: string; text: string; raw?: unknown }

export async function fetchNewItems(input: { userId: string; serverId: string }): Promise<FetchedItem[]> {
  const { db, vault } = await deps()
  const [server] = await db.select().from(mcpServers).where(and(eq(mcpServers.id, input.serverId), eq(mcpServers.userId, input.userId))).limit(1)
  if (!server || server.status !== 'connected') return []
  const client = await connect({ id: server.id, userId: input.userId, transport: server.transport, endpoint: server.endpoint }, vault)
  try {
    // Connector-specific "list recent" tools are mapped per catalog slug. Until a connector is
    // wired, this is a no-op that still exercises the workflow and the handshake.
    return []
  } finally {
    await client.close()
    await db.update(mcpServers).set({ lastSyncedAt: new Date() }).where(eq(mcpServers.id, server.id))
  }
}

/**
 * Run the extractor over one item and write proposed commitments to the graph.
 * Returns how many were proposed. Model errors throw so Temporal retries them; refusals and
 * unparseable output are final for that item and are logged, not retried.
 */
export async function extractAndPropose(input: { userId: string; serverId: string | null; source: string; item: FetchedItem }) {
  const { db, extractor } = await deps()
  const [u] = await db.select().from(users).where(eq(users.id, input.userId)).limit(1)
  if (!u) return 0
  const graph = new Graph(db, input.userId)
  const outcome = await ingestItem.run(
    { userId: u.id, user: { name: u.displayName, email: u.email, timezone: u.timezone }, graph, extractor },
    { serverId: input.serverId, source: input.source, ...input.item },
  )
  if (outcome.status === 'skipped') console.warn(`extract skipped ${input.item.externalId}: ${outcome.reason} ${outcome.detail ?? ''}`)
  return outcome.status === 'proposed' ? outcome.created.length : 0
}

/** Policy gate. Returns what the workflow should do with a proposed action. */
export async function decidePolicy(input: { serverId: string; toolName: string }) {
  const { db } = await deps()
  return policyFor(db, input.serverId, input.toolName)
}

/** Execute an approved action through MCP and record the result. Never called without approval. */
export async function executeAction(input: { actionId: string }) {
  const { db, vault } = await deps()
  const [action] = await db.select().from(agentActions).where(and(eq(agentActions.id, input.actionId), inArray(agentActions.status, ['approved']))).limit(1)
  if (!action || !action.serverId) throw new Error('action not approved or has no server')
  const [server] = await db.select().from(mcpServers).where(eq(mcpServers.id, action.serverId)).limit(1)
  if (!server) throw new Error('server missing')
  await db.update(agentActions).set({ status: 'executing', updatedAt: new Date() }).where(eq(agentActions.id, action.id))
  const client = await connect({ id: server.id, userId: action.userId, transport: server.transport, endpoint: server.endpoint }, vault)
  try {
    const result = await client.callTool({ name: action.toolName, arguments: action.arguments })
    await db.update(agentActions).set({ status: 'succeeded', result, executedAt: new Date(), updatedAt: new Date() }).where(eq(agentActions.id, action.id))
  } catch (err) {
    await db.update(agentActions).set({ status: 'failed', error: err instanceof Error ? err.message : String(err), updatedAt: new Date() }).where(eq(agentActions.id, action.id))
    throw err
  } finally {
    await client.close()
  }
}
