import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { catalogEntry } from '@weftotum/mcp'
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
  type MessageView,
  type SourceGroup,
  type SourceGrouping,
  type TargetGroup,
  type TaskContext,
  type UpdateCommitment,
} from '@weftotum/schema'

const OPEN: CommitmentStatus[] = ['proposed', 'open', 'in_progress', 'waiting']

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
    return views.map((v) => ({ ...v, source: ws.taskSystem(v.id), project: ws.taskProject(v.id)?.name ?? null }))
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
    return this.getCommitment(id)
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
      await this.db.update(nodes).set({ title, props, updatedAt: new Date() }).where(eq(nodes.id, existing.id))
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
    const [created] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'project', title: name }).returning()
    if (!created) throw new Error('insert returned no project')
    return created.id
  }

  async projectNames(): Promise<string[]> {
    const rows = await this.db.select({ title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))).orderBy(desc(nodes.updatedAt)).limit(100)
    return rows.map((r) => r.title)
  }

  /** Left column: ingested items grouped by system, sender or project. */
  async groupSources(by: SourceGrouping): Promise<SourceGroup[]> {
    const ws = await this.loadWorkspace()
    const groups = new Map<string, { label: string; sublabel: string | null; messages: MessageView[] }>()
    const add = (key: string, label: string, sublabel: string | null, m: MessageView) => {
      const g = groups.get(key) ?? { label, sublabel, messages: [] }
      if (!g.messages.some((x) => x.id === m.id)) g.messages.push(m)
      groups.set(key, g)
    }
    for (const m of ws.messages) {
      if (by === 'system') {
        // Chat: each space, group chat and DM is its own source. Other systems: one per account.
        const ch = channelOf(m.props)
        if (ch) add(`system:${m.serverKey}:${ch.id}`, ws.channelLabel(ch), `${ws.systemName(m.view.system.slug)} · ${m.view.system.label}`, m.view)
        else add(`system:${m.serverKey}`, m.view.system.label, ws.systemName(m.view.system.slug), m.view)
      } else if (by === 'sender') {
        const senders = ws.out(m.id, 'sent_by')
        if (senders.length === 0) add('sender:unknown', 'Unknown sender', null, m.view)
        for (const p of senders) { const person = ws.person(p); if (person) add(`sender:${p}`, person.name, person.email, m.view) }
      } else {
        const projects = new Set(m.view.taskIds.map((t) => ws.taskProject(t)?.id).filter((x): x is string => !!x))
        if (projects.size === 0) add('project:none', 'No project', null, m.view)
        for (const p of projects) add(`project:${p}`, ws.node(p)?.title ?? 'Project', null, m.view)
      }
    }
    return [...groups.entries()]
      .map(([key, g]) => {
        const messages = g.messages.sort((a, b) => b.observedAt.localeCompare(a.observedAt)).slice(0, 50)
        return { key, label: g.label, sublabel: g.sublabel, messages, taskIds: [...new Set(g.messages.flatMap((m) => m.taskIds))] }
      })
      .sort((a, b) => (a.key.endsWith(':none') || a.key.endsWith(':unknown') ? 1 : 0) - (b.key.endsWith(':none') || b.key.endsWith(':unknown') ? 1 : 0) || (b.messages[0]?.observedAt ?? '').localeCompare(a.messages[0]?.observedAt ?? ''))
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
    }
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
      this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), inArray(nodes.kind, ['message', 'person', 'project', 'commitment']))),
      this.db.select().from(edges).where(and(eq(edges.userId, this.userId), inArray(edges.relation, ['mentioned_in', 'sent_by', 'part_of', 'owed_to', 'assigned_to']))),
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
    const messageView = (id: string): MessageView | null => {
      const n = byId.get(id)
      if (!n || n.kind !== 'message') return null
      const p = n.props as MessageProps
      return {
        id: n.id,
        title: n.title,
        from: p.from,
        snippet: p.snippet ?? '',
        observedAt: p.observedAt,
        url: p.url,
        system: systemOf(p),
        taskIds: into(n.id, 'mentioned_in').filter((t) => liveTasks.has(t)),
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
    return {
      messages,
      out,
      node: (id: string) => byId.get(id),
      person: (id: string) => {
        const n = byId.get(id)
        if (!n || n.kind !== 'person') return null
        return { name: n.title, email: ((n.props as { email?: string }).email ?? null) as string | null }
      },
      messageView,
      systemName,
      channelLabel,
      taskSystem: (taskId: string) => {
        const m = out(taskId, 'mentioned_in')[0]
        const v = m ? messageView(m) : null
        return v ? v.system : null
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
