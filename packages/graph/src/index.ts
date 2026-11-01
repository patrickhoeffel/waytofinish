import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { asGoogleAccount, catalogEntry, classify, isJoinProvider } from '@weftotum/mcp'
import { Materials, type JoinProvider } from './materials'
import { Projects } from './projects'
import { Focus } from './focus'
import { Todo } from './todo-view'
import { Taskboards } from './taskboards'
import { selfAddress } from './self'
import { AUTO_LINK, SUGGEST, isCalendarNotice, scoreLink, words as contextWords, type ScoreEvent, type ScoreMessage, type ScoreOptions } from './context'
import {
  commitments,
  edges,
  ingestedItems,
  mcpServers,
  users,
  nodes,
  sources,
  type CommitmentStatus,
  type CommitmentView,
  type CreateCommitment,
  type DocumentView,
  type MeetingMessages,
  type MeetingRef,
  type MessageMeetings,
  type MessageView,
  type SourceGroup,
  type SourceGrouping,
  type TargetGroup,
  type TaskContext,
  type UpdateCommitment,
  extractDue,
} from '@weftotum/schema'

const OPEN: CommitmentStatus[] = ['proposed', 'open', 'in_progress', 'waiting']
const ALL: CommitmentStatus[] = ['proposed', 'open', 'in_progress', 'waiting', 'done', 'dropped']

/** A calendar event as calendar sync hands it to the graph. */
export type EventInput = {
  /** Stable across syncs: the iCalUID plus start for recurring instances */
  key: string
  serverId: string
  title: string
  start: string
  end: string
  location: string | null
  url: string | null
  meetUrl: string | null
  attendees: number
  response: string | null
  calendar: string
  /** All-day events are stored for the strip but get no meeting task */
  allDay?: boolean
  account?: string
  color?: string | null
  /** Invite text (third-party data), other attendees, organizer, recurrence: what the prep agent reads */
  description?: string | null
  attendeeEmails?: string[]
  organizer?: string | null
  recurring?: boolean
  /** false for events on calendars other people share with you: shown on the strip, never a task */
  owned?: boolean
}
type EventProps = Omit<EventInput, 'title'> & { cancelled?: boolean; prepChecked?: boolean; dismissed?: boolean; joinUrl?: string | null; joinProvider?: JoinProvider | null; joinFrom?: string | null }

/** An upcoming meeting the prep agent has not looked at yet. */
export type MeetingForPrep = {
  eventId: string
  taskId: string
  title: string
  start: string
  end: string
  location: string | null
  attendees: number
  attendeeEmails: string[]
  organizer: string | null
  recurring: boolean
  description: string | null
}

const STOP_WORDS = new Set(['the', 'a', 'an', 'and', 'or', 'for', 'of', 'to', 'on', 'in', 'at', 'with', 'from', 're', 'fw', 'fwd', 'your', 'you', 'our', 'is', 'are', 'mtg', 'meeting', 'call', 'sync', 'update', 'weekly', 'daily', 'new', 'this', 'that'])
/** Lower-case words worth matching between a message and a meeting title. */
export const meaningfulWords = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP_WORDS.has(w)))

/** "Dana Ruiz <dana@x.com>", "dana@x.com" or "Dana Ruiz" into parts. */
export function parsePerson(s: string): { name: string | null; email: string | null } {
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  if (m) return { name: m[1]?.trim() || null, email: m[2]!.trim().toLowerCase() }
  const t = s.trim()
  if (/^[^\s@]+@[^\s@]+$/.test(t)) return { name: null, email: t.toLowerCase() }
  return { name: t || null, email: null }
}

type MessageProps = {
  source: string
  serverId: string | null
  threadKey: string
  externalId: string
  url: string | null
  from: string | null
  conversation: string | null
  snippet: string
  observedAt: string
  channel?: { id: string; name: string | null; type: 'space' | 'group' | 'dm' } | undefined
}

/**
 * Chat channel for a stored message. Older messages predate the channel field, so it is derived
 * from the message name (spaces/X/messages/Y) and the "Space: ..." / "Direct message" text.
 */
function channelOf(p: MessageProps): { id: string; name: string | null; type: 'space' | 'group' | 'dm' } | null {
  if (p.source !== 'google-chat') return null
  if (p.channel) return p.channel
  const id = p.externalId.split('/messages/')[0] ?? p.externalId
  if (p.conversation?.startsWith('Direct message')) return { id, name: null, type: 'dm' }
  const named = p.conversation?.replace(/^Space:\s*/, '') ?? null
  return named && named !== id ? { id, name: named, type: 'space' } : { id, name: null, type: 'group' }
}

/**
 * The commitments graph. Every query is scoped to one user because one person is one tenant.
 * Agents and the API both go through here; nothing else touches the graph tables directly.
 */
export class Graph {
  constructor(private readonly db: Db, private readonly userId: string) {}

  /** Attachments and links found in messages, and the meeting checklists built from them */
  private _materials: Materials | null = null
  get materials(): Materials { return (this._materials ??= new Materials(this.db, this.userId, this)) }
  private _projects?: Projects
  get projects(): Projects { return (this._projects ??= new Projects(this.db, this.userId)) }
  /** Filter and Focus: every thread, task and near meeting scored into action lanes, plus the source rings */
  focusView(now?: Date, o?: Parameters<Focus['view']>[1]) { return new Focus(this.db, this.userId, this).view(now, o) }
  /** Taskboards: named lenses over this graph */
  get taskboards(): Taskboards { return new Taskboards(this.db, this.userId, this) }
  /** The to-do list: zero or one verb-phrased task per thread, task or meeting */
  get todo(): Todo { return new Todo(this.db, this.userId, this) }

  // ---- commitments (the task list) ----

  async listCommitments(opts: { status?: CommitmentStatus[]; limit?: number } = {}): Promise<CommitmentView[]> {
    const statuses = opts.status ?? OPEN
    const rows = await this.db
      .select({ node: nodes, c: commitments })
      .from(commitments)
      .innerJoin(nodes, eq(nodes.id, commitments.nodeId))
      .where(and(eq(commitments.userId, this.userId), inArray(commitments.status, statuses)))
      .orderBy(
        ...(statuses.length === 1 && statuses[0] === 'done'
          ? [sql`${commitments.completedAt} desc nulls last`]
          : [sql`${commitments.dueAt} asc nulls last`, desc(commitments.priority), desc(nodes.updatedAt)]),
      )
      .limit(opts.limit ?? 200)
    const views = rows.map(toCommitmentView)
    if (views.length === 0) return views
    const ws = await this.loadWorkspace()
    const checklists = await this.materials.checklists(rows.map((r) => ({ id: r.node.id, props: r.node.props })))
    return views.map((v) => {
      const m = ws.taskMeeting(v.id)
      const msg = ws.out(v.id, 'mentioned_in').map((id) => ws.messageView(id)).find((x) => !!x)
      return {
        ...v, source: ws.taskSystem(v.id), project: ws.taskProject(v.id)?.name ?? null, projectId: ws.taskProject(v.id)?.id ?? null, kind: m?.kind ?? 'task', meetingId: m?.eventId ?? null, meetingTitle: m?.title ?? null,
        regarding: msg ? { messageId: msg.id, title: msg.title } : null,
        ...(checklists.has(v.id) ? { checklist: checklists.get(v.id)! } : {}),
      }
    })
  }

  async getCommitment(id: string): Promise<CommitmentView | null> {
    const row = await this.db
      .select({ node: nodes, c: commitments })
      .from(commitments)
      .innerJoin(nodes, eq(nodes.id, commitments.nodeId))
      .where(and(eq(commitments.userId, this.userId), eq(commitments.nodeId, id)))
      .limit(1)
    return row[0] ? toCommitmentView(row[0]) : null
  }

  /**
   * A commitment created by the user directly is `open`. One extracted by an agent is `proposed`
   * until the user accepts it. The caller says which.
   */
  async createCommitment(
    input: CreateCommitment,
    origin: { by: 'user' } | { by: 'agent'; serverId: string | null; externalId: string; externalUrl?: string; raw?: unknown; props?: Record<string, unknown> },
  ): Promise<CommitmentView> {
    if (origin.by === 'user') input = { ...input, ...(await this.dueFromTitle(input.title)) }
    return this.db.transaction(async (tx) => {
      const [node] = await tx
        .insert(nodes)
        .values({ userId: this.userId, kind: 'commitment', title: input.title, summary: input.summary ?? null, props: origin.by === 'agent' ? (origin.props ?? {}) : {} })
        .returning()
      if (!node) throw new Error('insert returned no node')
      const [c] = await tx
        .insert(commitments)
        .values({
          nodeId: node.id,
          userId: this.userId,
          status: origin.by === 'user' ? 'open' : 'proposed',
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          priority: input.priority,
        })
        .returning()
      if (!c) throw new Error('insert returned no commitment')
      if (origin.by === 'agent') {
        await tx.insert(sources).values({
          userId: this.userId,
          nodeId: node.id,
          serverId: origin.serverId,
          externalId: origin.externalId,
          externalUrl: origin.externalUrl ?? null,
          raw: origin.raw ?? null,
        })
      }
      return toCommitmentView({ node, c })
    })
  }

