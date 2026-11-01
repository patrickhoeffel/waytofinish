import type { Context } from 'hono'
import { AiBudgetExceeded, AiUnavailable } from '@weftotum/agents'

/**
 * The answer when a model call is refused: 429 when a daily allowance (the app's, or the cap on the
 * user's own key) is used up, with when it resets; 503 when there is no AI key to call with. Both
 * carry a plain message the web app shows as is, and a machine code.
 */
export function aiLimitResponse(c: Context, err: unknown): Response | null {
  if (err instanceof AiUnavailable) return c.json({ error: err.message, code: 'ai_unavailable' as const }, 503)
  if (!(err instanceof AiBudgetExceeded)) return null
  c.header('Retry-After', String(Math.max(60, Math.round((Date.parse(err.resetsAt) - Date.now()) / 1000))))
  return c.json({ error: err.message, code: 'ai_limit' as const, resetsAt: err.resetsAt }, 429)
}
