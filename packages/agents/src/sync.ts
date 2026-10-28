import { and, eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { Graph, selfAddress } from '@weftotum/graph'
import { ADAPTERS, calendarEvents, dedupeEvents, chatViaRest, connect, gmailViaRest, googleAccessToken, googleProfileName, isPreviewGated, isReauthError, loadGoogleTokens, markNeedsSignIn, type CredentialVault, type FetchedItem } from '@weftotum/mcp'
import { mcpServers, users, type SyncResult } from '@weftotum/schema'
import type { CommitmentExtractor } from './extractor'
import type { MeetingPrepAgent } from './meeting-prep'
import { ingestItem } from './index'
import { TriageClassifier, defaultTriageModel, makeIngestTriage } from './triage-classifier'
import { AiBudgetExceeded, runWithAi } from './usage'

/**
 * One pass over one connection: fetch what is new through its MCP server, run each item through
 * ingestItem, advance the cursor. Used by the Temporal poll and by "Sync now" on the Setup page.
 * The cursor (lastSyncedAt) only moves when the whole fetch succeeded, so a failed pass is retried
 * from the same point next time; items already done are skipped by the ingested_items ledger.
 */
export function syncConnection(o: Parameters<typeof syncConnectionInner>[0]) {
  // Model calls in here are metered and limited as this user's
  return reportSignIn(o.db, o.serverId, () => runWithAi({ db: o.db, userId: o.userId }, () => syncConnectionInner(o)))
}

/** A refused Google sign-in marks the connection "needs to sign in again" and says so plainly. */
async function reportSignIn<T>(db: Db, serverId: string, fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (err) {
    if (!isReauthError(err)) throw err
    await markNeedsSignIn(db, serverId)
    throw new Error('this connection needs to sign in again (Settings › Setup)')
  }
}

async function syncConnectionInner(o: {
  db: Db
  vault: CredentialVault
  extractor: Pick<CommitmentExtractor, 'extract'>
  userId: string
  serverId: string
  max?: number
  concurrency?: number
  /** Triage before extraction. Omitted: rules and history, plus the model when Anthropic credentials exist. null: off. */
  triage?: TriageClassifier | null
}): Promise<SyncResult> {
  const [server] = await o.db.select().from(mcpServers).where(and(eq(mcpServers.id, o.serverId), eq(mcpServers.userId, o.userId))).limit(1)
  if (!server) throw new Error('connection not found')
  if (server.catalogSlug === 'google-calendar') return syncCalendar({ ...o, server })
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
  const classifier = o.triage === undefined ? new TriageClassifier({ model: defaultTriageModel() }) : o.triage
  const ctx = { userId: u.id, user: { name: u.displayName, email: await selfAddress(o.db, u.id), timezone: u.timezone }, graph, extractor: o.extractor, triage: classifier ? makeIngestTriage(o.db, o.userId, classifier) : undefined }
  const result: SyncResult = { fetched: items.length, proposed: 0, duplicates: 0, skipped: 0, errors: [], via, ignored: 0, deferred: 0 }

  // A few items at a time: fast enough for "Sync now", gentle on rate limits.
  const queue = [...items]
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        const r = await ingestItem.run(ctx, { serverId: server.id, source: server.catalogSlug ?? 'custom', ...item })
        if (r.status === 'proposed') result.proposed += r.created.length
        else if (r.status === 'duplicate') result.duplicates++
        else if (r.status === 'ignored') result.ignored = (result.ignored ?? 0) + 1
        else if (r.status === 'deferred') result.deferred = (result.deferred ?? 0) + 1
        else result.skipped++
      } catch (err) {
        result.errors.push(`${item.externalId}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: o.concurrency ?? 4 }, worker))

  const ingestErrors = result.errors.length
  // Catch up on older messages the classifier has not seen yet, a bounded amount per sync
  if (classifier) {
    try {
      const t = await classifier.run(o.db, o.userId, { limit: 60 })
      result.triaged = t.classified
      result.errors.push(...t.errors.map((e) => `triage: ${e}`))
    } catch (err) {
      result.errors.push(`triage: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // New mail and chat may belong to an upcoming or recent meeting (tags from triage help, so after it)
  try { result.contextLinked = await graph.autoLinkContext() } catch (err) { result.errors.push(`context: ${err instanceof Error ? err.message : String(err)}`) }

  // Triage problems do not hold back the sync cursor; ingestion problems and deferred items do, so
  // what was left for later (out of AI allowance) is fetched again on the next sync
  if (ingestErrors === 0 && !result.deferred) {
    await o.db.update(mcpServers).set({ lastSyncedAt: startedAt, updatedAt: new Date() }).where(eq(mcpServers.id, server.id))
  }
  return result
}

/**
 * Calendar sync needs no model: every event you have not declined, from yesterday through the next
 * two weeks, is stored as an event node, and each timed one gets its own meeting task. Meetings that
 * have ended move to Completed. Events that disappear from the
 * window drop their meeting task. Reported as fetched events and newly created meeting tasks.
 */
export function syncCalendar(o: Parameters<typeof syncCalendarInner>[0]) {
  // Model calls in here are metered and limited as this user's
  return reportSignIn(o.db, o.server.id, () => runWithAi({ db: o.db, userId: o.userId }, () => syncCalendarInner(o)))
}

async function syncCalendarInner(o: {
  db: Db
  vault: CredentialVault
  userId: string
  server: typeof mcpServers.$inferSelect
  days?: number
  /** When given, upcoming meetings not yet checked get proposed prep tasks */
  prepAgent?: Pick<MeetingPrepAgent, 'propose'> | undefined
}): Promise<SyncResult> {
  const token = await googleAccessToken(o.vault, o.userId, o.server.id)
  const account = (await loadGoogleTokens(o.vault, o.userId, o.server.id))?.email ?? o.server.label
  if (!token) throw new Error('this Calendar connection needs to sign in again')
  const from = new Date(Date.now() - 86_400_000)
  from.setHours(0, 0, 0, 0)
  const to = new Date(from.getTime() + (1 + (o.days ?? 14)) * 86_400_000)
  const raw = await calendarEvents({ token, account, from, to })
  // One copy per meeting, preferring the one on your own calendar over a colleague's you subscribe to
  const events = dedupeEvents(raw)

  const graph = new Graph(o.db, o.userId)
  const seen = new Set<string>()
  const result: SyncResult = { fetched: raw.length, proposed: 0, duplicates: raw.length - events.length, skipped: 0, errors: [] }
  for (const e of events) {
    // The same recurring series repeats its iCalUID, so the instance start is part of the key
    const key = `${e.iCalUID ?? e.id}|${e.start}`
    if (seen.has(key)) { result.duplicates++; continue }
    seen.add(key)
    try {
      const r = await graph.upsertEvent({
        key, serverId: o.server.id, title: e.title, start: e.start, end: e.end, location: e.location, url: e.url,
        meetUrl: e.meetUrl, attendees: e.attendees, response: e.response, calendar: e.calendar.name,
        allDay: e.allDay, account: e.calendar.account, color: e.calendar.color, owned: e.calendar.owned,
        description: e.description, attendeeEmails: e.attendeeEmails, organizer: e.organizer, recurring: e.recurring,
      })
      if (r.created) result.proposed++
    } catch (err) {
      result.errors.push(`${e.title}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  result.skipped = await graph.retireMissingEvents(o.server.id, from, to, seen)
  await graph.completeEndedMeetings()
  // New or moved meetings may have material already waiting in the inbox
  try { result.contextLinked = await graph.autoLinkContext() } catch (err) { result.errors.push(`context: ${err instanceof Error ? err.message : String(err)}`) }
  // Prep failures do not hold back the calendar itself: the strip stays current either way
  const eventErrors = result.errors.length
  if (o.prepAgent) result.prepProposed = await proposePrep({ db: o.db, userId: o.userId, graph, agent: o.prepAgent, errors: result.errors })
  // A materials task replaces the prep agent's "read the agenda" proposals
  if (o.prepAgent) { try { await graph.syncMaterials() } catch (err) { result.errors.push(`materials: ${err instanceof Error ? err.message : String(err)}`) } }
  if (eventErrors === 0) await o.db.update(mcpServers).set({ lastSyncedAt: new Date(), updatedAt: new Date() }).where(eq(mcpServers.id, o.server.id))
  return result
}

/**
 * Runs the meeting-prep agent over every upcoming meeting it has not checked yet (new ones and any
 * missed earlier), three at a time. A definite answer, including "no prep" or a refusal, marks the
 * meeting checked; a thrown error leaves it for the next sync.
 */
export function proposePrep(o: Parameters<typeof proposePrepInner>[0]) {
  // Model calls in here are metered and limited as this user's
  return runWithAi({ db: o.db, userId: o.userId }, () => proposePrepInner(o))
}

async function proposePrepInner(o: { db: Db; userId: string; graph: Graph; agent: Pick<MeetingPrepAgent, 'propose'>; errors: string[]; concurrency?: number }): Promise<number> {
  const [u] = await o.db.select().from(users).where(eq(users.id, o.userId)).limit(1)
  if (!u) return 0
  const user = { name: u.displayName, email: await selfAddress(o.db, u.id), timezone: u.timezone }
  const queue = await o.graph.meetingsNeedingPrep()
  let proposed = 0
  const worker = async () => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      // Another sync may have taken this meeting since the queue was read
      if (!(await o.graph.claimPrepCheck(m.eventId))) continue
      try {
        const r = await o.agent.propose({ user, ...m })
        if (r.ok) {
          for (const p of r.prep) {
            const due = new Date(new Date(m.start).getTime() - p.minutes_before_start * 60_000).toISOString()
            await o.graph.addLinkedTask(m.taskId, 'prep', p.title, {
              proposed: true,
              summary: p.summary,
              dueAt: due,
              props: { extractedBy: 'meeting-prep', estimatedMinutes: p.estimated_minutes },
            })
            proposed++
          }
        }
      } catch (err) {
        await o.graph.releasePrepCheck(m.eventId)
        o.errors.push(`prep for ${m.title}: ${err instanceof Error ? err.message : String(err)}`)
        // Out of AI allowance: the rest wait for the next sync after it resets
        if (err instanceof AiBudgetExceeded) { queue.length = 0; return }
      }
    }
  }
  await Promise.all(Array.from({ length: o.concurrency ?? 3 }, worker))
  return proposed
}