  async updateCommitment(id: string, patch: UpdateCommitment): Promise<CommitmentView | null> {
    const existing = await this.getCommitment(id)
    if (!existing) return null
    if (patch.title !== undefined) patch = { ...patch, ...(await this.dueFromTitle(patch.title)) }
    await this.db.transaction(async (tx) => {
      if (patch.title !== undefined || patch.summary !== undefined) {
        await tx
          .update(nodes)
          .set({
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(nodes.id, id), eq(nodes.userId, this.userId)))
      }
      const statusPatch =
        patch.status !== undefined
          ? { status: patch.status, completedAt: patch.status === 'done' ? new Date() : null }
          : {}
      await tx
        .update(commitments)
        .set({
          ...statusPatch,
          ...(patch.dueAt !== undefined ? { dueAt: patch.dueAt ? new Date(patch.dueAt) : null } : {}),
          ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(commitments.nodeId, id), eq(commitments.userId, this.userId)))
    })
    if (patch.projectId !== undefined && !(await this.projects.setTaskProject(id, patch.projectId))) return null
    return this.getCommitment(id)
  }

  /**
   * "Due by Friday 3pm" typed into a task's title becomes the task's due date, in the user's
   * time zone, and leaves the title. It wins over a due date sent alongside: it was typed.
   */
  private async dueFromTitle(title: string): Promise<{ title: string; dueAt: string } | Record<string, never>> {
    if (!/\b(due|deadline)\b/i.test(title)) return {}
    const [u] = await this.db.select({ tz: users.timezone }).from(users).where(eq(users.id, this.userId)).limit(1)
    return extractDue(title, { now: new Date(), tz: u?.tz || 'UTC' }) ?? {}
  }

  // ---- provenance & de-duplication ----

  /** Has this upstream item already been woven in? Used by ingestion before extracting. */
  async findNodeBySource(serverId: string | null, externalId: string): Promise<string | null> {
    const row = await this.db
      .select({ nodeId: sources.nodeId })
      .from(sources)
      .where(
        and(
          eq(sources.userId, this.userId),
          serverId ? eq(sources.serverId, serverId) : isNull(sources.serverId),
          eq(sources.externalId, externalId),
        ),
      )
      .limit(1)
    return row[0]?.nodeId ?? null
  }

