import { and, eq, inArray } from 'drizzle-orm'
import { createDb, dbConfigFromEnv, type Db } from '@weftotum/db'
import { MemoryVault, PostgresVault, connect, policyFor, type CredentialVault } from '@weftotum/mcp'
import { CommitmentExtractor, syncConnection } from '@weftotum/agents'
import { agentActions, mcpServers } from '@weftotum/schema'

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
/**
 * One poll of one connection: fetch through its MCP server, extract, write proposed commitments.
 * Shared with "Sync now" on the Setup page so both paths behave the same.
 */
export async function syncOne(input: { userId: string; serverId: string }) {
  const { db, vault, extractor } = await deps()
  const r = await syncConnection({ db, vault, extractor, userId: input.userId, serverId: input.serverId })
  if (r.errors.length) throw new Error(`sync had ${r.errors.length} failed items: ${r.errors.slice(0, 3).join('; ')}`)
  return r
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
