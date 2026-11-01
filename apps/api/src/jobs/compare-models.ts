import { and, desc, eq, sql } from 'drizzle-orm'
import { createDb, dbConfigFromEnv } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { PostgresVault, gmailThreadItem, googleAccessToken, loadRootEnv } from '@weftotum/mcp'
import { CommitmentExtractor, Llm, MIN_CONFIDENCE, costOf, providerOf, runWithAi, setAiDb, type LlmProvider } from '@weftotum/agents'
import { mcpServers, nodes, users } from '@weftotum/schema'

/**
 * Model comparison for mail-to-task extraction: the same recent threads through several models,
 * so a cheaper model can be chosen with evidence. Reads the superuser's own mail only (or
 * COMPARE_USER_ID), skips senders triaged as Ignore, and runs the real extractor with each model.
 * Prints one JSON line per thread and a summary line. Costs are metered under agent "compare".
 *
 *   COMPARE_MODELS=claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5 COMPARE_THREADS=30
 *
 * Any provider's model works when the app has its key: COMPARE_MODELS=claude-sonnet-5-5,gemini-3.8-flash,grok-4.7,gpt-6.1-sol
 * with GEMINI_API_KEY, XAI_API_KEY and OPENAI_API_KEY set.
 */
loadRootEnv()
const MODELS = (process.env.COMPARE_MODELS ?? 'claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5').split(',').map((m) => m.trim()).filter(Boolean)
const N = Number(process.env.COMPARE_THREADS ?? 30)
const config = dbConfigFromEnv()
const { db, close } = await createDb(config)
setAiDb(db)
const vault = new PostgresVault(db, process.env.CREDENTIAL_MASTER_KEY!)
const [u] = process.env.COMPARE_USER_ID
  ? await db.select().from(users).where(eq(users.id, process.env.COMPARE_USER_ID)).limit(1)
  : await db.select().from(users).where(eq(users.role, 'superuser')).orderBy(users.createdAt).limit(1)
if (!u) throw new Error('no user to compare for')
const graph = new Graph(db, u.id)
const servers = await db.select().from(mcpServers).where(and(eq(mcpServers.userId, u.id), eq(mcpServers.catalogSlug, 'gmail'), eq(mcpServers.status, 'connected')))
const rows = await db.select().from(nodes)
  .where(and(eq(nodes.userId, u.id), eq(nodes.kind, 'message'), sql`${nodes.props}->>'source' = 'gmail'`, sql`coalesce(${nodes.props}->>'importance','') <> 'ignore'`))
  .orderBy(desc(sql`${nodes.props}->>'observedAt'`)).limit(N * 3)
const seen = new Set<string>()
const picks = rows.filter((r) => {
  const p = r.props as { threadKey?: string; serverId?: string }
  if (!p.threadKey || seen.has(p.threadKey) || !servers.some((s) => s.id === p.serverId)) return false
  seen.add(p.threadKey); return true
}).slice(0, N)
const knownProjects = await graph.projects.forAgents()
const app = new Llm()
/** The app's provider for a model, with every call's cost added to `cost.usd` */
function counted(model: string, cost: { usd: number }): Llm {
  const id = providerOf(model)
  const p = id ? app.appProvider(id) : null
  if (!id || !p) throw new Error(`no key for ${model}`)
  const wrapped: LlmProvider = {
    id: p.id,
    structured: (r) => p.structured({ ...r, meter: (u) => { cost.usd += costOf(model, u) / 1e6; return r.meter(u) } }),
    text: (r) => p.text(r),
    chat: (r) => p.chat(r),
    listModels: (signal) => p.listModels(signal),
  }
  return new Llm({ providers: { [id]: wrapped } })
}
type Found = { title: string; due: string | null; dir: string; who: string | null; conf: number; project: string | null }
const totals = Object.fromEntries(MODELS.map((m) => [m, { usd: 0, ms: 0, found: 0, errors: 0 }]))
let threads = 0

const queue = [...picks]
const worker = async () => {
  for (let m = queue.shift(); m; m = queue.shift()) {
    const p = m.props as { threadKey: string; serverId: string; from?: string }
    const srv = servers.find((s) => s.id === p.serverId)!
    try {
      const token = await googleAccessToken(vault, u.id, srv.id)
      if (!token) continue
      const item = await gmailThreadItem({ token, threadId: p.threadKey, account: srv.label })
      if (!item) continue
      const user = { name: u.displayName, email: srv.label, timezone: u.timezone }
      const out: { subject: string; from: string | null; chars: number; models: Record<string, unknown> } = { subject: m.title.slice(0, 90), from: p.from ?? null, chars: item.text.length, models: {} }
      await Promise.all(MODELS.map(async (model) => {
        const cost = { usd: 0 }
        const t0 = Date.now()
        try {
          const r = await runWithAi({ db, userId: u.id, agent: 'compare' }, () =>
            new CommitmentExtractor({ llm: counted(model, cost), model, effort: 'medium' }).extract({ user, source: 'gmail', observedAt: item.observedAt, text: item.text, knownProjects }))
          const ms = Date.now() - t0
          const usd = cost.usd
          const found: Found[] = r.ok ? r.commitments.filter((c) => c.confidence >= MIN_CONFIDENCE).map((c) => ({ title: c.title, due: c.due_at, dir: c.direction, who: c.counterpart_name ?? c.counterpart_email, conf: c.confidence, project: c.project })) : []
          out.models[model] = { ms, usd: Number(usd.toFixed(6)), ok: r.ok, reason: r.ok ? null : r.reason, found }
          const t = totals[model]!; t.usd += usd; t.ms += ms; t.found += found.length
        } catch (e) {
          out.models[model] = { error: String(e).slice(0, 200) }; totals[model]!.errors++
        }
      }))
      threads++
      console.log(JSON.stringify({ compare: 'thread', ...out }))
    } catch (e) {
      console.error(`thread skipped: ${String(e).slice(0, 160)}`)
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
console.log(JSON.stringify({ compare: 'summary', threads, models: Object.fromEntries(Object.entries(totals).map(([m, t]) => [m, { usd: Number(t.usd.toFixed(4)), avgMs: threads ? Math.round(t.ms / threads) : 0, tasks: t.found, errors: t.errors }])) }))
await close()
