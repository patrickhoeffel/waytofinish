import { and, eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { toolPolicies, type ToolPolicy } from '@weftotum/schema'

/**
 * Decides whether an agent may call a tool right now. Default is `ask`: an unknown tool
 * never runs without the user seeing it first. Making a tool `autonomous` is an explicit act
 * on the setup page.
 */
export async function policyFor(db: Db, serverId: string, toolName: string): Promise<ToolPolicy> {
  const [row] = await db
    .select({ policy: toolPolicies.policy })
    .from(toolPolicies)
    .where(and(eq(toolPolicies.serverId, serverId), eq(toolPolicies.toolName, toolName)))
    .limit(1)
  return row?.policy ?? 'ask'
}

export async function setPolicy(db: Db, serverId: string, toolName: string, policy: ToolPolicy) {
  await db
    .insert(toolPolicies)
    .values({ serverId, toolName, policy })
    .onConflictDoUpdate({ target: [toolPolicies.serverId, toolPolicies.toolName], set: { policy, updatedAt: new Date() } })
}
