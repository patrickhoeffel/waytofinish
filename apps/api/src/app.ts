import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { UpdatePreferences, resolvePreferences, users } from '@weftotum/schema'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { secureHeaders } from 'hono/secure-headers'
import { requireUser, type AppEnv } from './auth/middleware'
import { adminRoutes } from './routes/admin'
import { commitmentRoutes } from './routes/commitments'
import { oauthCallbackRoutes, setupRoutes } from './routes/setup'
import { googleCallbackRoutes, googleRoutes } from './routes/google'
import { workspaceRoutes } from './routes/workspace'
import { calendarRoutes } from './routes/calendar'
import { triageRoutes } from './routes/triage'
import { projectRoutes } from './routes/projects'
import { makeDeps, type BaseDeps } from './deps'

/**
 * The API as a library. `server.ts` mounts it on a port for cloud mode; the desktop shell imports
 * it and serves it in-process for local mode. Nothing in here knows which.
 */
export function createApp(base: BaseDeps, opts: { corsOrigins?: string[] } = {}) {
  const deps = makeDeps(base)
  const app = new Hono<AppEnv>()
  app.use(logger())
  // Firebase and Google sign-in popups must be able to report back to the page that opened them
  app.use(secureHeaders({ crossOriginOpenerPolicy: 'same-origin-allow-popups' }))
  if (opts.corsOrigins) app.use(cors({ origin: opts.corsOrigins, allowHeaders: ['Authorization', 'Content-Type'] }))

  app.get('/health', (c) => c.json({ ok: true, service: 'weftotum-api' }))
  // Browser redirect target for MCP OAuth; carries no bearer token, so it sits outside the auth gate
  app.route('/api/setup/oauth', oauthCallbackRoutes(deps))
  app.route('/api/setup/google', googleCallbackRoutes(deps))

  const authed = new Hono<AppEnv>()
  authed.use(requireUser(deps.db, deps.verifier, deps.superuserEmail))
  authed.get('/me', (c) => c.json(c.get('user')))
  // The zone the user is in, from the web app; extraction resolves relative dates against it
  authed.patch('/me', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { timezone?: unknown }
    const tz = typeof body.timezone === 'string' ? body.timezone : ''
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }) } catch { return c.json({ error: 'unknown time zone' }, 400) }
    if (!tz) return c.json({ error: 'timezone required' }, 400)
    await deps.db.update(users).set({ timezone: tz, updatedAt: new Date() }).where(eq(users.id, c.get('user').id))
    return c.json({ ok: true as const })
  })
  // Personal settings (Settings page). Only changed keys are stored; defaults fill the rest.
  authed.get('/me/preferences', async (c) => {
    const [row] = await deps.db.select({ preferences: users.preferences }).from(users).where(eq(users.id, c.get('user').id)).limit(1)
    return c.json(resolvePreferences(row?.preferences))
  })
  authed.patch('/me/preferences', async (c) => {
    const parsed = UpdatePreferences.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid preferences' }, 400)
    const user = c.get('user')
    const [row] = await deps.db.select({ preferences: users.preferences }).from(users).where(eq(users.id, user.id)).limit(1)
    const stored = { ...((row?.preferences as Record<string, unknown> | undefined) ?? {}), ...parsed.data }
    await deps.db.update(users).set({ preferences: stored, updatedAt: new Date() }).where(eq(users.id, user.id))
    await deps.audit(user.id, 'user', 'preferences.updated', undefined, parsed.data)
    return c.json(resolvePreferences(stored))
  })
  authed.get('/setup/capabilities', (c) => c.json({ google: deps.google !== null }))
  authed.route('/commitments', commitmentRoutes(deps))
  authed.route('/setup/google', googleRoutes(deps))
  authed.route('/setup', setupRoutes(deps))
  authed.route('/workspace', workspaceRoutes(deps))
  authed.route('/calendar', calendarRoutes(deps))
  authed.route('/triage', triageRoutes(deps))
  authed.route('/projects', projectRoutes(deps))
  authed.route('/admin', adminRoutes(deps))
  app.route('/api', authed)
  return app
}

export type App = ReturnType<typeof createApp>