  /** Has the extractor already finished with this upstream item? */
  async hasIngested(serverId: string | null, externalId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ at: ingestedItems.at })
      .from(ingestedItems)
      .where(and(eq(ingestedItems.userId, this.userId), eq(ingestedItems.sourceKey, serverId ?? 'none'), eq(ingestedItems.externalId, externalId)))
      .limit(1)
    return row !== undefined
  }

  async markIngested(serverId: string | null, externalId: string, outcome: string, proposed: number) {
    await this.db
      .insert(ingestedItems)
      .values({ userId: this.userId, sourceKey: serverId ?? 'none', externalId, outcome, proposed })
      .onConflictDoNothing()
  }

  // ---- people ----

  /**
   * Finds a person node by email (exact, case-insensitive) or, failing that, by name; creates one if
   * neither matches. Email wins because names collide and emails mostly do not.
   */
  async findOrCreatePerson(p: { name: string | null; email: string | null }): Promise<string> {
    const email = p.email?.trim().toLowerCase() || null
    const name = p.name?.trim() || null
    if (email) {
      const [hit] = await this.db
        .select({ id: nodes.id })
        .from(nodes)
        .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'person'), sql`${nodes.props}->>'email' = ${email}`))
        .limit(1)
      if (hit) return hit.id
    } else if (name) {
      const [hit] = await this.db
        .select({ id: nodes.id })
        .from(nodes)
        .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'person'), sql`lower(${nodes.title}) = lower(${name})`))
        .limit(1)
      if (hit) return hit.id
    }
    const [created] = await this.db
      .insert(nodes)
      .values({ userId: this.userId, kind: 'person', title: name ?? email ?? 'Unknown', props: email ? { email } : {} })
      .returning()
    if (!created) throw new Error('insert returned no person')
    return created.id
  }

  // ---- generic graph ----

  async link(fromId: string, toId: string, relation: string, props: Record<string, unknown> = {}) {
    await this.db
      .insert(edges)
      .values({ userId: this.userId, fromId, toId, relation, props })
      .onConflictDoNothing()
  }

  // ---- messages, projects and the workspace views ----

  /**
   * Records an ingested item as a `message` node, one per conversation thread: a new reply on a
   * Gmail thread updates the same node. Links its sender with `sent_by`.
   */
  async upsertMessage(m: { serverId: string | null; source: string; threadKey: string; externalId: string; observedAt: string; url?: string | undefined; subject?: string | undefined; from?: string | undefined; conversation?: string | undefined; snippet?: string | undefined; channel?: MessageProps['channel'] }): Promise<string> {
    const props: MessageProps = {
      source: m.source,
      serverId: m.serverId,
      threadKey: m.threadKey,
      externalId: m.externalId,
      url: m.url ?? null,
      from: m.from || null,
      conversation: m.conversation ?? null,
      snippet: m.snippet ?? '',
      observedAt: m.observedAt,
      ...(m.channel ? { channel: m.channel } : {}),
    }
    const title = (m.subject || m.conversation || m.snippet || 'Message').slice(0, 200)
    const [existing] = await this.db
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(
        eq(nodes.userId, this.userId),
        eq(nodes.kind, 'message'),
        sql`${nodes.props}->>'threadKey' = ${m.threadKey}`,
        sql`coalesce(${nodes.props}->>'serverId', '') = ${m.serverId ?? ''}`,
      ))
      .limit(1)
    let id: string
    if (existing) {
      // Keep the user's own triage decisions across re-syncs; automatic ones are re-derived for the new message
      const prior = ((await this.db.select({ props: nodes.props }).from(nodes).where(eq(nodes.id, existing.id)).limit(1))[0]?.props ?? {}) as Record<string, unknown>
      const kept: Record<string, unknown> = {}
      if (prior.classifiedBy === 'user') for (const k of ['importance', 'importanceReason', 'classifiedBy']) kept[k] = prior[k]
      if (prior.tagsBy === 'user') for (const k of ['tagsBy', 'tagged']) kept[k] = prior[k]
      await this.db.update(nodes).set({ title, props: { ...props, ...kept }, updatedAt: new Date() }).where(eq(nodes.id, existing.id))
      id = existing.id
    } else {
      const [created] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'message', title, props }).returning()
      if (!created) throw new Error('insert returned no message')
      id = created.id
    }
    if (m.from) {
      const person = await this.findOrCreatePerson(parsePerson(m.from))
      await this.link(id, person, 'sent_by')
    }
    return id
  }

  async findOrCreateProject(name: string): Promise<string> {
    const [hit] = await this.db
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'), sql`lower(${nodes.title}) = lower(${name})`))
      .limit(1)
    if (hit) return hit.id
    const [created] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'project', title: name, props: { definedBy: 'agent' } }).returning()
    if (!created) throw new Error('insert returned no project')
    return created.id
  }

  async projectNames(): Promise<string[]> {
    const rows = await this.db.select({ title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))).orderBy(desc(nodes.updatedAt)).limit(100)
    return rows.map((r) => r.title)
  }

  // ---- meetings ----

  /**
   * Stores a calendar event and keeps its meeting task in step: one task per event, linked
   * `scheduled_as`. A moved meeting moves its task; a renamed one renames it unless the user has
   * retitled the task. Done or dropped tasks are left alone.
   */
  async upsertEvent(e: EventInput): Promise<{ eventId: string; taskId: string | null; created: boolean }> {
    const { title, ...rest } = e
    const [existing] = await this.db
      .select()
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), sql`${nodes.props}->>'key' = ${e.key}`, sql`${nodes.props}->>'serverId' = ${e.serverId}`))
      .limit(1)
    let eventId: string
    const oldTitle = existing?.title
    // The prep check survives re-syncs: one look per meeting, not one per sync
    // The prep check and a user's deletion survive re-syncs
    const prior = existing?.props as EventProps | undefined
    const props: EventProps = { ...rest, cancelled: false, ...(prior?.prepChecked ? { prepChecked: true } : {}), ...(prior?.dismissed ? { dismissed: true } : {}), ...(prior?.joinUrl && !e.meetUrl ? { joinUrl: prior.joinUrl, joinProvider: prior.joinProvider ?? null, joinFrom: prior.joinFrom ?? null } : {}) }
    if (existing) {
      await this.db.update(nodes).set({ title, props, updatedAt: new Date() }).where(eq(nodes.id, existing.id))
      eventId = existing.id
    } else {
      const [n] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'event', title, props }).returning()
      if (!n) throw new Error('insert returned no event')
      eventId = n.id
    }

    const [link] = await this.db.select({ taskId: edges.fromId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.toId, eventId), eq(edges.relation, 'scheduled_as'))).limit(1)

    // Someone else's calendar: never a task. One made before this rule existed is dropped, unless the
    // user has started on it or hung prep or follow-ups off it.
    if (e.owned === false && link) {
      const subtasks = await this.db.select({ id: edges.fromId }).from(edges).where(and(eq(edges.toId, eventId), inArray(edges.relation, ['prepares_for', 'follows_up'])))
      if (subtasks.length === 0) {
        await this.db.update(commitments).set({ status: 'dropped', updatedAt: new Date() }).where(and(eq(commitments.nodeId, link.taskId), eq(commitments.status, 'open')))
      }
      return { eventId, taskId: null, created: false }
    }
    if (e.allDay || e.owned === false || props.dismissed) return { eventId, taskId: link?.taskId ?? null, created: false }

    // The same meeting reached through another connected account (both addresses invited): one task.
    const twin = await this.liveMeetingTaskForKey(e.key, eventId)
    if (twin && !link) return { eventId, taskId: twin, created: false }
    if (twin && link && twin !== link.taskId) {
      const subtasks = await this.db.select({ id: edges.fromId }).from(edges).where(and(eq(edges.toId, eventId), inArray(edges.relation, ['prepares_for', 'follows_up'])))
      const mine = await this.getCommitment(link.taskId)
      if (subtasks.length === 0 && mine?.status === 'open') {
        await this.db.update(commitments).set({ status: 'dropped', updatedAt: new Date() }).where(eq(commitments.nodeId, link.taskId))
        return { eventId, taskId: twin, created: false }
      }
    }

    const times = { startsAt: new Date(e.start), endsAt: new Date(e.end), dueAt: new Date(e.start) }
    if (link) {
      const current = await this.getCommitment(link.taskId)
      if (current && !['done', 'dropped'].includes(current.status)) {
        await this.db.update(commitments).set({ ...times, updatedAt: new Date() }).where(eq(commitments.nodeId, link.taskId))
        if (oldTitle !== undefined && current.title === oldTitle && oldTitle !== title) {
          await this.db.update(nodes).set({ title, updatedAt: new Date() }).where(eq(nodes.id, link.taskId))
        }
      }
      return { eventId, taskId: link.taskId, created: false }
    }
    const taskId = await this.db.transaction(async (tx) => {
      const [node] = await tx.insert(nodes).values({ userId: this.userId, kind: 'commitment', title, props: { kind: 'meeting' } }).returning()
      if (!node) throw new Error('insert returned no node')
      await tx.insert(commitments).values({ nodeId: node.id, userId: this.userId, status: 'open', priority: 0, ...times })
      return node.id
    })
    await this.link(taskId, eventId, 'scheduled_as')
    return { eventId, taskId, created: true }
  }

  /**
   * A live (not dropped) meeting task for the same calendar event key under another event node, i.e.
   * the same meeting seen through a different connected account. The oldest one wins.
   */
  /**
   * The meeting task for each calendar event key (`iCalUID|start`), so the calendar strip can open a
   * meeting in the task list. The same meeting reached through two accounts shares a key and one task;
   * dropped tasks are skipped and the oldest event node wins.
   */
  async meetingTasksForKeys(keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    if (keys.length === 0) return out
    const rows = await this.db
      .select({ key: sql<string>`${nodes.props}->>'key'`, taskId: edges.fromId })
      .from(nodes)
      .innerJoin(edges, and(eq(edges.toId, nodes.id), eq(edges.relation, 'scheduled_as'), eq(edges.userId, this.userId)))
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), inArray(sql`${nodes.props}->>'key'`, keys), sql`${commitments.status} <> 'dropped'`))
      .orderBy(nodes.createdAt)
    for (const r of rows) if (!out.has(r.key)) out.set(r.key, r.taskId)
    return out
  }

  private async liveMeetingTaskForKey(key: string, notEventId: string): Promise<string | null> {
    const rows = await this.db
      .select({ taskId: edges.fromId, created: nodes.createdAt })
      .from(nodes)
      .innerJoin(edges, and(eq(edges.toId, nodes.id), eq(edges.relation, 'scheduled_as')))
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), sql`${nodes.props}->>'key' = ${key}`, sql`${nodes.id} <> ${notEventId}`, sql`${commitments.status} <> 'dropped'`))
      .orderBy(nodes.createdAt)
      .limit(1)
    return rows[0]?.taskId ?? null
  }

  /**
   * Deletes a task, however it arrived. A meeting's prep and follow-ups go with it, and the event is
   * marked dismissed so calendar sync does not bring the meeting back (the prep agent skips it too).
   * Email-derived tasks stay gone because their message is already in the ingestion ledger.
   * Returns the ids deleted, or null if the task does not exist.
   */
  async deleteTask(id: string): Promise<string[] | null> {
    const [row] = await this.db.select({ id: commitments.nodeId }).from(commitments).where(and(eq(commitments.nodeId, id), eq(commitments.userId, this.userId))).limit(1)
    if (!row) return null
    const ids = [id]
    const [meeting] = await this.db.select({ eventId: edges.toId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, id), eq(edges.relation, 'scheduled_as'))).limit(1)
    if (meeting) {
      const subs = await this.db.select({ id: edges.fromId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.toId, meeting.eventId), inArray(edges.relation, ['prepares_for', 'follows_up'])))
      ids.push(...subs.map((s) => s.id))
      const [ev] = await this.db.select().from(nodes).where(eq(nodes.id, meeting.eventId)).limit(1)
      if (ev) await this.db.update(nodes).set({ props: { ...(ev.props as EventProps), dismissed: true, prepChecked: true }, updatedAt: new Date() }).where(eq(nodes.id, ev.id))
    }
    // Deleting the node removes its commitment row, edges and provenance by cascade
    await this.db.delete(nodes).where(and(eq(nodes.userId, this.userId), inArray(nodes.id, ids)))
    return ids
  }

  /** How many prep and follow-up tasks hang off this task's meeting, for the delete confirmation. */
  async subtaskCount(id: string): Promise<number> {
    const [meeting] = await this.db.select({ eventId: edges.toId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, id), eq(edges.relation, 'scheduled_as'))).limit(1)
    if (!meeting) return 0
    const subs = await this.db.select({ id: edges.fromId }).from(edges).where(and(eq(edges.toId, meeting.eventId), inArray(edges.relation, ['prepares_for', 'follows_up'])))
    return subs.length
  }

  /**
   * A meeting that has ended has been attended: its task moves to Completed, timed at the meeting's
   * end. Only untouched open meeting tasks are completed; in-progress or waiting ones are left alone.
   */
  async completeEndedMeetings(now = new Date()): Promise<number> {
    const rows = await this.db
      .select({ id: commitments.nodeId, endsAt: commitments.endsAt })
      .from(commitments)
      .innerJoin(edges, and(eq(edges.fromId, commitments.nodeId), eq(edges.relation, 'scheduled_as')))
      .where(and(eq(commitments.userId, this.userId), eq(commitments.status, 'open'), sql`${commitments.endsAt} < ${now}`))
    for (const r of rows) {
      await this.db.update(commitments).set({ status: 'done', completedAt: r.endsAt ?? now, updatedAt: new Date() }).where(eq(commitments.nodeId, r.id))
    }
    return rows.length
  }

  /** Stored events in a window, in the calendar strip's shape. */
  async eventsBetween(from: Date, to: Date) {
    const rows = await this.db
      .select()
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), sql`${nodes.props}->>'start' < ${to.toISOString()}`, sql`coalesce(${nodes.props}->>'end', ${nodes.props}->>'start') > ${from.toISOString()}`))
    // Only your own calendars; events stored from other people's calendars before that rule are left out
    const live = rows.map((n) => ({ n, p: n.props as EventProps })).filter(({ p }) => !p.cancelled && !p.dismissed && p.owned !== false)
    const tasks = await this.meetingTasksForKeys([...new Set(live.map(({ p }) => p.key).filter((k): k is string => !!k))])
    return live
      .map(({ n, p }) => ({
        id: n.id,
        taskId: (p.key ? tasks.get(p.key) : undefined) ?? null,
        title: n.title,
        start: p.start,
        end: p.end,
        allDay: !!p.allDay,
        location: p.location,
        url: asGoogleAccount(p.url, p.account),
        meetUrl: asGoogleAccount(p.meetUrl ?? p.joinUrl ?? null, p.account),
        attendees: p.attendees,
        response: (p.response as 'accepted' | 'tentative' | 'declined' | 'needsAction' | null) ?? null,
        calendar: { id: p.calendar, name: p.calendar, account: p.account ?? '', color: p.color ?? null, owned: p.owned !== false },
      }))
      .sort((a, b) => a.start.localeCompare(b.start))
  }

  /**
   * Events of one connection inside a synced window that the calendar no longer returns were
   * cancelled, declined or moved out of range. Their open meeting tasks are dropped; prep and
   * follow-ups stay, since the user may still want them.
   */
  async retireMissingEvents(serverId: string, from: Date, to: Date, seenKeys: Set<string>): Promise<number> {
    const rows = await this.db
      .select()
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), sql`${nodes.props}->>'serverId' = ${serverId}`))
    let retired = 0
    for (const n of rows) {
      const p = n.props as EventProps
      const start = new Date(p.start)
      if (start < from || start >= to || seenKeys.has(p.key) || p.cancelled) continue
      await this.db.update(nodes).set({ props: { ...p, cancelled: true }, updatedAt: new Date() }).where(eq(nodes.id, n.id))
      const links = await this.db.select({ taskId: edges.fromId }).from(edges).where(and(eq(edges.toId, n.id), eq(edges.relation, 'scheduled_as')))
      for (const l of links) {
        await this.db.update(commitments).set({ status: 'dropped', updatedAt: new Date() }).where(and(eq(commitments.nodeId, l.taskId), inArray(commitments.status, OPEN)))
      }
      retired++
    }
    return retired
  }

  /**
   * Adds a prep or follow-up task linked to a meeting. Prep is due 30 minutes before it starts,
   * follow-up a day after it ends. `taskId` may be the meeting task or any task already linked to it.
   */
  async addLinkedTask(
    taskId: string,
    kind: 'prep' | 'followup',
    title?: string,
    opts: { proposed?: boolean; summary?: string | null | undefined; dueAt?: string | null | undefined; props?: Record<string, unknown> } = {},
  ): Promise<CommitmentView | null> {
    const ws = await this.loadWorkspace()
    const m = ws.taskMeeting(taskId)
    if (!m) return null
    const ev = ws.node(m.eventId)
    const p = ev?.props as EventProps | undefined
    if (!ev || !p) return null
    const due = opts.dueAt ?? (kind === 'prep' ? new Date(new Date(p.start).getTime() - 30 * 60_000) : new Date(new Date(p.end).getTime() + 24 * 3_600_000)).toISOString()
    const created = await this.createCommitment(
      { title: title ?? `${kind === 'prep' ? 'Prep for' : 'Follow up on'} ${ev.title}`, dueAt: due, priority: 0, ...(opts.summary ? { summary: opts.summary } : {}) },
      { by: 'user' },
    )
    // Agent-made links arrive as proposals for the user to accept or dismiss, like extracted tasks
    if (opts.proposed || opts.props) {
      if (opts.proposed) await this.db.update(commitments).set({ status: 'proposed', updatedAt: new Date() }).where(eq(commitments.nodeId, created.id))
      await this.db.update(nodes).set({ props: { kind, ...(opts.props ?? {}) }, updatedAt: new Date() }).where(eq(nodes.id, created.id))
    }
    await this.link(created.id, m.eventId, kind === 'prep' ? 'prepares_for' : 'follows_up')
    const project = ws.taskProject(m.taskId ?? '')
    if (project) await this.link(created.id, project.id, 'part_of')
    return opts.proposed ? { ...created, status: 'proposed' } : created
  }

  /** Upcoming timed meetings, not cancelled, that the prep agent has not checked yet. */
  async meetingsNeedingPrep(now = new Date()): Promise<MeetingForPrep[]> {
    const rows = await this.db
      .select({ n: nodes, taskId: edges.fromId })
      .from(nodes)
      .innerJoin(edges, and(eq(edges.toId, nodes.id), eq(edges.relation, 'scheduled_as')))
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), inArray(commitments.status, OPEN), sql`${nodes.props}->>'start' > ${now.toISOString()}`))
    return rows
      .map(({ n, taskId }) => ({ n, taskId, p: n.props as EventProps }))
      .filter(({ p }) => !p.cancelled && !p.allDay && !p.prepChecked && !p.dismissed && p.owned !== false)
      .map(({ n, taskId, p }) => ({
        eventId: n.id,
        taskId,
        title: n.title,
        start: p.start,
        end: p.end,
        location: p.location,
        attendees: p.attendees,
        attendeeEmails: p.attendeeEmails ?? [],
        organizer: p.organizer ?? null,
        recurring: !!p.recurring,
        description: p.description ?? null,
      }))
      .sort((a, b) => a.start.localeCompare(b.start))
  }

  /**
   * Claims a meeting for its one prep check. Calendar syncs for several accounts (and page loads)
   * run at the same time; only the caller that flips prepChecked from unset gets true, so the prep
   * agent runs once per meeting. Done as a single conditional UPDATE so two syncs cannot both win.
   */
  async claimPrepCheck(eventId: string): Promise<boolean> {
    const rows = await this.db
      .update(nodes)
      .set({ props: sql`${nodes.props} || '{"prepChecked": true}'::jsonb`, updatedAt: new Date() })
      .where(and(eq(nodes.id, eventId), eq(nodes.userId, this.userId), sql`coalesce(${nodes.props}->>'prepChecked', 'false') <> 'true'`))
      .returning()
    return rows.length === 1
  }

  /** Gives a claim back after a failed prep call, so the next sync retries it. */
  async releasePrepCheck(eventId: string) {
    await this.db
      .update(nodes)
      .set({ props: sql`${nodes.props} - 'prepChecked'`, updatedAt: new Date() })
      .where(and(eq(nodes.id, eventId), eq(nodes.userId, this.userId)))
  }

  async markPrepChecked(eventId: string) {
    const [n] = await this.db.select().from(nodes).where(and(eq(nodes.id, eventId), eq(nodes.userId, this.userId))).limit(1)
    if (!n) return
    await this.db.update(nodes).set({ props: { ...(n.props as EventProps), prepChecked: true }, updatedAt: new Date() }).where(eq(nodes.id, eventId))
  }

  /**
   * A follow-up task attached to a message (email thread or chat message): linked `mentioned_in`
   * so Reply here / Open in source work from the task, and `follows_up` to record that it was
   * made for this message. User-made tasks are open; agent proposals are proposed.
   */
  async addMessageTask(messageId: string, o: { title?: string; dueAt?: string | null; summary?: string | null; proposed?: boolean; props?: Record<string, unknown>; priority?: number } = {}): Promise<CommitmentView | null> {
    const message = await this.getMessage(messageId)
    if (!message) return null
    const title = o.title?.trim() || `Follow up: ${message.title}`
    const input = { title, priority: o.priority ?? 0, ...(o.summary ? { summary: o.summary } : {}), ...(o.dueAt ? { dueAt: o.dueAt } : {}) }
    const created = o.proposed
      ? await this.createCommitment(input, { by: 'agent', serverId: message.props.serverId, externalId: `${message.props.externalId}#followup-${Date.now()}`, ...(message.props.url ? { externalUrl: message.props.url } : {}), props: o.props ?? {} })
      : await this.createCommitment(input, { by: 'user' })
    await this.link(created.id, messageId, 'mentioned_in')
    await this.link(created.id, messageId, 'follows_up')
    // Same project as the message's other tasks, when they agree on one
    const ws = await this.loadWorkspace()
    const projects = new Set(ws.into(messageId, 'mentioned_in').map((t) => ws.taskProject(t)?.id).filter((x): x is string => !!x))
    if (projects.size === 1) await this.link(created.id, [...projects][0]!, 'part_of')
    return (await this.listCommitments({ status: ALL, limit: 1000 })).find((t) => t.id === created.id) ?? created
  }

  /** Every task that came from, or follows up, a message — any status except dropped. */
  async tasksForMessage(messageId: string): Promise<CommitmentView[]> {
    const ws = await this.loadWorkspace()
    const ids = new Set(ws.into(messageId, 'mentioned_in'))
    if (ids.size === 0) return []
    return (await this.listCommitments({ status: ['proposed', 'open', 'in_progress', 'waiting', 'done'], limit: 1000 })).filter((t) => ids.has(t.id))
  }

  // ---- messages linked to meetings ('about' edges, message -> event) ----

  /** Accepts a meeting's event id or its meeting task id. */
  private async eventIdFor(id: string): Promise<string | null> {
    const [n] = await this.db.select({ kind: nodes.kind }).from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId))).limit(1)
    if (n?.kind === 'event') return id
    const [l] = await this.db.select({ to: edges.toId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, id), eq(edges.relation, 'scheduled_as'))).limit(1)
    return l?.to ?? null
  }

  async linkMessageToMeeting(messageId: string, meetingId: string): Promise<boolean> {
    const eventId = await this.eventIdFor(meetingId)
    if (!eventId || !(await this.getMessage(messageId))) return false
    // Linking by hand (also "Keep" on an automatic link) makes it yours
    await this.db.delete(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, messageId), eq(edges.toId, eventId), eq(edges.relation, 'about')))
    await this.link(messageId, eventId, 'about', { by: 'user' })
    const [n] = await this.db.select().from(nodes).where(eq(nodes.id, messageId)).limit(1)
    const p = (n?.props ?? {}) as { rejectedEvents?: string[] }
    if (p.rejectedEvents?.includes(eventId)) await this.db.update(nodes).set({ props: { ...(n!.props as object), rejectedEvents: p.rejectedEvents.filter((x) => x !== eventId) } }).where(eq(nodes.id, messageId))
    await this.syncMaterials()
    return true
  }

  async unlinkMessageFromMeeting(messageId: string, meetingId: string): Promise<boolean> {
    const eventId = await this.eventIdFor(meetingId)
    if (!eventId) return false
    await this.db.delete(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, messageId), eq(edges.toId, eventId), eq(edges.relation, 'about')))
    // Remember it, so automatic linking never puts it back
    const [n] = await this.db.select().from(nodes).where(and(eq(nodes.id, messageId), eq(nodes.userId, this.userId))).limit(1)
    if (n) {
      const p = n.props as { rejectedEvents?: string[] }
      const rejectedEvents = [...new Set([...(p.rejectedEvents ?? []), eventId])]
      await this.db.update(nodes).set({ props: { ...(n.props as object), rejectedEvents } }).where(eq(nodes.id, messageId))
    }
    await this.syncMaterials()
    return true
  }

  // ---- event context: scoring, automatic links, suggestions ----

  private async contextInputs() {
    const ws = await this.loadWorkspace()
    const [u] = await this.db.select({ tz: users.timezone }).from(users).where(eq(users.id, this.userId)).limit(1)
    const tz = u?.tz ?? 'UTC'
    const weekdayOf = (iso: string) => {
      const d = new Date(iso)
      const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(d)
      return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name)
    }
    const aboutEdges = await this.db.select().from(edges).where(and(eq(edges.userId, this.userId), eq(edges.relation, 'about')))
    const linkInfo = new Map(aboutEdges.map((e) => [`${e.fromId}|${e.toId}`, e.props as { by?: 'user' | 'auto'; reason?: string }]))
    const usable = ws.events.filter((ev) => { const p = ev.props as EventProps; return !p.cancelled && !p.dismissed && p.owned !== false && !p.allDay })
    const evInput = (ev: (typeof ws.events)[number]): ScoreEvent => {
      const p = ev.props as EventProps
      return { title: ev.title, start: p.start, end: p.end, attendeeEmails: p.attendeeEmails ?? [], organizer: p.organizer ?? null, weekday: weekdayOf(p.start) }
    }
    const msgInput = (id: string): ScoreMessage | null => {
      const n = ws.node(id)
      if (!n || n.kind !== 'message') return null
      const p = n.props as MessageProps
      return { subject: n.title, snippet: p.snippet ?? '', from: p.from, observedAt: p.observedAt, tags: ws.out(id, 'tagged').map((t) => ws.node(t)?.title ?? '').filter(Boolean) }
    }
    const rejected = (messageId: string) => new Set(((ws.node(messageId)?.props ?? {}) as { rejectedEvents?: string[] }).rejectedEvents ?? [])
    const senderOf = (messageId: string) => ws.out(messageId, 'sent_by')[0] ?? null
    // Your own name and organisations (from your account emails) say nothing about which meeting
    const [me0] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, this.userId)).limit(1)
    const me = { email: await selfAddress(this.db, this.userId), name: me0?.name ?? null }
    const conns = await this.db.select({ label: mcpServers.label }).from(mcpServers).where(eq(mcpServers.userId, this.userId))
    const ownWords = new Set<string>()
    for (const e of [me?.email, ...conns.map((c) => c.label)]) {
      if (!e || !e.includes('@')) continue
      const [loc, dom] = e.toLowerCase().split('@')
      for (const w of contextWords(`${loc} ${(dom ?? '').split('.')[0]}`)) if (!/^(gmail|googlemail|outlook|hotmail|yahoo|icloud|msn)$/.test(w)) ownWords.add(w)
    }
    for (const w of contextWords(me?.name ?? '')) ownWords.add(w)
    // Title words shared by several different meeting series barely tell them apart (instances of
    // one recurring meeting share all their words, so they count once)
    const seriesKey = (title: string) => [...contextWords(title)].sort().join(' ')
    const seriesByWord = new Map<string, Set<string>>()
    for (const ev of usable) for (const w of contextWords(ev.title)) seriesByWord.set(w, (seriesByWord.get(w) ?? new Set()).add(seriesKey(ev.title)))
    const commonWords = new Set([...seriesByWord].filter(([, k]) => k.size >= 3).map(([w]) => w))
    const opts = (extra: ScoreOptions = {}): ScoreOptions => ({ ownWords, commonWords, ...extra })
    return { ws, usable, evInput, msgInput, linkInfo, rejected, senderOf, opts }
  }

  /**
   * Links messages to meetings by themselves when the evidence is strong (score >= AUTO_LINK),
   * marked as automatic so the user can Undo. Runs after syncs; cheap, no model. Messages triaged as
   * Ignore and links the user removed before are left alone. Returns how many links it made.
   */
  async autoLinkContext(now = new Date()): Promise<number> {
    const { ws, usable, evInput, msgInput, linkInfo, rejected, senderOf, opts } = await this.contextInputs()
    const lo = now.getTime() - 12 * 86_400_000, hi = now.getTime() + 21 * 86_400_000
    const events = usable.filter((ev) => { const t = new Date((ev.props as EventProps).start).getTime(); return t >= lo && t <= hi })
    const inputs = new Map(events.map((ev) => [ev.id, evInput(ev)]))
    const linkedSenders = new Map(events.map((ev) => [ev.id, new Set(ws.into(ev.id, 'about').map(senderOf).filter(Boolean))]))
    const alreadyLinked = (msgId: string) => events.some((ev) => linkInfo.has(`${msgId}|${ev.id}`))
    const candidates = ws.messages.filter((m) => {
      const p = m.props as { importance?: string }
      return p.importance !== 'ignore' && !alreadyLinked(m.id) && !isCalendarNotice(ws.node(m.id)?.title ?? '')
    })
    let made = 0
    // Two passes: strong matches first, then their senders' other material for the same meeting
    for (let pass = 0; pass < 2; pass++) {
      for (const m of candidates) {
        if (alreadyLinked(m.id)) continue
        const input = msgInput(m.id)
        if (!input) continue
        const sid = senderOf(m.id)
        const no = rejected(m.id)
        const scored = events
          .filter((ev) => !no.has(ev.id))
          .map((ev) => ({ ev, r: scoreLink(input, inputs.get(ev.id)!, opts({ senderAlreadyLinked: !!sid && linkedSenders.get(ev.id)!.has(sid) })) }))
          .filter((x) => x.r.score > 0)
          // Best first; for the same score, the meeting nearest after the message (the next instance of a series)
          .sort((a, b) => b.r.score - a.r.score || Math.abs(new Date((a.ev.props as EventProps).start).getTime() - new Date(input.observedAt).getTime()) - Math.abs(new Date((b.ev.props as EventProps).start).getTime() - new Date(input.observedAt).getTime()))
        const best = scored[0]
        if (!best || best.r.score < AUTO_LINK) continue
        // Only when it clearly belongs to one meeting: ignore other instances of the same series
        const sameSeries = (x: typeof best) => [...contextWords(x.ev.title)].sort().join(' ') === [...contextWords(best.ev.title)].sort().join(' ')
        const rival = scored.slice(1).find((x) => !sameSeries(x))
        if (rival && rival.r.score > best.r.score - 1.5) continue
        await this.link(m.id, best.ev.id, 'about', { by: 'auto', score: best.r.score, reason: best.r.reasons.join(', ') })
        linkInfo.set(`${m.id}|${best.ev.id}`, { by: 'auto', reason: best.r.reasons.join(', ') })
        if (sid) linkedSenders.get(best.ev.id)!.add(sid)
        made++
      }
    }
    await this.syncMaterials(now)
    return made
  }

  // ---- materials (see materials.ts) ----

  /** Stores a message's attachments and links as documents. Returns how many were new. */
  pruneBoilerplateDocuments(): Promise<number> { return this.materials.pruneBoilerplate() }
  storeDocuments(messageId: string, o: Parameters<Materials['store']>[1]): Promise<number> { return this.materials.store(messageId, o) }
  documentsForMessage(messageId: string): Promise<DocumentView[]> { return this.materials.forMessage(messageId) }
  materialsForEvent(eventId: string): Promise<DocumentView[]> { return this.materials.forEvent(eventId) }
  markOpened(documentId: string, opened: boolean): Promise<boolean> { return this.materials.markOpened(documentId, opened) }
  /** Materials prep tasks and join links follow the meetings' linked messages */
  async syncMaterials(now = new Date()): Promise<{ created: number; updated: number; joinLinks: number }> {
    const prep = await this.materials.syncPrep(now)
    return { ...prep, joinLinks: await this.materials.syncJoinLinks(now) }
  }

  /** Removes every automatic link (yours stay); used when the linking rules change. */
  async clearAutoLinks(): Promise<number> {
    const rows = await this.db.delete(edges).where(and(eq(edges.userId, this.userId), eq(edges.relation, 'about'), sql`${edges.props}->>'by' = 'auto'`)).returning()
    return rows.length
  }

  /** For a message: meetings it is linked to (how and why), likely ones, and upcoming ones to pick from. */
  async meetingsForMessage(messageId: string, now = new Date()): Promise<MessageMeetings | null> {
    const { ws, usable, evInput, msgInput, linkInfo, rejected, senderOf, opts } = await this.contextInputs()
    const m = msgInput(messageId)
    if (!m) return null
    const ref = (ev: (typeof ws.events)[number]): MeetingRef => {
      const li = linkInfo.get(`${messageId}|${ev.id}`)
      return { eventId: ev.id, taskId: ws.into(ev.id, 'scheduled_as').find(ws.isLive) ?? null, title: ev.title, start: (ev.props as EventProps).start, ...(li ? { by: li.by ?? 'user', reason: li.reason ?? null } : {}) }
    }
    const linked = usable.filter((ev) => linkInfo.has(`${messageId}|${ev.id}`)).map(ref)
    const from = now.getTime() - 12 * 86_400_000, to = now.getTime() + 21 * 86_400_000
    const window = usable.filter((ev) => { const t = new Date((ev.props as EventProps).start).getTime(); return t >= from && t <= to && !linkInfo.has(`${messageId}|${ev.id}`) })
    const sid = senderOf(messageId)
    const no = rejected(messageId)
    const suggested = window
      .filter((ev) => !no.has(ev.id))
      .map((ev) => ({ ev, r: scoreLink(m, evInput(ev), opts({ senderAlreadyLinked: !!sid && ws.into(ev.id, 'about').some((x) => senderOf(x) === sid) })) }))
      .filter((x) => x.r.score >= SUGGEST)
      .sort((a, b) => b.r.score - a.r.score)
      .slice(0, 3)
      .map((x) => ({ ...ref(x.ev), reason: x.r.reasons.join(', ') }))
    const upcoming = window.filter((ev) => new Date((ev.props as EventProps).start).getTime() >= now.getTime() - 3_600_000)
      .sort((a, b) => (a.props as EventProps).start.localeCompare((b.props as EventProps).start)).slice(0, 60).map(ref)
    return { linked, suggested, upcoming }
  }

  /** For a meeting: linked messages (how, why, before/after), likely ones, and recent ones to pick from. */
  async messagesForMeeting(meetingId: string): Promise<MeetingMessages | null> {
    const eventId = await this.eventIdFor(meetingId)
    if (!eventId) return null
    const { ws, usable, evInput, msgInput, linkInfo, rejected, senderOf, opts } = await this.contextInputs()
    const ev = usable.find((x) => x.id === eventId) ?? ws.events.find((x) => x.id === eventId)
    if (!ev) return null
    const e = evInput(ev)
    const linkedSenders = new Set(ws.into(eventId, 'about').map(senderOf).filter(Boolean))
    const view = (id: string) => ws.messageView(id)
    const linked = this.relatedFor(ws, eventId, e, linkInfo)
    const rest = ws.messages.filter((m) => !linkInfo.has(`${m.id}|${eventId}`))
    const suggested = rest
      .filter((m) => !rejected(m.id).has(eventId))
      .map((m) => { const input = msgInput(m.id); const sid = senderOf(m.id); return { m, r: input ? scoreLink(input, e, opts({ senderAlreadyLinked: !!sid && linkedSenders.has(sid) })) : null } })
      .filter((x) => x.r && x.r.score >= SUGGEST)
      .sort((a, b) => b.r!.score - a.r!.score)
      .slice(0, 8)
      .map((x) => ({ ...view(x.m.id)!, link: { by: 'auto' as const, reason: x.r!.reasons.join(', '), when: x.r!.when } }))
    const recent = rest.slice(0, 150).map((m) => view(m.id)!).filter(Boolean)
    return { linked, suggested, recent }
  }

  private async relatedWithInfo(eventId: string): Promise<MessageView[]> {
    const { ws, evInput, linkInfo } = await this.contextInputs()
    const ev = ws.events.find((x) => x.id === eventId)
    return ev ? this.relatedFor(ws, eventId, evInput(ev), linkInfo) : []
  }

  /** Linked messages for an event, with how and why each got linked and whether it came before or after. */
  private relatedFor(ws: Awaited<ReturnType<Graph['loadWorkspace']>>, eventId: string, e: ScoreEvent, linkInfo: Map<string, { by?: 'user' | 'auto'; reason?: string }>): MessageView[] {
    const start = new Date(e.start).getTime(), end = new Date(e.end).getTime()
    return ws.into(eventId, 'about')
      .map((id) => {
        const v = ws.messageView(id)
        if (!v) return null
        const li = linkInfo.get(`${id}|${eventId}`) ?? {}
        const t = new Date(v.observedAt).getTime()
        return { ...v, link: { by: li.by ?? 'user', reason: li.reason ?? null, when: t < start ? 'before' as const : t > end ? 'after' as const : 'during' as const } }
      })
      .filter((v): v is NonNullable<typeof v> => !!v)
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
  }

  /** Left column: ingested items grouped by system, sender or project. */
  async groupSources(by: SourceGrouping): Promise<SourceGroup[]> {
    const ws = await this.loadWorkspace()
    type Tier = 'important' | 'sometimes' | 'ignore'
    type G = {
      label: string
      sublabel: string | null
      slug: string | null
      account: string | null
      parent: string | null
      tier: Tier | null
      order: 'recent' | 'upcoming'
      messages: MessageView[]
    }
    const groups = new Map<string, G>()
    const blank = { sublabel: null, slug: null, account: null, parent: null, tier: null, order: 'recent' as const }
    const ensure = (key: string, g: Omit<G, 'messages'>) => {
      const cur = groups.get(key) ?? { ...g, messages: [] }
      groups.set(key, cur)
      return cur
    }
    const add = (key: string, g: Omit<G, 'messages'>, m: MessageView) => {
      const cur = ensure(key, g)
      if (!cur.messages.some((x) => x.id === m.id)) cur.messages.push(m)
    }

    for (const m of ws.messages) {
      if (by === 'system') {
        // Account > system > (Google Chat only) channel > messages
        const account = m.view.system.label
        const ch = channelOf(m.props)
        const base = { ...blank, slug: m.view.system.slug, account }
        if (ch) {
          const chatKey = `system:${m.serverKey}:chat`
          ensure(chatKey, { ...base, label: ws.systemName(m.view.system.slug) })
          add(`${chatKey}:${ch.id}`, { ...base, label: ws.channelLabel(ch), parent: chatKey }, m.view)
        } else {
          add(`system:${m.serverKey}`, { ...base, label: ws.systemName(m.view.system.slug) }, m.view)
        }
      } else if (by === 'sender') {
        const senders = ws.out(m.id, 'sent_by')
        if (senders.length === 0) add('sender:unknown', { ...blank, label: 'Unknown sender' }, m.view)
        for (const pid of senders) {
          const person = ws.person(pid)
          if (person) add(`sender:${pid}`, { ...blank, label: person.name, sublabel: person.email, tier: person.tier }, m.view)
        }
      } else if (by === 'tag') {
        const tags = m.view.tags ?? []
        if (tags.length === 0) add('tag:none', { ...blank, label: 'Untagged' }, m.view)
        for (const t of tags) add(`tag:${t.id}`, { ...blank, label: t.name }, m.view)
      } else {
        const projects = new Set(m.view.taskIds.map((t) => ws.taskProject(t)?.id).filter((x): x is string => !!x))
        if (projects.size === 0) add('project:none', { ...blank, label: 'No project' }, m.view)
        for (const pid of projects) add(`project:${pid}`, { ...blank, label: ws.node(pid)?.title ?? 'Project' }, m.view)
      }
    }
    // Tags with no messages yet still show, so new folders are visible
    if (by === 'tag') for (const t of ws.tags) ensure(`tag:${t.id}`, { ...blank, label: t.title })

    // Calendars are sources too: upcoming events on your own calendars, each linked to its meeting task
    if (by === 'system') {
      const since = Date.now() - 12 * 3_600_000
      for (const ev of ws.events) {
        const p = ev.props as EventProps
        if (p.cancelled || p.dismissed || p.owned === false || new Date(p.end).getTime() < since) continue
        const meetingTask = ws.into(ev.id, 'scheduled_as').filter(ws.isLive)
        const subs = [...ws.into(ev.id, 'prepares_for'), ...ws.into(ev.id, 'follows_up')].filter(ws.isLive)
        const account = ws.serverLabel(p.serverId) ?? p.account ?? 'Calendar'
        add(`system:${p.serverId}`, { ...blank, label: 'Google Calendar', slug: 'google-calendar', account, order: 'upcoming' }, {
          id: ev.id,
          title: ev.title,
          from: null,
          snippet: [p.location, p.attendees > 1 ? `${p.attendees} people` : null].filter(Boolean).join(' · '),
          observedAt: p.start,
          url: asGoogleAccount(p.url, p.account),
          system: { slug: 'google-calendar', label: account },
          taskIds: [...meetingTask, ...subs],
          kind: 'event',
        })
      }
    }

    const isNone = (k: string) => k.endsWith(':none') || k.endsWith(':unknown')
    const children = (key: string) => [...groups.entries()].filter(([, g]) => g.parent === key).map(([, g]) => g)
    const allMessages = (key: string, g: G): MessageView[] => [...g.messages, ...children(key).flatMap((c) => c.messages)]
    const latest = (msgs: MessageView[]) => msgs.reduce((m, x) => (x.observedAt > m ? x.observedAt : m), '')
    const tierRank = (t: Tier | null) => (t === 'important' ? 0 : t === 'sometimes' ? 1 : t === null ? 2 : 3)
    return [...groups.entries()]
      .map(([key, g]) => {
        const messages = g.order === 'upcoming'
          ? g.messages.sort((a, b) => a.observedAt.localeCompare(b.observedAt)).slice(0, 50)
          : g.messages.sort((a, b) => b.observedAt.localeCompare(a.observedAt)).slice(0, 50)
        const every = allMessages(key, g)
        return {
          key,
          label: g.label,
          sublabel: g.sublabel,
          slug: g.slug,
          account: g.account,
          parent: g.parent,
          tier: g.tier,
          messages,
          taskIds: [...new Set(every.flatMap((m) => m.taskIds))],
          _latest: latest(every),
        }
      })
      .sort((a, b) =>
        (isNone(a.key) ? 1 : 0) - (isNone(b.key) ? 1 : 0) ||
        (by === 'sender' ? tierRank(a.tier) - tierRank(b.tier) : 0) ||
        b._latest.localeCompare(a._latest))
      .map(({ _latest: _, ...g }) => g)
  }

  /** Right column, grouped mode: open tasks organised by where they are headed. */
  async groupTargets(by: SourceGrouping): Promise<TargetGroup[]> {
    const ws = await this.loadWorkspace()
    const tasks = await this.listCommitmentsRaw(OPEN)
    const groups = new Map<string, TargetGroup>()
    const add = (key: string, label: string, sublabel: string | null, taskId: string) => {
      const g = groups.get(key) ?? { key, label, sublabel, taskIds: [] }
      g.taskIds.push(taskId)
      groups.set(key, g)
    }
    for (const t of tasks) {
      if (by === 'system') {
        const sys = ws.taskSystem(t.id)
        if (sys) add(`system:${sys.slug}:${sys.label}`, sys.label, ws.systemName(sys.slug), t.id)
        else add('system:none', 'Added by you', null, t.id)
      } else if (by === 'sender') {
        const p = ws.out(t.id, 'owed_to')[0] ?? ws.out(t.id, 'assigned_to')[0]
        const person = p ? ws.person(p) : null
        if (person && p) add(`person:${p}`, person.name, person.email, t.id)
        else add('person:none', 'No one in particular', null, t.id)
      } else {
        const proj = ws.taskProject(t.id)
        if (proj) add(`project:${proj.id}`, proj.name, null, t.id)
        else add('project:none', 'No project', null, t.id)
      }
    }
    return [...groups.values()].sort((a, b) => (a.key.endsWith(':none') ? 1 : 0) - (b.key.endsWith(':none') ? 1 : 0) || b.taskIds.length - a.taskIds.length)
  }

  /** Right column, task mode: everything known about one task and where it came from. */
  async taskContext(id: string): Promise<TaskContext | null> {
    const task = (await this.listCommitments({ status: ['proposed', 'open', 'in_progress', 'waiting', 'done', 'dropped'], limit: 1000 })).find((t) => t.id === id)
    if (!task) return null
    const ws = await this.loadWorkspace()
    const node = ws.node(id)
    const props = (node?.props ?? {}) as { direction?: 'i_owe' | 'owed_to_me'; evidence?: string }
    const ref = (pid: string | undefined) => {
      const p = pid ? ws.person(pid) : null
      return p && pid ? { id: pid, name: p.name, email: p.email } : null
    }
    const proj = ws.taskProject(id)
    return {
      task,
      direction: props.direction ?? null,
      evidence: props.evidence ?? null,
      owedTo: ref(ws.out(id, 'owed_to')[0]),
      waitingOn: ref(ws.out(id, 'assigned_to')[0]),
      project: proj ? { id: proj.id, name: proj.name } : null,
      messages: ws.out(id, 'mentioned_in').map((m) => ws.messageView(m)).filter((m): m is MessageView => !!m),
      ...(await this.meetingContext(ws, id)),
      materials: await this.materials.forTask(id),
    }
  }

  private async meetingContext(ws: Awaited<ReturnType<Graph['loadWorkspace']>>, id: string) {
    const m = ws.taskMeeting(id)
    const ev = m ? ws.node(m.eventId) : undefined
    if (!m || !ev) return { meeting: null, prep: [], followups: [], relatedMessages: [] }
    const p = ev.props as EventProps
    const all = await this.listCommitments({ status: ALL, limit: 1000 })
    const byId = new Map(all.map((t) => [t.id, t]))
    const pick = (rel: string) => ws.into(m.eventId, rel).map((t) => byId.get(t)).filter((t): t is CommitmentView => !!t && t.status !== 'dropped')
    return {
      meeting: {
        eventId: m.eventId,
        taskId: m.taskId,
        title: ev.title,
        start: p.start,
        end: p.end,
        location: p.location,
        url: asGoogleAccount(p.url, p.account),
        meetUrl: asGoogleAccount(p.meetUrl ?? p.joinUrl ?? null, p.account),
        attendees: p.attendees,
        response: p.response,
        calendar: p.calendar,
        cancelled: !!p.cancelled,
        joinFrom: p.meetUrl ? null : (p.joinFrom ?? null),
        joinProvider: p.meetUrl ? joinProviderOf(p.meetUrl) : (p.joinProvider ?? null),
      },
      prep: pick('prepares_for'),
      followups: pick('follows_up'),
      relatedMessages: await this.relatedWithInfo(m.eventId),
    }
  }

  /** A stored message for one conversation thread on one connection, if Weftotum has it. */
  async findMessageByThread(serverId: string, threadKey: string): Promise<string | null> {
    const [hit] = await this.db
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'message'), sql`${nodes.props}->>'threadKey' = ${threadKey}`, sql`${nodes.props}->>'serverId' = ${serverId}`))
      .limit(1)
    return hit?.id ?? null
  }

  /** Recent messages from one source, newest first, without the ones triage ignores. */
  async recentMessages(o: { source: string; since: string; limit: number }): Promise<{ id: string; title: string; serverId: string | null; threadKey: string }[]> {
    const rows = await this.db.select().from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'message'), sql`${nodes.props}->>'source' = ${o.source}`, sql`${nodes.props}->>'observedAt' >= ${o.since}`, sql`coalesce(${nodes.props}->>'importance', '') <> 'ignore'`))
      .orderBy(sql`${nodes.props}->>'observedAt' desc`)
      .limit(o.limit)
    return rows.map((r) => { const p = r.props as MessageProps; return { id: r.id, title: r.title, serverId: p.serverId, threadKey: p.threadKey } })
  }

  /** The stored message node, for the workspace to fetch its live conversation. */
  async getMessage(id: string): Promise<{ id: string; title: string; props: MessageProps } | null> {
    const [row] = await this.db.select().from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'message'))).limit(1)
    return row ? { id: row.id, title: row.title, props: row.props as MessageProps } : null
  }

  private async listCommitmentsRaw(statuses: CommitmentStatus[]) {
    return this.db
      .select({ id: commitments.nodeId })
      .from(commitments)
      .where(and(eq(commitments.userId, this.userId), inArray(commitments.status, statuses)))
      .orderBy(sql`${commitments.dueAt} asc nulls last`, desc(commitments.priority))
  }

  /**
   * One read of everything the workspace views need: messages, people, projects, the edges between
   * them, and connection labels. Per user this is small, so it is grouped in memory.
   */
  private async loadWorkspace() {
    const [allNodes, allEdges, servers, live, me] = await Promise.all([
      this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), inArray(nodes.kind, ['message', 'person', 'project', 'commitment', 'event', 'tag']))),
      this.db.select().from(edges).where(and(eq(edges.userId, this.userId), inArray(edges.relation, ['mentioned_in', 'sent_by', 'part_of', 'owed_to', 'assigned_to', 'scheduled_as', 'prepares_for', 'follows_up', 'tagged', 'about']))),
      this.db.select().from(mcpServers).where(eq(mcpServers.userId, this.userId)),
      this.db.select({ id: commitments.nodeId }).from(commitments).where(and(eq(commitments.userId, this.userId), inArray(commitments.status, OPEN))),
      this.db.select({ displayName: users.displayName }).from(users).where(eq(users.id, this.userId)).limit(1),
    ])
    const myName = me[0]?.displayName?.trim().toLowerCase() ?? null
    const byId = new Map(allNodes.map((n) => [n.id, n]))
    const serverById = new Map(servers.map((s) => [s.id, s]))
    const liveTasks = new Set(live.map((l) => l.id))
    const outMap = new Map<string, string[]>()
    const inMap = new Map<string, string[]>()
    for (const e of allEdges) {
      const k1 = `${e.fromId}|${e.relation}`, k2 = `${e.toId}|${e.relation}`
      outMap.set(k1, [...(outMap.get(k1) ?? []), e.toId])
      inMap.set(k2, [...(inMap.get(k2) ?? []), e.fromId])
    }
    const out = (id: string, rel: string) => outMap.get(`${id}|${rel}`) ?? []
    const into = (id: string, rel: string) => inMap.get(`${id}|${rel}`) ?? []
    const systemName = (slug: string) => catalogEntry(slug)?.name ?? slug
    const systemOf = (p: MessageProps) => {
      const srv = p.serverId ? serverById.get(p.serverId) : undefined
      return srv ? { slug: srv.catalogSlug ?? p.source, label: srv.label } : { slug: p.source, label: systemName(p.source) }
    }
    type Triage = { importance?: 'important' | 'sometimes' | 'ignore' | null; tier?: 'important' | 'sometimes' | 'ignore' | null; color?: string | null }
    const tagsOf = (messageId: string) =>
      out(messageId, 'tagged')
        .map((t) => byId.get(t))
        .filter((t): t is NonNullable<typeof t> => !!t && t.kind === 'tag')
        .map((t) => ({ id: t.id, name: t.title, color: (t.props as Triage).color ?? null }))
    const senderTier = (messageId: string) => {
      for (const p of out(messageId, 'sent_by')) {
        const tier = (byId.get(p)?.props as Triage | undefined)?.tier
        if (tier) return tier
      }
      return null
    }
    /** "Joseph Lee <joseph@x>" → "Joseph Lee" */
    const displayName = (from: string | null) => (from ? from.replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '').trim() || from : null)
    const messageView = (id: string): MessageView | null => {
      const n = byId.get(id)
      if (!n || n.kind !== 'message') return null
      const p = n.props as MessageProps
      // Chat messages have no subject; their sender is what tells them apart
      const isChat = p.source === 'google-chat'
      return {
        id: n.id,
        title: isChat ? displayName(p.from) ?? 'Chat message' : n.title,
        from: p.from,
        snippet: p.snippet ?? '',
        observedAt: p.observedAt,
        // Open as the connected account the message came through (its label is the account email)
        url: asGoogleAccount(p.url, systemOf(p).label),
        system: systemOf(p),
        taskIds: into(n.id, 'mentioned_in').filter((t) => liveTasks.has(t)),
        importance: (n.props as Triage).importance ?? null,
        tags: tagsOf(n.id),
        senderTier: senderTier(n.id),
      }
    }
    const messages = allNodes
      .filter((n) => n.kind === 'message')
      .map((n) => ({ id: n.id, props: n.props as MessageProps, serverKey: (n.props as MessageProps).serverId ?? (n.props as MessageProps).source, view: messageView(n.id)! }))
      .sort((a, b) => b.view.observedAt.localeCompare(a.view.observedAt))
      .slice(0, 500)

    // Unnamed chats (DMs, group chats) are named after the other people seen in them
    const others = new Map<string, string[]>()
    for (const m of messages) {
      const ch = channelOf(m.props)
      const who = m.props.from?.trim()
      if (!ch || !who || who.toLowerCase() === myName || who.startsWith('users/') || who === 'unknown') continue
      const list = others.get(ch.id) ?? []
      if (!list.includes(who)) list.push(who)
      others.set(ch.id, list)
    }
    const channelLabel = (ch: { id: string; name: string | null; type: 'space' | 'group' | 'dm' }) => {
      if (ch.name) return ch.name
      const names = others.get(ch.id) ?? []
      const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ')
      if (ch.type === 'dm') return list ? `DM with ${list}` : 'Direct message'
      return list ? `Group chat with ${list}` : 'Group chat'
    }
    const taskMeeting = (taskId: string): { kind: 'meeting' | 'prep' | 'followup'; eventId: string; taskId: string | null; title: string } | null => {
      for (const [rel, kind] of [['scheduled_as', 'meeting'], ['prepares_for', 'prep'], ['follows_up', 'followup']] as const) {
        const ev = out(taskId, rel).find((id) => byId.get(id)?.kind === 'event')
        const n = ev ? byId.get(ev) : undefined
        if (ev && n) return { kind, eventId: ev, taskId: kind === 'meeting' ? taskId : (into(ev, 'scheduled_as')[0] ?? null), title: n.title }
      }
      return null
    }
    return {
      messages,
      events: allNodes.filter((n) => n.kind === 'event'),
      tags: allNodes.filter((n) => n.kind === 'tag'),
      isLive: (taskId: string) => liveTasks.has(taskId),
      serverLabel: (id: string | null | undefined) => (id ? serverById.get(id)?.label ?? null : null),
      out,
      into,
      taskMeeting,
      node: (id: string) => byId.get(id),
      person: (id: string) => {
        const n = byId.get(id)
        if (!n || n.kind !== 'person') return null
        const pp = n.props as { email?: string; tier?: 'important' | 'sometimes' | 'ignore' }
        return { name: n.title, email: (pp.email ?? null) as string | null, tier: pp.tier ?? null }
      },
      messageView,
      systemName,
      channelLabel,
      taskSystem: (taskId: string) => {
        const m = out(taskId, 'mentioned_in')[0]
        const v = m ? messageView(m) : null
        if (v) return v.system
        const ev = out(taskId, 'scheduled_as')[0]
        const srvId = ev ? (byId.get(ev)?.props as EventProps | undefined)?.serverId : undefined
        const srv = srvId ? serverById.get(srvId) : undefined
        return srv ? { slug: srv.catalogSlug ?? 'google-calendar', label: srv.label } : null
      },
      taskProject: (taskId: string) => {
        const p = out(taskId, 'part_of')[0]
        const n = p ? byId.get(p) : undefined
        return n && p ? { id: p, name: n.title } : null
      },
    }
  }

  async neighbors(nodeId: string) {
    return this.db
      .select()
      .from(edges)
      .where(and(eq(edges.userId, this.userId), or(eq(edges.fromId, nodeId), eq(edges.toId, nodeId))))
  }
}

function toCommitmentView(row: {
  node: typeof nodes.$inferSelect
  c: typeof commitments.$inferSelect
}): CommitmentView {
  return {
    id: row.node.id,
    title: row.node.title,
    summary: row.node.summary,
    status: row.c.status,
    dueAt: row.c.dueAt?.toISOString() ?? null,
    startsAt: row.c.startsAt?.toISOString() ?? null,
    endsAt: row.c.endsAt?.toISOString() ?? null,
    isAllDay: row.c.isAllDay,
    priority: row.c.priority,
    updatedAt: row.c.updatedAt.toISOString(),
    completedAt: row.c.completedAt?.toISOString() ?? null,
  }
}
/** Which video service a join link belongs to. */
function joinProviderOf(url: string): JoinProvider | null {
  const p = classify(url)
  return isJoinProvider(p) ? p : null
}
export * from './triage'
export * from './materials'
export * from './projects'
export * from './focus'
export * from './focus-lanes'
export * from './todo'
export * from './todo-view'
export * from './taskboard-rules'
export * from './taskboards'
export * from './context'
export * from './self'
