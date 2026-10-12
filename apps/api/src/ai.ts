import type { Context } from 'hono'
import { AiBudgetExceeded } from '@weftotum/agents'

/**
 * The answer when a model call is refused because the daily AI allowance is used up: 429 with a
 * plain message the web app shows as is, a machine code, and when it resets.
 */
export function aiLimitResponse(c: Context, err: unknown): Response | null {
  if (!(err instanceof AiBudgetExceeded)) return null
  c.header('Retry-After', String(Math.max(60, Math.round((Date.parse(err.resetsAt) - Date.now()) / 1000))))
  return c.json({ error: err.message, code: 'ai_limit' as const, resetsAt: err.resetsAt }, 429)
}
