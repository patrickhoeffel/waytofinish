import { condition, defineSignal, proxyActivities, setHandler } from '@temporalio/workflow'
import type * as activities from '../activities'

const { fetchNewItems, extractAndPropose, decidePolicy, executeAction } = proxyActivities<typeof activities>({
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 3 },
})

/**
 * Ingestion: runs on a Temporal Schedule per connected server at the catalog's cadence.
 * Fetch, then extract each item. Idempotent because the extractor de-duplicates on provenance.
 */
export async function pollConnector(input: { userId: string; serverId: string; source: string }) {
  const items = await fetchNewItems({ userId: input.userId, serverId: input.serverId })
  let proposed = 0
  for (const item of items) {
    proposed += await extractAndPropose({ userId: input.userId, serverId: input.serverId, source: input.source, item })
  }
  return { fetched: items.length, proposed }
}

export const approvalSignal = defineSignal<[{ approved: boolean }]>('approval')

/**
 * Outward action with the trust gate. `autonomous` executes at once, `ask` parks the workflow
 * until the user decides (signal from the API), `disabled` never runs. The workflow waits up to
 * 7 days for a decision; after that the action lapses.
 */
export async function performAction(input: { actionId: string; serverId: string; toolName: string }) {
  const policy = await decidePolicy({ serverId: input.serverId, toolName: input.toolName })
  if (policy === 'disabled') return { outcome: 'blocked' as const }

  if (policy === 'ask') {
    let decision: boolean | undefined
    setHandler(approvalSignal, ({ approved }) => { decision = approved })
    const decided = await condition(() => decision !== undefined, '7 days')
    if (!decided) return { outcome: 'lapsed' as const }
    if (!decision) return { outcome: 'rejected' as const }
  }

  await executeAction({ actionId: input.actionId })
  return { outcome: 'executed' as const }
}
