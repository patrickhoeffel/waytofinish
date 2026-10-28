import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { edges, mcpServers, nodes, taskboards, type CommitmentView, type FocusGrouping, type FocusItem, type FocusQueue, type FocusRing, type FocusView, type TaskboardRules } from '@weftotum/schema'
import type { Graph } from './index'
import { Triage } from './triage'
import { FOCUS_LANES, laneOrder, looksLikeAsk, looksTransactional, score, type FocusFacts, type Tier } from './focus-lanes'
import { isCalendarNotice } from './context'
import { boardsForItem, matchesBoard, normalizeRules, onLens, type ItemKeys } from './taskboard-rules'

const DAY = 86_400_000
const LANE_RANK: Record<string, number> = { ...Object.fromEntries(FOCUS_LANES.map((l, i) => [l, i])), skip: FOCUS_LANES.length }
/** Most dots a ring shows; the rest fold into one "Others" dot so the ring stays legible */
export const MAX_DOTS = 40

type MsgProps = {
  source: string; serverId: string | null; threadKey: string; externalId: string; from: string | null; conversation: string | null
  snippet?: string; observedAt: string; importance?: Tier; bulk?: boolean; dm?: boolean; labels?: string[]; fromEmail?: string | null
  channel?: { id: string; name: string | null; type: 'space' | 'group' | 'dm' }
}

/** Gmail categories and tags that mean the mail was sent by a system, not written to you */
const AUTOMATED_CATEGORIES = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS']
const AUTOMATED_TAGS = new Set(['newsletters', 'promotions', 'notifications'])
const NO_REPLY = /(^|[._-])(no-?reply|do-?not-?reply|notifications?|mailer-daemon|bounce)([._@-]|$)/i
const displayName = (from: string | null) => (from ? from.replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '').trim() || from : null)
const domainOf = (email: string | null | undefined) => (email?.split('@')[1] ?? '').toLowerCase()

/** The chat channel of a stored chat message (older rows predate the channel field) */
function channelOf(p: MsgProps): { id: string; name: string | null; type: 'space' | 'group' | 'dm' } | null {
  if (p.source !== 'google-chat') return null
  if (p.channel) return p.channel
  const id = p.externalId.split('/messages/')[0] ?? p.externalId
  if (p.conversation?.startsWith('Direct message')) return { id, name: null, type: 'dm' }
  const named = p.conversation?.replace(/^Space:\s*/, '') ?? null
  return named && named !== id ? { id, name: named, type: 'space' } : { id, name: null, type: 'group' }
}

/** What the to-do list needs beyond a Focus item: the facts it was scored from, and a few details */
export type DraftExtra = {
  /** The thread's representative (newest) message node */
  subject?: string; senderName?: string | null; chat?: boolean; snippet?: string | null; observedAt?: string
  handledAt?: string | null; handledAs?: string | null; openTaskTitles?: string[]
  task?: CommitmentView; direction?: string | null; extractedBy?: string | null; counterpart?: string | null
  joinUrl?: string | null
  /** The account group (for the row's colour) */
  groupKey?: string
}
export type FocusDraft = Omit<FocusItem, 'queues' | 'boards'> & { queues: Record<FocusGrouping, string | null>; boards: string[]; facts?: FocusFacts; extra?: DraftExtra }
type Draft = FocusDraft
type QueueAcc = { id: string; label: string; kind: string; groupKey: string; volume7d: number; signal7d: number; lastAt: string | null; lastCheckedAt: string | null }

/**
 * The whole Filter and Focus view in one pass: every recent thread, open task and near meeting,
 * scored into lanes, plus the four rings of input queues (by system, person, project and tag).
 * Grouping only changes the ring; the items and their lanes are the same under every grouping.
 */
export class Focus {
  constructor(private readonly db: Db, private readonly userId: string, private readonly graph: Graph) {}

  /**
   * @param o.board the lens: "all" (default), "unsorted", or a Taskboard id
   * @param o.previewRules rules to try out (the board editor's live count); the lens becomes "preview"
   */
  async view(now = new Date(), o: { board?: string; previewRules?: TaskboardRules } = {}): Promise<FocusView> {
    return (await this.build(now, o)).view
  }

  /**
   * Every scored item with the facts it was scored from (lens applied, skipped items included), for
   * the to-do list; plus the board counts and the items outside the lens.
   */
  async collect(now = new Date(), o: { board?: string } = {}) {
    const b = await this.build(now, o)
    return { drafts: b.shown, everything: b.everything, boards: b.view.boards, lens: b.view.board }
  }

