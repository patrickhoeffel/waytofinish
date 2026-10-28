import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { mcpServers, type CalendarWindow } from '@weftotum/schema'
import { calendarEvents, dedupeEvents, googleAccessToken, isReauthError, loadGoogleTokens, markNeedsSignIn, type CalEvent } from '@weftotum/mcp'
import { MeetingPrepAgent, syncCalendar } from '@weftotum/agents'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** Events across every connected Google Calendar account, for one window of time (max 31 days). */
export function calendarRoutes(deps: Deps) {
  return new Hono<AppEnv>()
  /**
   * Turns calendar events into meeting tasks for every connected Calendar account, then lets the
   * meeting-prep agent propose prep for upcoming meetings it has not checked yet.
   */
  .post('/sync', async (c) => {
    const user = c.get('user')
    const conns = await deps.db.select().from(mcpServers).where(and(eq(mcpServers.userId, user.id), eq(mcpServers.catalogSlug, 'google-calendar')))
    // The prep agent needs Anthropic credentials; without them meetings still sync, just without prep
    let prepAgent = deps.prepAgent
    if (!prepAgent) {
      try { prepAgent = new MeetingPrepAgent() } catch { prepAgent = undefined }
    }
    const out = await Promise.all(conns.map(async (s) => {
      try { return { account: s.label, ...(await syncCalendar({ db: deps.db, vault: deps.vault, userId: user.id, server: s, prepAgent })) } }
      catch (err) { return { account: s.label, error: err instanceof Error ? err.message : String(err) } }
    }))
    return c.json({ accounts: out })
  })
  .get(
    '/events',
    zValidator('query', z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).refine((q) => {
      const span = Date.parse(q.to) - Date.parse(q.from)
      return span > 0 && span <= 31 * 86_400_000
    }, 'from must be before to, and the window at most 31 days')),
    async (c) => {
      const user = c.get('user')
      const { from, to } = c.req.valid('query')
      const conns = await deps.db.select().from(mcpServers).where(and(eq(mcpServers.userId, user.id), eq(mcpServers.catalogSlug, 'google-calendar')))

      // Inside the synced range (yesterday through two weeks out) the stored events are current to
      // the last sync, which runs every ten minutes; serve those instead of waiting on Google.
      const syncedFrom = new Date(); syncedFrom.setHours(0, 0, 0, 0); syncedFrom.setDate(syncedFrom.getDate() - 1)
      const syncedTo = new Date(syncedFrom.getTime() + 15 * 86_400_000)
      const fresh = conns.length > 0 && conns.every((s) => s.lastSyncedAt && Date.now() - s.lastSyncedAt.getTime() < 30 * 60_000)
      if (fresh && new Date(from) >= syncedFrom && new Date(to) <= syncedTo) {
        const events = await deps.graphFor(user.id).eventsBetween(new Date(from), new Date(to))
        const view: CalendarWindow = { events, errors: [], connected: conns.length }
        return c.json(view)
      }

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
            if (isReauthError(err)) {
              // Revoked, expired, or issued to another OAuth client: say how to fix it, not Google's code
              await markNeedsSignIn(deps.db, s.id)
              errors.push({ account: s.label, error: 'needs to sign in again (Settings › Setup)' })
            } else {
              errors.push({ account: s.label, error: err instanceof Error ? err.message : String(err) })
            }
          }
        }),
      )
      // A calendar that can't be read live still shows what was saved at its last sync
      if (errors.length) {
        const events = await deps.graphFor(user.id).eventsBetween(new Date(from), new Date(to))
        const view: CalendarWindow = { events, errors, connected: conns.length }
        return c.json(view)
      }
      const deduped = dedupeEvents(all)
      // Same key as calendar sync, so a live event finds the meeting task sync made for it
      const keyOf = (e: CalEvent) => `${e.iCalUID ?? e.id}|${e.start}`
      const tasks = await deps.graphFor(user.id).meetingTasksForKeys([...new Set(deduped.map(keyOf))])
      const view: CalendarWindow = {
        events: deduped.map((e) => {
          const { iCalUID: _u, description: _d, attendeeEmails: _a, organizer: _o, recurring: _r, ...rest } = e
          return { ...rest, taskId: tasks.get(keyOf(e)) ?? null }
        }),
        errors,
        connected: conns.length,
      }
      return c.json(view)
    },
  )
}
