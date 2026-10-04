import { and, eq, inArray } from 'drizzle-orm'
import { createDb, dbConfigFromEnv, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault, PostgresVault, connect, policyFor, type CredentialVault } from '@weftotum/mcp'
import { ingestItem, DEFAULT_MODEL } from '@weftotum/agents'
import { agentActions, mcpServers } from '@weftotum/schema'

let shared: { db: Db; vault: CredentialVault } | undefined
async function deps() {
  if (!shared) {
    const { db } = await createDb(dbConfigFromEnv())
    const key = process.env.CREDENTIAL_MASTER_KEY
    shared = { db, vault: key ? new PostgresVault(db, key) : new MemoryVault() }
  }
  return shared
}

/**
 * Activities are the only place side effects happen. Workflows orchestrate; activities touch the
 * database, the model, and MCP servers.
 */

/** Pull new items from one connector. Returns plain-text items for the extractor. */
export async function fetchNewItems(input: { userId: string; serverId: string }): Promise<{ externalId: string; externalUrl?: string; text: string; raw?: unknown }[]> {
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

/** Run the extractor over one item and write proposed commitments to the graph. */
export async function extractAndPropose(input: { userId: string; serverId: string | null; item: { externalId: string; externalUrl?: string; text: string; raw?: unknown } }) {
  const { db } = await deps()
  const graph = new Graph(db, input.userId)
  const found = await ingestItem.run({ userId: input.userId, graph, model: DEFAULT_MODEL }, { serverId: input.serverId, ...input.item })
  for (const f of found) {
    await graph.createCommitment(
      { title: f.title, priority: f.priority, ...(f.summary ? { summary: f.summary } : {}), ...(f.dueAt ? { dueAt: f.dueAt } : {}) },
      { by: 'agent', serverId: input.serverId, externalId: input.item.externalId, ...(input.item.externalUrl ? { externalUrl: input.item.externalUrl } : {}), raw: input.item.raw },
    )
  }
  return found.length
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
