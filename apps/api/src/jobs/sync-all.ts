import { and, eq, inArray, isNull } from 'drizzle-orm'
import { createDb, dbConfigFromEnv } from '@weftotum/db'
import { PostgresVault, loadRootEnv } from '@weftotum/mcp'
import { CommitmentExtractor, MeetingPrepAgent, syncCalendar, syncConnection } from '@weftotum/agents'
import { mcpServers, users } from '@weftotum/schema'

/**
 * One scheduled pass over every connected source of every active account: mail and chat through
 * the extractor, calendars through calendar sync (and meeting prep). Run by Cloud Scheduler as a
 * Cloud Run Job every ten minutes, so syncing does not depend on anyone having the app open.
 * Logs counts only: no names, addresses or message text.
 */
loadRootEnv()
const SLUGS = ['gmail', 'google-chat', 'google-calendar']
const CONCURRENCY = Number(process.env.SYNC_CONCURRENCY ?? 3)

const config = dbConfigFromEnv()
const { db, close } = await createDb(config)
const key = process.env.CREDENTIAL_MASTER_KEY
if (!key) throw new Error('CREDENTIAL_MASTER_KEY is required: connections cannot be read without it')
const vault = new PostgresVault(db, key)
const model = process.env.WEFTOTUM_EXTRACTION_MODEL ? { model: process.env.WEFTOTUM_EXTRACTION_MODEL } : {}
const extractor = new CommitmentExtractor(model)
let prepAgent: MeetingPrepAgent | undefined
try { prepAgent = new MeetingPrepAgent(model) } catch { prepAgent = undefined }

const rows = await db
  .select({ server: mcpServers })
  .from(mcpServers)
  .innerJoin(users, eq(users.id, mcpServers.userId))
  .where(and(eq(mcpServers.status, 'connected'), inArray(mcpServers.catalogSlug, SLUGS), isNull(users.disabledAt)))

const started = Date.now()
const totals = { connections: rows.length, ok: 0, failed: 0, proposed: 0, fetched: 0 }
const queue = [...rows]
const worker = async () => {
  for (let r = queue.shift(); r; r = queue.shift()) {
    const s = r.server
    try {
      const result = s.catalogSlug === 'google-calendar'
        ? await syncCalendar({ db, vault, userId: s.userId, server: s, prepAgent })
        : await syncConnection({ db, vault, extractor, userId: s.userId, serverId: s.id })
      totals.ok++
      totals.proposed += result.proposed
      totals.fetched += result.fetched
      if (result.errors.length) console.warn(`connection ${s.id} (${s.catalogSlug}): ${result.errors.length} item errors`)
    } catch (err) {
      totals.failed++
      // The message may quote an upstream error; keep it short and never include item content
      console.error(`connection ${s.id} (${s.catalogSlug}) failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`)
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker))
console.log(JSON.stringify({ job: 'sync-all', ...totals, ms: Date.now() - started }))
await close()
// Fail the run only when nothing worked, so one broken connection does not page anyone
process.exit(totals.connections > 0 && totals.ok === 0 ? 1 : 0)
