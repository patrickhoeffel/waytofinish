import { condition, defineSignal, proxyActivities, setHandler } from '@temporalio/workflow'
import type * as activities from '../activities'

const { syncOne, decidePolicy, executeAction } = proxyActivities<typeof activities>({
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 3 },
})

/**
 * Ingestion: runs on a Temporal Schedule per connected server at the catalog's cadence.
 * Idempotent: items already extracted are skipped by the ingested_items ledger, and the cursor only
 * advances when a pass completes, so a retry resumes where the failed pass started.
 */
export async function pollConnector(input: { userId: string; serverId: string }) {
  return syncOne(input)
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
