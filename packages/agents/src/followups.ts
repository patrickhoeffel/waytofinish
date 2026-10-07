import type { Graph } from '@weftotum/graph'
import type { CommitmentView } from '@weftotum/schema'
import type { CommitmentExtractor } from './extractor'
import { MIN_CONFIDENCE } from './index'

/**
 * The meeting follow-up agent: given a transcript, notes, or the user's own instructions for a meeting,
 * propose follow-up tasks linked to it. Uses the commitment extractor, so the same rules apply: no
 * tools, schema-constrained output, the text treated as data. Results arrive as proposals.
 */
export async function proposeFollowups(o: {
  graph: Graph
  extractor: Pick<CommitmentExtractor, 'extract'>
  user: { name: string | null; email: string; timezone: string }
  taskId: string
  notes: string
}): Promise<{ ok: true; created: CommitmentView[] } | { ok: false; reason: 'not_a_meeting' | 'refused' | 'unparseable' | 'too_long' | 'truncated'; detail?: string | undefined }> {
  const ctx = await o.graph.taskContext(o.taskId)
  const meeting = ctx?.meeting
  if (!meeting) return { ok: false, reason: 'not_a_meeting' }

  const knownProjects = await o.graph.projectNames()
  const text = `Meeting: ${meeting.title}\nWhen: ${meeting.start} to ${meeting.end}\n\n${o.notes}`
  const result = await o.extractor.extract({ user: o.user, source: 'meeting notes', observedAt: meeting.end, text, knownProjects })
  if (!result.ok) return { ok: false, reason: result.reason, detail: result.detail }

  const created: CommitmentView[] = []
  for (const c of result.commitments.filter((x) => x.confidence >= MIN_CONFIDENCE)) {
    const t = await o.graph.addLinkedTask(o.taskId, 'followup', c.title, {
      proposed: true,
      summary: c.summary,
      dueAt: c.due_at,
      props: { direction: c.direction, confidence: c.confidence, evidence: c.evidence, extractedBy: 'meeting-followup' },
    })
    if (!t) continue
    created.push(t)
    if (c.counterpart_name || c.counterpart_email) {
      const person = await o.graph.findOrCreatePerson({ name: c.counterpart_name, email: c.counterpart_email })
      await o.graph.link(t.id, person, c.direction === 'i_owe' ? 'owed_to' : 'assigned_to')
    }
    if (c.project) await o.graph.link(t.id, await o.graph.findOrCreateProject(c.project), 'part_of')
  }
  return { ok: true, created }
}
