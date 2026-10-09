import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { commitments, edges, nodes, resolvePreferences, users, type CreateProject, type ProjectView, type UpdateProject } from '@weftotum/schema'

type ProjectProps = { description?: string | null; color?: string | null; definedBy?: 'user' | 'agent' }

/** A project the agents are told about: yours first, with what belongs in each */
export type KnownProject = { name: string; description: string | null; mine: boolean }

export class ProjectConflict extends Error {
  constructor(name: string) { super(`You already have a project called "${name}"`) }
}

/**
 * Projects: ones you define (name, description, colour) and ones agents start when nothing fits. A
 * task belongs to at most one project. Deleting a project keeps its tasks; merging moves them.
 */
export class Projects {
  constructor(private readonly db: Db, private readonly userId: string) {}

  async list(): Promise<ProjectView[]> {
    const rows = await this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project')))
    if (rows.length === 0) return []
    const counts = await this.db
      .select({ projectId: edges.toId, status: commitments.status, n: sql<number>`count(*)::int` })
      .from(edges)
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(edges.userId, this.userId), eq(edges.relation, 'part_of'), inArray(edges.toId, rows.map((r) => r.id))))
      .groupBy(edges.toId, commitments.status)
    const open = new Map<string, number>(), done = new Map<string, number>()
    for (const c of counts) {
      if (c.status === 'done') done.set(c.projectId, (done.get(c.projectId) ?? 0) + c.n)
      else if (c.status !== 'dropped') open.set(c.projectId, (open.get(c.projectId) ?? 0) + c.n)
    }
    return rows
      .map((n) => toView(n, open.get(n.id) ?? 0, done.get(n.id) ?? 0))
      // Yours first, then the agents' suggestions; busiest first within each
      .sort((a, b) => (a.definedBy === b.definedBy ? b.openTasks - a.openTasks || a.name.localeCompare(b.name) : a.definedBy === 'user' ? -1 : 1))
  }

  async get(id: string): Promise<ProjectView | null> {
    return (await this.list()).find((p) => p.id === id) ?? null
  }

  private async byName(name: string, notId?: string) {
    const [hit] = await this.db.select().from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'), sql`lower(${nodes.title}) = lower(${name.trim()})`, ...(notId ? [sql`${nodes.id} <> ${notId}`] : [])))
      .limit(1)
    return hit ?? null
  }

  /** Creates one of your projects. An agent's project with the same name becomes yours, tasks and all. */
  async create(input: CreateProject): Promise<ProjectView> {
    const name = input.name.trim()
    const existing = await this.byName(name)
    const props: ProjectProps = { description: input.description?.trim() || null, color: input.color ?? null, definedBy: 'user' }
    if (existing) {
      if ((existing.props as ProjectProps).definedBy === 'user') throw new ProjectConflict(existing.title)
      await this.db.update(nodes).set({ title: name, props: { ...(existing.props as ProjectProps), ...props }, updatedAt: new Date() }).where(eq(nodes.id, existing.id))
      return (await this.get(existing.id))!
    }
    const [n] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'project', title: name, props }).returning()
    if (!n) throw new Error('insert returned no project')
    return toView(n, 0, 0)
  }

  async update(id: string, patch: UpdateProject): Promise<ProjectView | null> {
    const [n] = await this.db.select().from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))).limit(1)
    if (!n) return null
    const name = patch.name?.trim()
    if (name && (await this.byName(name, id))) throw new ProjectConflict(name)
    const props: ProjectProps = { ...(n.props as ProjectProps) }
    if (patch.description !== undefined) props.description = patch.description?.trim() || null
    if (patch.color !== undefined) props.color = patch.color
    // Editing an agent's project is adopting it
    if (patch.keep || name || patch.description !== undefined || patch.color !== undefined) props.definedBy = 'user'
    await this.db.update(nodes).set({ ...(name ? { title: name } : {}), props, updatedAt: new Date() }).where(eq(nodes.id, id))
    return this.get(id)
  }

  /** Deletes the project. Its tasks stay, without a project. */
  async remove(id: string): Promise<boolean> {
    const [n] = await this.db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))).limit(1)
    if (!n) return false
    await this.db.transaction(async (tx) => {
      await tx.delete(edges).where(and(eq(edges.userId, this.userId), or2(id)))
      await tx.delete(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId)))
    })
    return true
  }

  /** Moves every task (and meeting) of one project into another and deletes the first. */
  async merge(fromId: string, intoId: string): Promise<ProjectView | null> {
    if (fromId === intoId) return this.get(intoId)
    const both = await this.db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'project'), inArray(nodes.id, [fromId, intoId])))
    if (both.length !== 2) return null
    await this.db.transaction(async (tx) => {
      const already = new Set((await tx.select({ from: edges.fromId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.toId, intoId), eq(edges.relation, 'part_of')))).map((r) => r.from))
      const moving = await tx.select({ id: edges.id, from: edges.fromId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.toId, fromId), eq(edges.relation, 'part_of')))
      const dup = moving.filter((e) => already.has(e.from)).map((e) => e.id)
      const move = moving.filter((e) => !already.has(e.from)).map((e) => e.id)
      if (dup.length) await tx.delete(edges).where(inArray(edges.id, dup))
      if (move.length) await tx.update(edges).set({ toId: intoId }).where(inArray(edges.id, move))
      await tx.delete(edges).where(and(eq(edges.userId, this.userId), or2(fromId)))
      await tx.delete(nodes).where(and(eq(nodes.id, fromId), eq(nodes.userId, this.userId)))
    })
    return this.get(intoId)
  }

  /** Puts a task in a project (replacing any other), or takes it out with null. */
  async setTaskProject(taskId: string, projectId: string | null): Promise<boolean> {
    if (projectId) {
      const [p] = await this.db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.id, projectId), eq(nodes.userId, this.userId), eq(nodes.kind, 'project'))).limit(1)
      if (!p) return false
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, taskId), eq(edges.relation, 'part_of')))
      if (projectId) await tx.insert(edges).values({ userId: this.userId, fromId: taskId, toId: projectId, relation: 'part_of', props: { by: 'user' } })
    })
    return true
  }

  /** What the agents are told: your projects (with descriptions) first, then the ones they started. */
  async forAgents(limit = 60): Promise<KnownProject[]> {
    return (await this.list()).slice(0, limit).map((p) => ({ name: p.name, description: p.description, mine: p.definedBy === 'user' }))
  }

  /**
   * Files an agent's task under the project it named. An existing project matches by name (any case);
   * otherwise a new agent project is started, unless Settings says agents may only use existing ones.
   */
  async fileTask(taskId: string, name: string | null | undefined): Promise<string | null> {
    const n = name?.trim()
    if (!n) return null
    let id = (await this.byName(n))?.id ?? null
    if (!id) {
      const [u] = await this.db.select({ preferences: users.preferences }).from(users).where(eq(users.id, this.userId)).limit(1)
      if (!resolvePreferences(u?.preferences).agentProjects) return null
      const [created] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'project', title: n.slice(0, 80), props: { definedBy: 'agent' } satisfies ProjectProps }).returning()
      id = created?.id ?? null
    }
    if (!id) return null
    const [has] = await this.db.select({ id: edges.id }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, taskId), eq(edges.relation, 'part_of'))).limit(1)
    if (!has) await this.db.insert(edges).values({ userId: this.userId, fromId: taskId, toId: id, relation: 'part_of', props: { by: 'agent' } })
    return id
  }
}

const or2 = (id: string) => sql`(${edges.fromId} = ${id} or ${edges.toId} = ${id})`

function toView(n: typeof nodes.$inferSelect, openTasks: number, doneTasks: number): ProjectView {
  const p = (n.props ?? {}) as ProjectProps
  return { id: n.id, name: n.title, description: p.description ?? null, color: p.color ?? null, definedBy: p.definedBy === 'user' ? 'user' : 'agent', openTasks, doneTasks, updatedAt: n.updatedAt.toISOString() }
}
