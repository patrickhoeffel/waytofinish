import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { asGoogleAccount, extractLinks, isBoilerplate, isJoinProvider, type FetchedAttachment, type FoundLink } from '@weftotum/mcp'
import { commitments, edges, mcpServers, nodes, type CommitmentStatus, type DocProvider, type DocumentView } from '@weftotum/schema'
import type { Graph } from './index'

/**
 * Materials: the attachments and links found in messages, stored as `document` nodes attached to
 * the messages they arrived in (one node per file or URL, however many messages carry it). Meetings
 * reach them through their linked messages; a "Read the materials" prep task keeps a checklist of
 * them that ticks itself as you open each one. Nothing here opens a link: that is the user's click.
 */
export type DocProps = {
  docKind: 'file' | 'link'
  provider: DocProvider
  mimeType: string | null
  size: number | null
  url: string | null
  /** Dedupe key: file:<lower name>:<size> or link:<normalised url> */
  key: string
  actionable: boolean
  attachment?: { serverId: string | null; gmailMessageId: string; attachmentId: string }
  opened?: boolean
}
export type ChecklistEntry = { documentId: string; done: boolean }
type TaskProps = { kind?: string; checklist?: ChecklistEntry[]; extractedBy?: string }
type EventLike = { start: string; end?: string; cancelled?: boolean; dismissed?: boolean; allDay?: boolean; owned?: boolean; meetUrl?: string | null; description?: string | null; location?: string | null; joinUrl?: string | null; joinProvider?: JoinProvider | null; joinFrom?: string | null }
type MessageLike = { serverId: string | null; source: string; from: string | null; observedAt: string }
export type JoinProvider = 'zoom' | 'meet' | 'teams' | 'webex'

const LIVE: CommitmentStatus[] = ['proposed', 'open', 'in_progress', 'waiting']
/** Links per message worth keeping; newsletters carry hundreds */
const MAX_LINKS = 40
/** Prep tasks that only say "read the agenda / materials", which the materials task replaces */
const READING_PREP = /\b(agenda|materials?|pre-?reads?|board (pack|packet|book)s?|reports?|packet|read(ing)? (the|through))\b/i
const SOCIAL = /(^|\.)(linkedin|facebook|twitter|x|instagram|youtube|tiktok|threads)\.(com|net)$/

/** Signature and footer links (home pages, social profiles) are not materials. */
function worthKeeping(l: FoundLink): boolean {
  if (l.provider !== 'web') return true
  try {
    const u = new URL(l.url)
    if (SOCIAL.test(u.hostname)) return false
    return u.pathname.replace(/\/+$/, '') !== '' || u.search !== ''
  } catch { return false }
}

/** A document goes on the reading checklist: files and cloud documents, nothing that acts when opened. */
export const isReadable = (d: Pick<DocumentView, 'kind' | 'provider' | 'actionable'>) =>
  !d.actionable && (d.kind === 'file' || (d.provider !== 'web' && !isJoinProvider(d.provider as FoundLink['provider'])))

const displayName = (from: string | null) => (from ? from.replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '').trim() || from : null)

export class Materials {
  constructor(private readonly db: Db, private readonly userId: string, private readonly graph: Graph) {}

