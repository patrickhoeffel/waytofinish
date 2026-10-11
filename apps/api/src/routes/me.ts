import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { ownContact } from '@weftotum/graph'
import { auditEvents, resolvePreferences, UpdateMe, UpdatePreferences, users, type MeUsage, type MeView } from '@weftotum/schema'
import type { Deps } from '../deps'
import { microsToUsd, nextUtcMidnight, userAllowance } from '@weftotum/agents'
import type { AppEnv } from '../auth/middleware'

/** Your own account: who you are, your name and time zone, your preferences, and deleting it all. */
export function meRoutes(deps: Deps) {
  return new Hono<AppEnv>()
    .get('/', async (c) => {
      const user = c.get('user')
      const [row] = await deps.db.select().from(users).where(eq(users.id, user.id)).limit(1)
      if (!row) return c.json({ error: 'not found' }, 404)
      const contact = await ownContact(deps.db, user.id, deps.accounts.contactKey)
      const view: MeView = {
        id: row.id,
        kind: contact?.kind ?? (row.identifierKind as MeView['kind']) ?? null,
        contact: contact?.value ?? null,
        displayName: row.displayName,
        role: row.role,
        mode: deps.accounts.mode,
        provider: user.provider,
        timezone: row.timezone,
      }
      return c.json(view)
    })
    // Your time zone (the web app sends it; extraction resolves relative dates against it) and name
    .patch('/', async (c) => {
      const parsed = UpdateMe.safeParse(await c.req.json().catch(() => ({})))
      if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? 'invalid' }, 400)
      const { timezone, displayName } = parsed.data
      if (timezone !== undefined) {
        try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }) } catch { return c.json({ error: 'unknown time zone' }, 400) }
      }
      await deps.db.update(users).set({
        ...(timezone !== undefined ? { timezone } : {}),
        ...(displayName !== undefined ? { displayName } : {}),
        updatedAt: new Date(),
      }).where(eq(users.id, c.get('user').id))
      return c.json({ ok: true as const })
    })
    /**
     * Deletes the account and everything in it: tasks, the graph, copies of mail and chat, connections
     * and their credentials, preferences, and your audit trail. Every table cascades from users; the
     * audit trail (which would otherwise keep a row with no owner) is removed first. The web app then
     * deletes the sign-in account itself. Not available in local mode.
     */
    .delete('/', async (c) => {
      if (deps.accounts.mode === 'local') return c.json({ error: 'local_mode', message: 'The local account cannot be deleted.' }, 409)
      const id = c.get('user').id
      await deps.db.transaction(async (tx) => {
        await tx.delete(auditEvents).where(eq(auditEvents.userId, id))
        await tx.delete(users).where(eq(users.id, id))
      })
      // Nothing about who it was: no id, no identifier
      await deps.audit(null, 'user', 'account.deleted')
      return c.json({ ok: true as const })
    })
    /** Your AI spend today (UTC) against your daily allowance */
    .get('/usage', async (c) => {
      const a = await userAllowance(deps.db, c.get('user').id)
      const view: MeUsage = { todayUsd: microsToUsd(a.spentMicros), limitUsd: a.limitMicros === null ? null : microsToUsd(a.limitMicros), resetsAt: nextUtcMidnight().toISOString() }
      return c.json(view)
    })
    // Personal settings (Settings › Preferences). Only changed keys are stored; defaults fill the rest.
    .get('/preferences', async (c) => {
      const [row] = await deps.db.select({ preferences: users.preferences }).from(users).where(eq(users.id, c.get('user').id)).limit(1)
      return c.json(resolvePreferences(row?.preferences))
    })
    .patch('/preferences', async (c) => {
      const parsed = UpdatePreferences.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: 'invalid preferences' }, 400)
      const user = c.get('user')
      const [row] = await deps.db.select({ preferences: users.preferences }).from(users).where(eq(users.id, user.id)).limit(1)
      const stored = { ...((row?.preferences as Record<string, unknown> | undefined) ?? {}), ...parsed.data }
      await deps.db.update(users).set({ preferences: stored, updatedAt: new Date() }).where(eq(users.id, user.id))
      await deps.audit(user.id, 'user', 'preferences.updated', undefined, parsed.data)
      return c.json(resolvePreferences(stored))
    })
}
