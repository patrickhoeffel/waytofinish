import { and, eq, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { commitments, edges, nodes, users, type TaskboardRules, type TodoItem, type TodoView } from '@weftotum/schema'
import type { Graph } from './index'
import { Focus, type FocusDraft } from './focus'
import { matchesBoard, onLens } from './taskboard-rules'
import { buildTodo, dayIn, groupTodo } from './todo'

export type HandledAs = 'read' | 'replied' | 'no_reply'

/**
 * The to-do list: zero or one task per thread, task or meeting, in groups Now · Today · Later ·
 * Waiting, under a Taskboard lens and optionally narrowed to one source. Also how close the inbox is
 * to finished, and how fast it got there today.
 */
export class Todo {
  constructor(private readonly db: Db, private readonly userId: string, private readonly graph: Graph) {}

  async view(now = new Date(), o: { board?: string; source?: string } = {}): Promise<TodoView> {
    const lensId = o.board ?? 'all'
    const [collected, [u]] = await Promise.all([
      new Focus(this.db, this.userId, this.graph).collect(now, { board: 'all' }),
      this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, this.userId)).limit(1),
    ])
    const tz = u?.timezone || 'UTC'
    const all = collected.everything
    // Which boards each item is on, through the draft it came from
    const boardsOf = new Map<string, string[]>()
    for (const d of all) for (const id of itemIdsOf(d)) boardsOf.set(id, d.boards)
    const itemsAll = buildTodo(all, { now, tz })
    const onBoards = (i: TodoItem) => boardsOf.get(i.id) ?? []
    const boards = collected.boards.map((b) => ({ ...b, count: itemsAll.filter((i) => onBoards(i).includes(b.id)).length }))
    const counts = { all: itemsAll.length, unsorted: itemsAll.filter((i) => onBoards(i).length === 0).length }

    const inLens = (boardIds: string[]) => onLens(boardIds, lensId)
    let items = itemsAll.filter((i) => inLens(onBoards(i)))
    if (o.source) {
      const source = o.source
      const fromSource = new Set(all.filter((d) => d.queues.system === source || d.keys.sources.includes(source)).flatMap(itemIdsOf))
      items = items.filter((i) => fromSource.has(i.id) || i.sourceId === source)
    }

    // The catch-up measure, over the threads in the lens
    const today = dayIn(tz, now)
    const threads = all.filter((d) => d.type === 'message' && inLens(d.boards))
    const handledToday = threads.filter((d) => d.extra?.handledAt && dayIn(tz, d.extra.handledAt) === today)
    const waits = handledToday
      .map((d) => (new Date(d.extra!.handledAt!).getTime() - new Date(d.extra!.observedAt ?? d.at).getTime()) / 60_000)
      .filter((m) => m >= 0).sort((a, b) => a - b)
    const median = waits.length ? Math.round(waits.length % 2 ? waits[(waits.length - 1) / 2]! : (waits[waits.length / 2 - 1]! + waits[waits.length / 2]!) / 2) : null
    const readLeft = items.filter((i) => i.verb === 'read').length
    const replyLeft = items.filter((i) => i.verb === 'reply').length
    const nudgeLeft = items.filter((i) => i.verb === 'nudge' && i.group !== 'waiting').length

    const lensDrafts = lensId === 'all' ? null : all.filter((d) => inLens(d.boards))
    return {
      generatedAt: now.toISOString(),
      groups: groupTodo(items),
      finished: { inboxFinished: readLeft + replyLeft + nudgeLeft === 0, readLeft, replyLeft, clearedToday: handledToday.length, medianWaitTodayMinutes: median },
      board: lensId,
      boards,
      counts,
      lens: lensDrafts
        ? { messageIds: lensDrafts.flatMap((d) => (d.refs.messageId ? [d.refs.messageId] : [])), taskIds: lensDrafts.flatMap((d) => (d.refs.taskId ? [d.refs.taskId] : [])) }
        : null,
    }
  }

  /** The board editor's live count: how many to-do items these rules would show */
  async previewCount(rules: TaskboardRules, now = new Date()): Promise<number> {
    const [collected, [u]] = await Promise.all([
      new Focus(this.db, this.userId, this.graph).collect(now, { board: 'all' }),
      this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, this.userId)).limit(1),
    ])
    return buildTodo(collected.everything.filter((d) => matchesBoard(d.keys, rules)), { now, tz: u?.timezone || 'UTC' }).length
  }

  /**
   * Marks a thread handled: read, replied, or "no reply needed". A newer message in the thread
   * reopens it. This is the one place a disposition reaches a thread, so it is also where marking the
   * message read in Gmail or Google Chat will go (needs Gmail's modify scope; not done yet).
   */
  async markThreadHandled(messageId: string, as: HandledAs, at = new Date()): Promise<boolean> {
    const [n] = await this.db.select({ id: nodes.id, props: nodes.props }).from(nodes)
      .where(and(eq(nodes.id, messageId), eq(nodes.userId, this.userId), eq(nodes.kind, 'message'))).limit(1)
    if (!n) return false
    await this.db.update(nodes).set({ props: { ...(n.props as Record<string, unknown>), handledAt: at.toISOString(), handledAs: as }, updatedAt: new Date() }).where(eq(nodes.id, n.id))
    // Seam: write-back (mark read in Gmail or Chat) goes here, once the connection has the scope
    return true
  }

  private async clearThreadHandled(messageId: string): Promise<boolean> {
    const [n] = await this.db.select({ id: nodes.id, props: nodes.props }).from(nodes)
      .where(and(eq(nodes.id, messageId), eq(nodes.userId, this.userId), eq(nodes.kind, 'message'))).limit(1)
    if (!n) return false
    const { handledAt: _a, handledAs: _b, ...rest } = n.props as Record<string, unknown>
    await this.db.update(nodes).set({ props: rest, updatedAt: new Date() }).where(eq(nodes.id, n.id))
    return true
  }

  /** The commitment behind a task or meeting item */
  private async commitmentOf(itemId: string): Promise<string | null> {
    if (itemId.startsWith('task:')) return itemId.slice(5)
    if (!itemId.startsWith('meeting:')) return null
    const eventId = itemId.slice(8)
    const [row] = await this.db.select({ id: edges.fromId }).from(edges)
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(edges.userId, this.userId), eq(edges.toId, eventId), eq(edges.relation, 'scheduled_as'), sql`${commitments.status} <> 'dropped'`)).limit(1)
    return row?.id ?? null
  }

  /** Disposes of an item: a thread is marked read or "no reply needed"; a task or meeting is done */
  async handle(itemId: string, as: 'read' | 'no_reply' | 'done'): Promise<boolean> {
    if (itemId.startsWith('thread:')) return this.markThreadHandled(itemId.slice(7), as === 'no_reply' ? 'no_reply' : 'read')
    const id = await this.commitmentOf(itemId)
    if (!id) return false
    const current = await this.graph.getCommitment(id)
    if (!current) return false
    await this.db.update(nodes).set({ props: sql`${nodes.props} || ${JSON.stringify({ undoStatus: current.status })}::jsonb` }).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId)))
    return !!(await this.graph.updateCommitment(id, { status: 'done' }))
  }

  /** Puts an item back as it was before its last disposition */
  async undo(itemId: string): Promise<boolean> {
    if (itemId.startsWith('thread:')) return this.clearThreadHandled(itemId.slice(7))
    const id = await this.commitmentOf(itemId) ?? (itemId.startsWith('meeting:') ? await this.doneMeetingTask(itemId.slice(8)) : null)
    if (!id) return false
    const [n] = await this.db.select({ props: nodes.props }).from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId))).limit(1)
    const prev = (n?.props as { undoStatus?: string } | undefined)?.undoStatus
    const status = prev === 'proposed' || prev === 'in_progress' || prev === 'waiting' ? prev : 'open'
    return !!(await this.graph.updateCommitment(id, { status }))
  }

  private async doneMeetingTask(eventId: string): Promise<string | null> {
    const [row] = await this.db.select({ id: edges.fromId }).from(edges)
      .where(and(eq(edges.userId, this.userId), eq(edges.toId, eventId), eq(edges.relation, 'scheduled_as'))).limit(1)
    return row?.id ?? null
  }
}

/** The to-do item ids a scored draft can become */
function itemIdsOf(d: FocusDraft): string[] {
  if (d.type === 'message') return d.refs.messageId ? [`thread:${d.refs.messageId}`] : []
  const ids: string[] = []
  if (d.refs.taskId) ids.push(`task:${d.refs.taskId}`)
  if (d.type === 'meeting') ids.push(`meeting:${d.extra?.task?.meetingId ?? d.refs.meetingId ?? d.refs.taskId}`)
  return ids
}