  /**
   * Stores what a message carries. Re-ingesting the same thread adds only what is new; a file sent
   * again in a later message (same name and size) is the same document. Returns how many were new.
   */
  /**
   * Removes stored links that the extractor now treats as footer boilerplate (legal pages, preference
   * centres, social profiles). Links you opened are kept. Returns how many were removed.
   */
  async pruneBoilerplate(): Promise<number> {
    const links = await this.db.select({ id: nodes.id, title: nodes.title, props: nodes.props }).from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'document'), sql`${nodes.props}->>'docKind' = 'link'`))
    const drop = links.filter((l) => {
      const p = l.props as DocProps
      return !p.opened && !!p.url && (isBoilerplate(p.url, l.title) || !worthKeeping({ url: p.url, label: l.title, provider: p.provider as FoundLink['provider'], actionable: !!p.actionable }))
    }).map((l) => l.id)
    if (drop.length === 0) return 0
    await this.db.delete(edges).where(and(eq(edges.userId, this.userId), inArray(edges.fromId, drop)))
    await this.db.delete(nodes).where(and(eq(nodes.userId, this.userId), inArray(nodes.id, drop)))
    return drop.length
  }

  async store(messageId: string, o: { serverId: string | null; attachments?: FetchedAttachment[] | undefined; links?: FoundLink[] | undefined }): Promise<number> {
    type Want = { key: string; title: string; props: DocProps }
    const want: Want[] = []
    for (const a of o.attachments ?? []) {
      const key = `file:${a.name.trim().toLowerCase()}:${a.size ?? ''}`
      want.push({ key, title: a.name.trim().slice(0, 200), props: { docKind: 'file', provider: 'gmail-attachment', mimeType: a.mimeType, size: a.size, url: null, key, actionable: false, attachment: { serverId: o.serverId, gmailMessageId: a.gmailMessageId, attachmentId: a.attachmentId } } })
    }
    for (const l of (o.links ?? []).filter(worthKeeping).slice(0, MAX_LINKS)) {
      const key = `link:${l.url}`
      want.push({ key, title: l.label.slice(0, 200), props: { docKind: 'link', provider: l.provider, mimeType: null, size: null, url: l.url, key, actionable: l.actionable } })
    }
    const unique = [...new Map(want.map((w) => [w.key, w])).values()]
    if (unique.length === 0) return 0
    const existing = await this.db.select({ id: nodes.id, key: sql<string>`${nodes.props}->>'key'` }).from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'document'), inArray(sql`${nodes.props}->>'key'`, unique.map((w) => w.key))))
    const byKey = new Map(existing.map((e) => [e.key, e.id]))
    let created = 0
    for (const w of unique) {
      let id = byKey.get(w.key)
      if (!id) {
        const [n] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'document', title: w.title, props: w.props }).returning()
        if (!n) throw new Error('insert returned no document')
        id = n.id
        created++
      }
      await this.graph.link(id, messageId, 'attached_to')
    }
    return created
  }

  async getDocument(id: string): Promise<{ id: string; title: string; props: DocProps } | null> {
    const [n] = await this.db.select().from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'document'))).limit(1)
    return n ? { id: n.id, title: n.title, props: n.props as DocProps } : null
  }

  /** Documents of several messages, each once, with the earliest message that carried it. */
  private async documentsOf(messageIds: string[]): Promise<DocumentView[]> {
    if (messageIds.length === 0) return []
    const rows = await this.db
      .select({ doc: nodes, messageId: edges.toId })
      .from(edges)
      .innerJoin(nodes, eq(nodes.id, edges.fromId))
      .where(and(eq(edges.userId, this.userId), eq(edges.relation, 'attached_to'), inArray(edges.toId, messageIds), eq(nodes.kind, 'document')))
    if (rows.length === 0) return []
    const msgs = await this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), inArray(nodes.id, [...new Set(rows.map((r) => r.messageId))])))
    const msgById = new Map(msgs.map((m) => [m.id, { title: m.title, p: m.props as MessageLike }]))
    const servers = await this.db.select({ id: mcpServers.id, label: mcpServers.label }).from(mcpServers).where(eq(mcpServers.userId, this.userId))
    const labelOf = new Map(servers.map((s) => [s.id, s.label]))
    const byDoc = new Map<string, DocumentView>()
    for (const r of rows) {
      const m = msgById.get(r.messageId)
      if (!m) continue
      const p = r.doc.props as DocProps
      const prior = byDoc.get(r.doc.id)
      if (prior && prior.from.at <= m.p.observedAt) continue
      byDoc.set(r.doc.id, {
        id: r.doc.id,
        kind: p.docKind,
        provider: p.provider,
        name: r.doc.title,
        mimeType: p.mimeType ?? null,
        size: p.size ?? null,
        // Google links open as the account the message came through
        url: p.docKind === 'link' ? asGoogleAccount(p.url, m.p.serverId ? labelOf.get(m.p.serverId) : null) : null,
        actionable: !!p.actionable,
        opened: !!p.opened,
        from: { messageId: r.messageId, title: m.title, sender: displayName(m.p.from), at: m.p.observedAt },
      })
    }
    return [...byDoc.values()].sort((a, b) => a.from.at.localeCompare(b.from.at) || (a.kind === b.kind ? 0 : a.kind === 'file' ? -1 : 1) || a.name.localeCompare(b.name))
  }

  async forMessage(messageId: string): Promise<DocumentView[]> {
    return this.documentsOf([messageId])
  }

  /** Everything the meeting's linked messages carry, in the order it arrived. Join links are left out. */
  async forEvent(eventId: string, o: { includeJoin?: boolean } = {}): Promise<DocumentView[]> {
    const linked = await this.db.select({ id: edges.fromId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.toId, eventId), eq(edges.relation, 'about')))
    const docs = await this.documentsOf(linked.map((l) => l.id))
    return o.includeJoin ? docs : docs.filter((d) => !isJoinProvider(d.provider as FoundLink['provider']))
  }

  /** For a meeting (or its prep and follow-ups): the meeting's materials; otherwise the task's messages'. */
  async forTask(taskId: string): Promise<DocumentView[]> {
    // follows_up also points at messages (a message's follow-up task): only an event makes it a meeting task
    const ev = await this.db.select({ id: edges.toId }).from(edges).innerJoin(nodes, eq(nodes.id, edges.toId))
      .where(and(eq(edges.userId, this.userId), eq(edges.fromId, taskId), inArray(edges.relation, ['scheduled_as', 'prepares_for', 'follows_up']), eq(nodes.kind, 'event'))).limit(1)
    if (ev[0]) return this.forEvent(ev[0].id)
    const msgs = await this.db.select({ id: edges.toId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, taskId), eq(edges.relation, 'mentioned_in')))
    return (await this.documentsOf(msgs.map((m) => m.id))).filter((d) => !isJoinProvider(d.provider as FoundLink['provider']))
  }

  /** Checklist labels for tasks that carry one (keyed by task id). */
  async checklists(tasks: { id: string; props: unknown }[]): Promise<Map<string, { documentId: string; label: string; done: boolean }[]>> {
    const lists = tasks.flatMap((t) => { const c = (t.props as TaskProps | null)?.checklist; return (t.props as TaskProps | null)?.kind === 'materials' && Array.isArray(c) ? [{ id: t.id, c }] : [] })
    const out = new Map<string, { documentId: string; label: string; done: boolean }[]>()
    if (lists.length === 0) return out
    const ids = [...new Set(lists.flatMap((l) => l.c.map((x) => x.documentId)))]
    const docs = ids.length ? await this.db.select({ id: nodes.id, title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), inArray(nodes.id, ids))) : []
    const title = new Map(docs.map((d) => [d.id, d.title]))
    for (const l of lists) out.set(l.id, l.c.filter((x) => title.has(x.documentId)).map((x) => ({ documentId: x.documentId, label: title.get(x.documentId)!, done: !!x.done })))
    return out
  }

  /**
   * Records that you opened a document (or un-ticked it). Every materials checklist holding it
   * follows; a checklist with everything done completes its task, and un-ticking reopens it.
   */
  async markOpened(documentId: string, opened: boolean): Promise<boolean> {
    const doc = await this.getDocument(documentId)
    if (!doc) return false
    await this.db.update(nodes).set({ props: { ...doc.props, opened }, updatedAt: new Date() }).where(eq(nodes.id, documentId))
    const tasks = await this.db.select({ n: nodes, status: commitments.status }).from(nodes).innerJoin(commitments, eq(commitments.nodeId, nodes.id))
      .where(and(eq(nodes.userId, this.userId), sql`${nodes.props}->>'kind' = 'materials'`, sql`${nodes.props}->'checklist' @> ${JSON.stringify([{ documentId }])}::jsonb`))
    for (const t of tasks) {
      const p = t.n.props as TaskProps
      const checklist = (p.checklist ?? []).map((x) => (x.documentId === documentId ? { ...x, done: opened } : x))
      await this.saveChecklist(t.n.id, p, checklist, t.status)
    }
    return true
  }

  private async saveChecklist(taskId: string, p: TaskProps, checklist: ChecklistEntry[], status: CommitmentStatus) {
    await this.db.update(nodes).set({ props: { ...p, checklist }, updatedAt: new Date() }).where(eq(nodes.id, taskId))
    const all = checklist.length > 0 && checklist.every((x) => x.done)
    if (all && LIVE.includes(status) && status !== 'proposed') {
      await this.db.update(commitments).set({ status: 'done', completedAt: new Date(), updatedAt: new Date() }).where(eq(commitments.nodeId, taskId))
    } else if (!all && status === 'done' && checklist.length > 0) {
      await this.db.update(commitments).set({ status: 'open', completedAt: null, updatedAt: new Date() }).where(eq(commitments.nodeId, taskId))
    }
  }

  /** Upcoming timed meetings of yours that still have a live meeting task. */
  private async upcomingMeetings(now: Date) {
    const rows = await this.db
      .select({ n: nodes, taskId: edges.fromId })
      .from(nodes)
      .innerJoin(edges, and(eq(edges.toId, nodes.id), eq(edges.relation, 'scheduled_as')))
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), inArray(commitments.status, LIVE), sql`${nodes.props}->>'start' > ${now.toISOString()}`))
    return rows.filter(({ n }) => { const p = n.props as EventLike; return !p.cancelled && !p.dismissed && !p.allDay && p.owned !== false })
  }

  /**
   * One "Read the materials" prep task per upcoming meeting that has something to read, due 18 hours
   * before it starts. Its checklist follows the meeting's material: new documents are added, and
   * those whose message was unlinked are dropped. When it is created, the prep agent's untouched
   * "read the agenda" style proposals for the same meeting are dropped as duplicates.
   */
  async syncPrep(now = new Date()): Promise<{ created: number; updated: number }> {
    let created = 0, updated = 0
    for (const { n: ev, taskId } of await this.upcomingMeetings(now)) {
      const readable = (await this.forEvent(ev.id)).filter(isReadable)
      const prepRows = await this.db
        .select({ n: nodes, status: commitments.status })
        .from(edges)
        .innerJoin(nodes, eq(nodes.id, edges.fromId))
        .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
        .where(and(eq(edges.userId, this.userId), eq(edges.toId, ev.id), eq(edges.relation, 'prepares_for')))
      const mine = prepRows.find((r) => (r.n.props as TaskProps).kind === 'materials')
      if (!mine) {
        if (readable.length === 0) continue
        const start = new Date((ev.props as EventLike).start).getTime()
        const t = await this.graph.addLinkedTask(taskId, 'prep', `Read the materials for ${ev.title}`, {
          dueAt: new Date(start - 18 * 3_600_000).toISOString(),
          props: { kind: 'materials', checklist: readable.map((d) => ({ documentId: d.id, done: d.opened })) },
        })
        if (!t) continue
        created++
        if (readable.every((d) => d.opened)) await this.saveChecklist(t.id, { kind: 'materials' }, readable.map((d) => ({ documentId: d.id, done: true })), 'open')
        await this.dropReadingProposals(prepRows)
        continue
      }
      // A materials task you dropped stays dropped
      if (mine.status === 'dropped') continue
      // The prep agent may have proposed "read the agenda" after the materials task existed
      await this.dropReadingProposals(prepRows)
      const p = mine.n.props as TaskProps
      const prior = new Map((p.checklist ?? []).map((x) => [x.documentId, x.done]))
      const next = readable.map((d) => ({ documentId: d.id, done: prior.get(d.id) ?? d.opened }))
      const same = next.length === prior.size && next.every((x) => prior.get(x.documentId) === x.done)
      if (same) continue
      updated++
      if (next.length === 0) {
        // Its material was unlinked: nothing left to read
        await this.db.update(nodes).set({ props: { ...p, checklist: [] }, updatedAt: new Date() }).where(eq(nodes.id, mine.n.id))
        if (mine.status !== 'done') await this.db.update(commitments).set({ status: 'dropped', updatedAt: new Date() }).where(eq(commitments.nodeId, mine.n.id))
        continue
      }
      await this.saveChecklist(mine.n.id, p, next, mine.status)
    }
    return { created, updated }
  }

  /** The prep agent's untouched reading proposals duplicate the materials task; accepted ones stay. */
  private async dropReadingProposals(rows: { n: typeof nodes.$inferSelect; status: CommitmentStatus }[]) {
    for (const r of rows) {
      const p = r.n.props as TaskProps
      if (r.status === 'proposed' && p.extractedBy === 'meeting-prep' && p.kind !== 'materials' && READING_PREP.test(r.n.title)) {
        await this.db.update(commitments).set({ status: 'dropped', updatedAt: new Date() }).where(eq(commitments.nodeId, r.n.id))
      }
    }
  }

  /**
   * A join link for meetings whose invite has none: the invite's own description or location first,
   * then the newest linked message that carries a Zoom, Meet, Teams or Webex link. Cleared again when
   * that message is unlinked. Meetings from the last day through the next three weeks.
   */
  async syncJoinLinks(now = new Date()): Promise<number> {
    const lo = new Date(now.getTime() - 86_400_000).toISOString(), hi = new Date(now.getTime() + 21 * 86_400_000).toISOString()
    const events = await this.db.select().from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'event'), sql`${nodes.props}->>'start' > ${lo}`, sql`${nodes.props}->>'start' < ${hi}`))
    let changed = 0
    for (const ev of events) {
      const p = ev.props as EventLike
      if (p.cancelled || p.meetUrl) continue
      let found: { url: string; provider: JoinProvider; from: string } | null = null
      const own = extractLinks({ text: `${p.location ?? ''}\n${p.description ?? ''}`, html: /<a\b/i.test(p.description ?? '') ? p.description ?? null : null }).find((l) => isJoinProvider(l.provider))
      if (own && isJoinProvider(own.provider)) found = { url: own.url, provider: own.provider, from: 'the invite description' }
      if (!found) {
        const docs = (await this.forEvent(ev.id, { includeJoin: true })).filter((d) => isJoinProvider(d.provider as FoundLink['provider']) && d.url)
        const newest = docs.sort((a, b) => b.from.at.localeCompare(a.from.at))[0]
        if (newest) {
          const [m] = await this.db.select({ props: nodes.props }).from(nodes).where(eq(nodes.id, newest.from.messageId)).limit(1)
          const what = (m?.props as MessageLike | undefined)?.source === 'google-chat' ? 'chat message' : 'email'
          found = { url: newest.url!, provider: newest.provider as JoinProvider, from: newest.from.sender ? `${newest.from.sender}'s ${what}` : `a linked ${what}` }
        }
      }
      if ((p.joinUrl ?? null) === (found?.url ?? null) && (p.joinFrom ?? null) === (found?.from ?? null)) continue
      const { joinUrl: _u, joinProvider: _p, joinFrom: _f, ...rest } = p
      void _u; void _p; void _f
      await this.db.update(nodes).set({ props: { ...rest, ...(found ? { joinUrl: found.url, joinProvider: found.provider, joinFrom: found.from } : {}) }, updatedAt: new Date() }).where(eq(nodes.id, ev.id))
      changed++
    }
    return changed
  }
}