  private async build(now: Date, o: { board?: string; previewRules?: TaskboardRules }): Promise<{ view: FocusView; shown: Draft[]; everything: Draft[] }> {
    const t = now.getTime()
    const since = new Date(t - 14 * DAY).toISOString()
    const [messages, people, tags, projects, servers, tasks, me, boardRows] = await Promise.all([
      this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'message'), sql`${nodes.props}->>'observedAt' >= ${since}`)),
      this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'person'))),
      this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag'))),
      this.db.select({ id: nodes.id, title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))),
      this.db.select().from(mcpServers).where(eq(mcpServers.userId, this.userId)),
      this.graph.listCommitments({ status: ['proposed', 'open', 'in_progress', 'waiting'], limit: 1000 }),
      new Triage(this.db, this.userId).selfIdentity(),
      this.db.select().from(taskboards).where(eq(taskboards.userId, this.userId)).orderBy(taskboards.position, taskboards.createdAt),
    ])
    const msgIds = messages.map((m) => m.id)
    const taskIds = tasks.map((x) => x.id)
    const meetingIds = [...new Set(tasks.map((x) => x.meetingId).filter((x): x is string => !!x))]
    const [msgEdges, taskEdges, taskNodes, events] = await Promise.all([
      msgIds.length ? this.db.select({ from: edges.fromId, to: edges.toId, rel: edges.relation }).from(edges)
        .where(and(eq(edges.userId, this.userId), inArray(edges.fromId, msgIds), inArray(edges.relation, ['sent_by', 'tagged']))) : Promise.resolve([]),
      taskIds.length ? this.db.select({ from: edges.fromId, to: edges.toId, rel: edges.relation }).from(edges)
        .where(and(eq(edges.userId, this.userId), inArray(edges.fromId, taskIds), inArray(edges.relation, ['mentioned_in', 'tagged', 'owed_to', 'assigned_to']))) : Promise.resolve([]),
      taskIds.length ? this.db.select({ id: nodes.id, props: nodes.props }).from(nodes).where(inArray(nodes.id, taskIds)) : Promise.resolve([]),
      meetingIds.length ? this.db.select({ id: nodes.id, props: nodes.props }).from(nodes).where(inArray(nodes.id, meetingIds)) : Promise.resolve([]),
    ])
    const serverById = new Map(servers.map((s) => [s.id, s]))
    const personById = new Map(people.map((p) => [p.id, p]))
    const tagById = new Map(tags.map((x) => [x.id, x]))
    const projectName = new Map(projects.map((p) => [p.id, p.title]))
    const senderOf = new Map<string, string>(), tagsOf = new Map<string, string[]>()
    for (const e of msgEdges) {
      if (e.rel === 'sent_by' && !senderOf.has(e.from)) senderOf.set(e.from, e.to)
      if (e.rel === 'tagged' && tagById.has(e.to)) tagsOf.set(e.from, [...(tagsOf.get(e.from) ?? []), e.to])
    }
    const openTasksOf = new Map<string, string[]>(), taskTags = new Map<string, string[]>(), taskPeople = new Map<string, string[]>()
    for (const e of taskEdges) {
      if (e.rel === 'mentioned_in') openTasksOf.set(e.to, [...(openTasksOf.get(e.to) ?? []), e.from])
      else if (e.rel === 'tagged' && tagById.has(e.to)) taskTags.set(e.from, [...(taskTags.get(e.from) ?? []), e.to])
      else if (e.rel === 'owed_to' || e.rel === 'assigned_to') taskPeople.set(e.from, [...(taskPeople.get(e.from) ?? []), e.to])
    }
    const projectsOfMessage = (id: string) => [...new Set((openTasksOf.get(id) ?? []).map((tid) => taskById.get(tid)?.projectId).filter((p): p is string => !!p))]
    const taskById = new Map(tasks.map((x) => [x.id, x]))
    const projectOfMessage = (id: string) => (openTasksOf.get(id) ?? []).map((tid) => taskById.get(tid)?.projectId).find((p): p is string => !!p) ?? null
    const directionOf = new Map(taskNodes.map((n) => [n.id, (n.props as { direction?: string }).direction ?? null]))
    const extractedByOf = new Map(taskNodes.map((n) => [n.id, (n.props as { extractedBy?: string }).extractedBy ?? null]))
    const eventProps = new Map(events.map((e) => [e.id, e.props as { serverId?: string; attendees?: number; meetUrl?: string | null; joinUrl?: string | null }]))

    // ---- queues under each grouping ----
    const systemQueueOf = (p: MsgProps): { id: string; label: string; kind: string; serverId: string | null } => {
      const srv = p.serverId ? serverById.get(p.serverId) : undefined
      if (p.source === 'google-chat') {
        const ch = channelOf(p)
        if (ch?.type === 'space') return { id: `chat:${p.serverId}:${ch.id}`, label: ch.name ?? 'Chat space', kind: 'chat', serverId: p.serverId }
        return { id: `chatdm:${p.serverId}`, label: 'Direct messages', kind: 'chat', serverId: p.serverId }
      }
      return { id: `mail:${p.serverId ?? p.source}`, label: srv ? 'Mail' : p.source, kind: 'mail', serverId: p.serverId }
    }
    const accountKey = (serverId: string | null) => {
      const label = serverId ? serverById.get(serverId)?.label : undefined
      return label ? { key: `acct:${label.toLowerCase()}`, label } : { key: 'acct:other', label: 'Other' }
    }

    const drafts: Draft[] = []
    const meta = new Map<string, { system: { id: string; label: string; kind: string; serverId: string | null }; personId: string | null; tagIds: string[] }>()

    // ---- messages: one item per thread, its newest message ----
    const threads = new Map<string, typeof messages[number]>()
    for (const m of messages) {
      const p = m.props as MsgProps
      const ch = channelOf(p)
      const key = `${p.serverId}|${ch && ch.type !== 'space' ? ch.id : p.threadKey}`
      const prev = threads.get(key)
      if (!prev || (prev.props as MsgProps).observedAt < p.observedAt) threads.set(key, m)
    }
    for (const m of threads.values()) {
      const p = m.props as MsgProps
      const personId = senderOf.get(m.id) ?? null
      const person = personId ? personById.get(personId) : undefined
      const fromEmail = (p.fromEmail ?? (person?.props as { email?: string } | undefined)?.email ?? '').toLowerCase()
      const labels = p.labels ?? null
      const ch = channelOf(p)
      const facts: FocusFacts = {
        kind: 'message',
        importance: p.importance ?? null,
        senderTier: ((person?.props as { tier?: Tier } | undefined)?.tier) ?? null,
        bulk: !!p.bulk || NO_REPLY.test(fromEmail) || !!labels?.some((l) => AUTOMATED_CATEGORIES.includes(l)) || (!ch && looksTransactional(m.title))
          || (tagsOf.get(m.id) ?? []).some((id) => AUTOMATED_TAGS.has((tagById.get(id)?.title ?? '').toLowerCase())),
        // Chat senders come as display names, so your own name counts as you
        fromMe: (!!fromEmail && me.emails.has(fromEmail)) || !!labels?.includes('SENT') || (!!me.name && displayName(p.from)?.toLowerCase() === me.name),
        direct: ch ? ch.type === 'dm' || !!p.dm : false,
        notice: !ch && isCalendarNotice(m.title),
        unread: labels ? labels.includes('UNREAD') : null,
        asks: looksLikeAsk(`${m.title} ${p.snippet ?? ''}`),
        hasOpenTasks: (openTasksOf.get(m.id) ?? []).length > 0,
        inProject: !!projectOfMessage(m.id),
        at: p.observedAt,
      }
      const s = score(facts, t)
      const system = systemQueueOf(p)
      const tagIds = tagsOf.get(m.id) ?? []
      meta.set(m.id, { system, personId, tagIds })
      drafts.push({
        id: `m:${m.id}`, type: 'message', title: p.source === 'google-chat' ? (displayName(p.from) ?? 'Chat message') + (p.snippet ? `: ${p.snippet}` : '') : m.title,
        from: displayName(p.from), at: p.observedAt, due: null, ...s,
        queues: { system: system.id, person: personId ? `person:${personId}` : null, project: projectOfMessage(m.id) ? `project:${projectOfMessage(m.id)}` : null, tag: tagIds[0] ? `tag:${tagIds[0]}` : null },
        refs: { messageId: m.id },
        keys: { sources: [system.id, ...(p.serverId ? [`conn:${p.serverId}`] : [])], tags: tagIds, projects: projectsOfMessage(m.id), people: personId ? [personId] : [] },
        boards: [],
        facts,
        extra: {
          subject: m.title, senderName: displayName(p.from), chat: !!ch, snippet: p.snippet ?? null, observedAt: p.observedAt,
          handledAt: (p as { handledAt?: string }).handledAt ?? null, handledAs: (p as { handledAs?: string }).handledAs ?? null,
          openTaskTitles: (openTasksOf.get(m.id) ?? []).map((tid) => taskById.get(tid)?.title ?? '').filter(Boolean),
          groupKey: accountKey(p.serverId).key,
        },
      })
    }

    // ---- tasks and meetings ----
    const serverOfTask = (x: CommitmentView): string | null => {
      if (x.meetingId) return eventProps.get(x.meetingId)?.serverId ?? null
      if (x.source) return servers.find((s) => s.label === x.source!.label && (s.catalogSlug ?? '') === x.source!.slug)?.id ?? null
      return null
    }
    for (const x of tasks) {
      const regarding = x.regarding?.messageId
      const via = regarding ? meta.get(regarding) : undefined
      let systemId: string | null = via?.system.id ?? null
      if (!systemId) {
        const sid = serverOfTask(x)
        const srv = sid ? serverById.get(sid) : undefined
        systemId = srv ? (srv.catalogSlug === 'google-calendar' ? `cal:${sid}` : `mail:${sid}`) : 'manual'
      }
      const serverId = via?.system.serverId ?? serverOfTask(x)
      const keys: ItemKeys = {
        sources: [systemId, ...(serverId ? [`conn:${serverId}`] : [])],
        tags: [...new Set([...(via?.tagIds ?? []), ...(taskTags.get(x.id) ?? [])])],
        projects: x.projectId ? [x.projectId] : [],
        people: [...new Set([...(via?.personId ? [via.personId] : []), ...(taskPeople.get(x.id) ?? [])])],
      }
      const queues = {
        system: systemId,
        person: via?.personId ? `person:${via.personId}` : null,
        project: x.projectId ? `project:${x.projectId}` : null,
        tag: keys.tags[0] ? `tag:${keys.tags[0]}` : null,
      }
      if (x.kind === 'meeting') {
        if (!x.startsAt || !x.endsAt) continue
        const attendees = x.meetingId ? Number(eventProps.get(x.meetingId)?.attendees ?? 0) : 0
        const s = score({ kind: 'meeting', start: x.startsAt, end: x.endsAt, attendees }, t)
        const ep = x.meetingId ? eventProps.get(x.meetingId) : undefined
        drafts.push({ id: `t:${x.id}`, type: 'meeting', title: x.title, from: null, at: x.startsAt, due: x.startsAt, ...s, queues, refs: { taskId: x.id, ...(x.meetingId ? { meetingId: x.meetingId } : {}) }, keys, boards: [],
          extra: { task: x, joinUrl: ep?.meetUrl ?? ep?.joinUrl ?? null, groupKey: accountKey(serverId).key } })
        continue
      }
      const s = score({
        kind: 'task', status: x.status as 'proposed' | 'open' | 'in_progress' | 'waiting', priority: x.priority,
        role: x.kind === 'prep' || x.kind === 'followup' ? x.kind : 'task', due: x.dueAt, inProject: !!x.projectId, iOwe: directionOf.get(x.id) === 'i_owe',
      }, t)
      const who = (taskPeople.get(x.id) ?? []).map((pid) => personById.get(pid)?.title).find((n): n is string => !!n) ?? null
      drafts.push({ id: `t:${x.id}`, type: 'task', title: x.title, from: null, at: x.dueAt ?? x.updatedAt, due: x.dueAt, ...s, queues, refs: { taskId: x.id, ...(x.meetingId ? { meetingId: x.meetingId } : {}) }, keys, boards: [],
        extra: { task: x, direction: directionOf.get(x.id) ?? null, extractedBy: extractedByOf.get(x.id) ?? null, counterpart: who, groupKey: x.meetingId || via || serverId ? accountKey(serverId).key : 'acct:you' } })
    }

    // ---- Taskboards: which boards each item is on, then the lens ----
    const boards = boardRows.map((b) => ({ id: b.id, name: b.name, colorToken: b.colorToken, rules: normalizeRules(b.rules) }))
    for (const d of drafts) d.boards = boardsForItem(d.keys, boards)
    const lens = o.previewRules ? 'preview' : o.board ?? 'all'
    const lensRules = o.previewRules ?? boards.find((b) => b.id === lens)?.rules ?? null
    const inLens = (d: Draft) => (lens === 'preview' ? matchesBoard(d.keys, o.previewRules!) : onLens(d.boards, lens))
    const live = (d: Draft) => d.lane !== 'skip'
    const counts = { all: drafts.filter(live).length, unsorted: drafts.filter((d) => live(d) && d.boards.length === 0).length }
    const boardSummaries = boards.map((b) => ({ id: b.id, name: b.name, colorToken: b.colorToken, count: drafts.filter((d) => live(d) && d.boards.includes(b.id)).length }))
    const everything = [...drafts]
    const shown = drafts.filter(inLens)
    drafts.length = 0
    drafts.push(...shown)
    // On a board, a quiet connection shows on the ring only if the board names it
    const boardNames = (queueId: string, serverId: string) => !lensRules || lensRules.include.sourceIds.includes(`conn:${serverId}`) || lensRules.include.sourceIds.includes(queueId)
    const quietAllowed = (queueId: string, serverId: string) => lens === 'all' || (lens !== 'unsorted' && boardNames(queueId, serverId))

    // ---- rings ----
    const weekAgo = new Date(t - 7 * DAY).toISOString()
    const signal = (d: Draft) => d.lane !== 'skip' && d.lane !== 'glance'
    const build = (grouping: FocusGrouping, describe: (queueId: string) => Omit<QueueAcc, 'volume7d' | 'signal7d' | 'lastAt'> | null, groupLabel: (key: string) => string): FocusRing => {
      const acc = new Map<string, QueueAcc>()
      for (const d of drafts) {
        const qid = d.queues[grouping]
        if (!qid) continue
        let q = acc.get(qid)
        if (!q) { const base = describe(qid); if (!base) continue; q = { ...base, volume7d: 0, signal7d: 0, lastAt: null }; acc.set(qid, q) }
        const recent = d.type !== 'message' || d.at >= weekAgo
        if (recent) q.volume7d++
        if (recent && signal(d)) q.signal7d++
        if (!q.lastAt || d.at > q.lastAt) q.lastAt = d.at
      }
      // Connected sources show on the system ring even when quiet
      if (grouping === 'system') {
        for (const s of servers) {
          if (s.catalogSlug === 'google-calendar' && !acc.has(`cal:${s.id}`) && quietAllowed(`cal:${s.id}`, s.id)) acc.set(`cal:${s.id}`, { ...describe(`cal:${s.id}`)!, volume7d: 0, signal7d: 0, lastAt: null })
          if (s.catalogSlug === 'gmail' && !acc.has(`mail:${s.id}`) && quietAllowed(`mail:${s.id}`, s.id)) acc.set(`mail:${s.id}`, { ...describe(`mail:${s.id}`)!, volume7d: 0, signal7d: 0, lastAt: null })
        }
      }
      let list = [...acc.values()].sort((a, b) => b.volume7d - a.volume7d || a.label.localeCompare(b.label))
      if (list.length > MAX_DOTS) {
        const keep = list.slice(0, MAX_DOTS - 1), rest = list.slice(MAX_DOTS - 1)
        const others: QueueAcc = { id: `${grouping}:others`, label: `${rest.length} more`, kind: 'others', groupKey: `${grouping}:others`, volume7d: 0, signal7d: 0, lastAt: null, lastCheckedAt: null }
        const folded = new Set(rest.map((q) => q.id))
        for (const q of rest) { others.volume7d += q.volume7d; others.signal7d += q.signal7d; if (q.lastAt && (!others.lastAt || q.lastAt > others.lastAt)) others.lastAt = q.lastAt }
        for (const d of drafts) if (d.queues[grouping] && folded.has(d.queues[grouping]!)) d.queues[grouping] = others.id
        list = [...keep, others]
      }
      // Arcs in a stable order: busiest group first
      const groupVolume = new Map<string, number>()
      for (const q of list) groupVolume.set(q.groupKey, (groupVolume.get(q.groupKey) ?? 0) + q.volume7d)
      const last = (k: string) => (k.endsWith(':others') || k.endsWith(':other') ? 1 : 0)
      const groups = [...groupVolume.keys()].sort((a, b) => last(a) - last(b) || (groupVolume.get(b)! - groupVolume.get(a)!) || a.localeCompare(b)).map((key) => ({ key, label: groupLabel(key) }))
      const order = new Map(groups.map((g, i) => [g.key, i]))
      list.sort((a, b) => order.get(a.groupKey)! - order.get(b.groupKey)! || (a.kind === 'others' ? 1 : 0) - (b.kind === 'others' ? 1 : 0) || b.volume7d - a.volume7d || a.label.localeCompare(b.label))
      return { groups, queues: list.map((q) => FocusQueueOf(q)) }
    }

    const sysDescribe = (qid: string): Omit<QueueAcc, 'volume7d' | 'signal7d' | 'lastAt'> | null => {
      if (qid === 'manual') return { id: qid, label: 'Typed by you', kind: 'manual', groupKey: 'acct:you', lastCheckedAt: null }
      const [kind, serverId, ...rest] = qid.split(':')
      const srv = serverId ? serverById.get(serverId) : undefined
      const acct = accountKey(srv?.id ?? null)
      const checked = srv?.lastSyncedAt?.toISOString() ?? null
      if (kind === 'cal') return { id: qid, label: 'Calendar', kind: 'calendar', groupKey: acct.key, lastCheckedAt: checked }
      if (kind === 'mail') return { id: qid, label: srv ? 'Mail' : (serverId ?? 'Mail'), kind: 'mail', groupKey: acct.key, lastCheckedAt: checked }
      if (kind === 'chatdm') return { id: qid, label: 'Direct messages', kind: 'chat', groupKey: acct.key, lastCheckedAt: checked }
      if (kind === 'chat') {
        const chId = rest.join(':')
        const sample = [...threads.values()].find((m) => { const ch = channelOf(m.props as MsgProps); return ch?.id === chId })
        return { id: qid, label: (sample && channelOf(sample.props as MsgProps)?.name) || 'Chat space', kind: 'chat', groupKey: acct.key, lastCheckedAt: checked }
      }
      return null
    }
    const sysGroupLabel = (key: string) => (key === 'acct:you' ? 'You' : key === 'acct:other' ? 'Other' : key.endsWith(':others') ? 'More' : key.slice(5))

    const personDescribe = (qid: string) => {
      const p = personById.get(qid.slice(7))
      if (!p) return null
      const email = (p.props as { email?: string }).email ?? null
      const dom = domainOf(email)
      return { id: qid, label: p.title || email || 'Someone', kind: 'person', groupKey: dom ? `dom:${dom}` : 'dom:other', lastCheckedAt: null }
    }
    const projectDescribe = (qid: string) => {
      const name = projectName.get(qid.slice(8))
      return name ? { id: qid, label: name, kind: 'project', groupKey: qid, lastCheckedAt: null } : null
    }
    const tagDescribe = (qid: string) => {
      const tg = tagById.get(qid.slice(4))
      return tg ? { id: qid, label: tg.title, kind: 'tag', groupKey: qid, lastCheckedAt: null } : null
    }

    const rings = {
      system: build('system', sysDescribe, sysGroupLabel),
      person: build('person', personDescribe, (k) => (k === 'dom:other' ? 'Other' : k === 'person:others' ? 'More people' : k.slice(4))),
      project: build('project', projectDescribe, (k) => (k === 'project:others' ? 'More projects' : projectName.get(k.slice(8)) ?? 'Project')),
      tag: build('tag', tagDescribe, (k) => (k === 'tag:others' ? 'More tags' : tagById.get(k.slice(4))?.title ?? 'Tag')),
    }

    const items: FocusItem[] = drafts
      .map(({ facts: _f, extra: _e, ...d }) => ({ ...d, reasons: d.reasons.slice(0, 3) }))
      .sort((a, b) => (LANE_RANK[a.lane] ?? 9) - (LANE_RANK[b.lane] ?? 9) || laneOrder(a, b))
    return { view: { generatedAt: now.toISOString(), sources: rings.system.queues, rings, items, board: lens, boards: boardSummaries, counts }, shown: [...drafts], everything }
  }
}

const FocusQueueOf = (q: QueueAcc): FocusQueue => ({ id: q.id, label: q.label, kind: q.kind, groupKey: q.groupKey, volume7d: q.volume7d, signal7d: q.signal7d, lastAt: q.lastAt, lastCheckedAt: q.lastCheckedAt })
