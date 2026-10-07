import { z } from 'zod'
import type { Graph } from '@weftotum/graph'
import { CommitmentExtractor, PRIORITY_VALUE, type ExtractInput, type ExtractResult } from './extractor'

export * from './extractor'

/**
 * An agent is a named unit of work the worker runs inside a Temporal workflow. Agents read
 * through MCP, write to the graph, and propose actions. They never execute an outward action
 * themselves; that goes through the approval gate in the worker so tool policy is enforced once.
 */
export interface AgentContext {
  userId: string
  user: ExtractInput['user']
  graph: Graph
  extractor: Pick<CommitmentExtractor, 'extract'>
}

export interface Agent<Input, Output> {
  name: string
  input: z.ZodType<Input>
  run(ctx: AgentContext, input: Input): Promise<Output>
}

export const IngestItemInput = z.object({
  serverId: z.string().nullable(),
  source: z.string(),
  externalId: z.string(),
  externalUrl: z.string().optional(),
  observedAt: z.string(),
  /** Plain-text rendering of the upstream item (email body, Slack thread, ticket) */
  text: z.string(),
  raw: z.unknown().optional(),
  meta: z
    .object({
      threadKey: z.string(), subject: z.string().optional(), from: z.string().optional(), conversation: z.string().optional(), snippet: z.string().optional(),
      channel: z.object({ id: z.string(), name: z.string().nullable(), type: z.enum(['space', 'group', 'dm']) }).optional(),
    })
    .optional(),
})
export type IngestItemInput = z.infer<typeof IngestItemInput>

/** Below this the extractor's guess is not worth a slot in the user's proposed list. */
export const MIN_CONFIDENCE = 0.4

export type IngestOutcome =
  | { status: 'duplicate' }
  | { status: 'skipped'; reason: Exclude<ExtractResult, { ok: true }>['reason']; detail?: string | undefined }
  | { status: 'proposed'; created: string[]; belowThreshold: number }

/**
 * Ingest one upstream item: de-duplicate on provenance, extract, and write proposed commitments with
 * their counterpart people and evidence. Nothing here can act outward; it only writes `proposed` rows.
 */
export const ingestItem: Agent<IngestItemInput, IngestOutcome> = {
  name: 'ingest-item',
  input: IngestItemInput,
  async run(ctx, input) {
    if (await ctx.graph.hasIngested(input.serverId, input.externalId)) return { status: 'duplicate' }

    // Model and network errors throw out of here unmarked, so Temporal retries the item.
    // Refusals, oversize, truncated and unparseable results are final: retrying will not change them.
    const knownProjects = await ctx.graph.projectNames()
    const result = await ctx.extractor.extract({ user: ctx.user, source: input.source, observedAt: input.observedAt, text: input.text, knownProjects })
    if (!result.ok) {
      await ctx.graph.markIngested(input.serverId, input.externalId, result.reason, 0)
      return { status: 'skipped', reason: result.reason, detail: result.detail }
    }

    // Every successfully read item is kept as a message, commitments or not, so the source column
    // shows the whole inbox the agents looked at, not just the parts that produced tasks.
    const messageId = await ctx.graph.upsertMessage({
      serverId: input.serverId,
      source: input.source,
      threadKey: input.meta?.threadKey ?? input.externalId,
      externalId: input.externalId,
      observedAt: input.observedAt,
      url: input.externalUrl,
      subject: input.meta?.subject,
      from: input.meta?.from,
      conversation: input.meta?.conversation,
      snippet: input.meta?.snippet ?? input.text.slice(0, 280),
      channel: input.meta?.channel,
    })

    const keep = result.commitments.filter((c) => c.confidence >= MIN_CONFIDENCE)
    const created: string[] = []
    for (const [i, c] of keep.entries()) {
      const commitment = await ctx.graph.createCommitment(
        { title: c.title, priority: PRIORITY_VALUE[c.priority], ...(c.summary ? { summary: c.summary } : {}), ...(c.due_at ? { dueAt: c.due_at } : {}) },
        {
          by: 'agent',
          serverId: input.serverId,
          // One upstream item can yield several commitments; each gets its own provenance key
          externalId: keep.length === 1 ? input.externalId : `${input.externalId}#${i}`,
          ...(input.externalUrl ? { externalUrl: input.externalUrl } : {}),
          raw: input.raw,
          props: { direction: c.direction, confidence: c.confidence, evidence: c.evidence, extractedBy: 'ingest-item' },
        },
      )
      created.push(commitment.id)
      await ctx.graph.link(commitment.id, messageId, 'mentioned_in')
      if (c.project) await ctx.graph.link(commitment.id, await ctx.graph.findOrCreateProject(c.project), 'part_of')
      if (c.counterpart_name || c.counterpart_email) {
        const person = await ctx.graph.findOrCreatePerson({ name: c.counterpart_name, email: c.counterpart_email })
        await ctx.graph.link(commitment.id, person, c.direction === 'i_owe' ? 'owed_to' : 'assigned_to')
      }
    }
    await ctx.graph.markIngested(input.serverId, input.externalId, 'proposed', created.length)
    return { status: 'proposed', created, belowThreshold: result.commitments.length - keep.length }
  },
}
export * from './sync'
export * from './drafter'
export * from './meeting-prep'
export * from './followups'
