import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { catalogEntry } from '@weftotum/mcp'
import { edges, mcpServers, nodes, taskboards, TaskboardSettings, type CreateTaskboard, type TaskboardOptions, type TaskboardView, type UpdateTaskboard } from '@weftotum/schema'
import type { Graph } from './index'
import { EMPTY_RULES, normalizeRules } from './taskboard-rules'

const settingsOf = (raw: unknown) => TaskboardSettings.parse(raw ?? {})
const toView = (r: typeof taskboards.$inferSelect): TaskboardView => ({
  id: r.id, name: r.name, colorToken: r.colorToken, position: r.position, rules: normalizeRules(r.rules), settings: settingsOf(r.settings),
})

/**
 * Taskboards: named lenses over the graph (see taskboard-rules). Stored per user; every query is
 * scoped to that user. Deleting a board deletes only the lens, never the items it showed.
 */
export class Taskboards {
  constructor(private readonly db: Db, private readonly userId: string, private readonly graph: Graph) {}

  async list(): Promise<TaskboardView[]> {
    const rows = await this.db.select().from(taskboards).where(eq(taskboards.userId, this.userId)).orderBy(asc(taskboards.position), asc(taskboards.createdAt))
    return rows.map(toView)
  }

  async get(id: string): Promise<TaskboardView | null> {
    const [r] = await this.db.select().from(taskboards).where(and(eq(taskboards.id, id), eq(taskboards.userId, this.userId))).limit(1)
    return r ? toView(r) : null
  }

  async create(input: CreateTaskboard): Promise<TaskboardView> {
    const [{ next } = { next: 0 }] = await this.db.select({ next: sql<number>`coalesce(max(${taskboards.position}) + 1, 0)::int` }).from(taskboards).where(eq(taskboards.userId, this.userId))
    const [r] = await this.db.insert(taskboards).values({
      userId: this.userId, name: input.name.trim(), colorToken: input.colorToken ?? `group-${next % 10}`, position: next,
      rules: input.rules ?? EMPTY_RULES, settings: settingsOf(input.settings ?? {}),
    }).returning()
    if (!r) throw new Error('insert returned no taskboard')
    return toView(r)
  }

  async update(id: string, patch: UpdateTaskboard): Promise<TaskboardView | null> {
    const current = await this.get(id)
    if (!current) return null
    const [r] = await this.db.update(taskboards).set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.colorToken !== undefined ? { colorToken: patch.colorToken } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
      ...(patch.rules !== undefined ? { rules: patch.rules } : {}),
      ...(patch.settings !== undefined ? { settings: settingsOf({ ...current.settings, ...patch.settings }) } : {}),
      updatedAt: new Date(),
    }).where(and(eq(taskboards.id, id), eq(taskboards.userId, this.userId))).returning()
    return r ? toView(r) : null
  }

  async remove(id: string): Promise<boolean> {
    const r = await this.db.delete(taskboards).where(and(eq(taskboards.id, id), eq(taskboards.userId, this.userId))).returning()
    return r.length > 0
  }

  /**
   * A task typed on a board joins it through the board's first included project, else its first
   * included tag. A board with neither can't claim it, so the task lands on Unsorted.
   */
  async addTask(id: string, input: { title: string; dueAt?: string | undefined }): Promise<{ taskId: string; joinedBy: 'project' | 'tag' | null } | null> {
    const board = await this.get(id)
    if (!board) return null
    const created = await this.graph.createCommitment({ title: input.title, priority: 0, ...(input.dueAt ? { dueAt: input.dueAt } : {}) }, { by: 'user' })
    const project = board.rules.include.projectIds[0]
    const tag = board.rules.include.tagIds[0]
    if (project && await this.owns(project, 'project')) {
      await this.graph.projects.setTaskProject(created.id, project)
      return { taskId: created.id, joinedBy: 'project' }
    }
    if (tag && await this.owns(tag, 'tag')) {
      await this.graph.link(created.id, tag, 'tagged', { by: 'user' })
      return { taskId: created.id, joinedBy: 'tag' }
    }
    return { taskId: created.id, joinedBy: null }
  }

  private async owns(nodeId: string, kind: 'project' | 'tag') {
    const [n] = await this.db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.id, nodeId), eq(nodes.userId, this.userId), eq(nodes.kind, kind))).limit(1)
    return !!n
  }

  /** What the editor can pick: connections and their queues, tags, projects, and the people you hear from */
  async options(): Promise<TaskboardOptions> {
    const [servers, tags, projects, people, view] = await Promise.all([
      this.db.select().from(mcpServers).where(eq(mcpServers.userId, this.userId)),
      this.db.select({ id: nodes.id, title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag'))).orderBy(asc(nodes.title)),
      this.db.select({ id: nodes.id, title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))).orderBy(asc(nodes.title)),
      // The people you hear from most, by how many messages they sent
      this.db.select({ id: nodes.id, title: nodes.title, props: nodes.props, n: sql<number>`count(${edges.id})::int` }).from(nodes)
        .leftJoin(edges, and(eq(edges.toId, nodes.id), eq(edges.relation, 'sent_by')))
        .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'person')))
        .groupBy(nodes.id).orderBy(desc(sql`count(${edges.id})`), asc(nodes.title)).limit(300),
      this.graph.focusView(),
    ])
    const sources: TaskboardOptions['sources'] = []
    for (const s of servers) {
      const name = catalogEntry(s.catalogSlug ?? '')?.name ?? s.catalogSlug ?? 'Connection'
      sources.push({ id: `conn:${s.id}`, label: `${name} · all of it`, group: s.label })
    }
    // Single queues worth picking on their own: chat spaces, direct messages, and "Typed by you"
    for (const q of view.rings.system.queues) {
      if (q.kind === 'chat' || q.kind === 'manual') sources.push({ id: q.id, label: q.label, group: q.kind === 'manual' ? 'You' : (q.groupKey.startsWith('acct:') ? q.groupKey.slice(5) : q.groupKey) })
    }
    return {
      sources,
      tags: tags.map((t) => ({ id: t.id, label: t.title })),
      projects: projects.map((p) => ({ id: p.id, label: p.title })),
      people: people.map((p) => ({ id: p.id, label: p.title || ((p.props as { email?: string }).email ?? 'Someone'), detail: (p.props as { email?: string }).email ?? null })),
    }
  }
}
