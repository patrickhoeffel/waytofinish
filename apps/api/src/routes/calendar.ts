import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { mcpServers, type CalendarWindow } from '@weftotum/schema'
import { calendarEvents, dedupeEvents, googleAccessToken, loadGoogleTokens, type CalEvent } from '@weftotum/mcp'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** Events across every connected Google Calendar account, for one window of time (max 31 days). */
export function calendarRoutes(deps: Deps) {
  return new Hono<AppEnv>().get(
    '/events',
    zValidator('query', z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).refine((q) => {
      const span = Date.parse(q.to) - Date.parse(q.from)
      return span > 0 && span <= 31 * 86_400_000
    }, 'from must be before to, and the window at most 31 days')),
    async (c) => {
      const user = c.get('user')
      const { from, to } = c.req.valid('query')
      const conns = await deps.db.select().from(mcpServers).where(and(eq(mcpServers.userId, user.id), eq(mcpServers.catalogSlug, 'google-calendar')))
      const all: CalEvent[] = []
      const errors: CalendarWindow['errors'] = []
      await Promise.all(
        conns.map(async (s) => {
          try {
            const token = await googleAccessToken(deps.vault, user.id, s.id)
            const account = (await loadGoogleTokens(deps.vault, user.id, s.id))?.email ?? s.label
            if (!token) throw new Error('needs to sign in again')
            all.push(...(await calendarEvents({ token, account, from: new Date(from), to: new Date(to) })))
          } catch (err) {
            errors.push({ account: s.label, error: err instanceof Error ? err.message : String(err) })
          }
        }),
      )
      const view: CalendarWindow = {
        events: dedupeEvents(all).map(({ iCalUID: _, ...e }) => e),
        errors,
        connected: conns.length,
      }
      return c.json(view)
    },
  )
}
