import { z } from 'zod'
import type { Graph } from '@weftotum/graph'

/**
 * An agent is a named unit of work the worker runs inside a Temporal workflow. Agents read
 * through MCP, write to the graph, and propose actions. They never execute an outward action
 * themselves; that goes through the approval gate in the worker so tool policy is enforced once.
 */
export interface AgentContext {
  userId: string
  graph: Graph
  model: string
}

export interface Agent<Input, Output> {
  name: string
  input: z.ZodType<Input>
  run(ctx: AgentContext, input: Input): Promise<Output>
}

/** What an extractor returns for one upstream item. */
export const ExtractedCommitment = z.object({
  title: z.string(),
  summary: z.string().optional(),
  dueAt: z.iso.datetime().optional(),
  priority: z.number().int().min(-2).max(2).default(0),
  confidence: z.number().min(0).max(1),
})
export type ExtractedCommitment = z.infer<typeof ExtractedCommitment>

export const IngestItemInput = z.object({
  serverId: z.string().nullable(),
  externalId: z.string(),
  externalUrl: z.string().optional(),
  /** Plain-text rendering of the upstream item (email body, Slack thread, ticket) */
  text: z.string(),
  raw: z.unknown().optional(),
})
export type IngestItemInput = z.infer<typeof IngestItemInput>

/**
 * Placeholder extractor. The real one calls the model with a structured-output schema.
 * It is wired so the ingestion workflow, de-duplication and the proposed-commitment UI can be
 * built and tested before model calls are added.
 */
export const ingestItem: Agent<IngestItemInput, ExtractedCommitment[]> = {
  name: 'ingest-item',
  input: IngestItemInput,
  async run(ctx, input) {
    const already = await ctx.graph.findNodeBySource(input.serverId, input.externalId)
    if (already) return []
    const firstLine = input.text.split('\n').find((l) => l.trim().length > 0)?.trim()
    if (!firstLine) return []
    return [{ title: firstLine.slice(0, 200), priority: 0, confidence: 0.2 }]
  },
}

export const DEFAULT_MODEL = process.env.WEFTOTUM_DEFAULT_MODEL ?? 'claude-sonnet-5'
