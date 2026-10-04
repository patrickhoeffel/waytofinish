import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import {
  commitments,
  edges,
  nodes,
  sources,
  type CommitmentStatus,
  type CommitmentView,
  type CreateCommitment,
  type UpdateCommitment,
} from '@weftotum/schema'

/**
 * The commitments graph. Every query is scoped to one user because one person is one tenant.
 * Agents and the API both go through here; nothing else touches the graph tables directly.
 */
export class Graph {
  constructor(private readonly db: Db, private readonly userId: string) {}

  // ---- commitments (the task list) ----

  async listCommitments(opts: { status?: CommitmentStatus[]; limit?: number } = {}): Promise<CommitmentView[]> {
    const statuses = opts.status ?? ['proposed', 'open', 'in_progress', 'waiting']
    const rows = await this.db
      .select({ node: nodes, c: commitments })
      .from(commitments)
      .innerJoin(nodes, eq(nodes.id, commitments.nodeId))
      .where(and(eq(commitments.userId, this.userId), inArray(commitments.status, statuses)))
      .orderBy(
        sql`${commitments.dueAt} asc nulls last`,
        desc(commitments.priority),
        desc(nodes.updatedAt),
      )
      .limit(opts.limit ?? 200)
    return rows.map(toCommitmentView)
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
    origin: { by: 'user' } | { by: 'agent'; serverId: string | null; externalId: string; externalUrl?: string; raw?: unknown },
  ): Promise<CommitmentView> {
    return this.db.transaction(async (tx) => {
      const [node] = await tx
        .insert(nodes)
        .values({ userId: this.userId, kind: 'commitment', title: input.title, summary: input.summary ?? null })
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

  // ---- generic graph ----

  async link(fromId: string, toId: string, relation: string, props: Record<string, unknown> = {}) {
    await this.db
      .insert(edges)
      .values({ userId: this.userId, fromId, toId, relation, props })
      .onConflictDoNothing()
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
  }
}
