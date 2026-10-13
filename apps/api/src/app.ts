import { Hono } from 'hono'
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
import { taskboardRoutes } from './routes/taskboards'
import { meRoutes } from './routes/me'
import { chatRoutes } from './routes/chat'
import { makeDeps, type BaseDeps } from './deps'
import { runWithAi } from '@weftotum/agents'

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
  authed.use(requireUser(deps))
  // Any Claude call made while handling this request is metered and limited as this user's
  authed.use((c, next) => runWithAi({ db: deps.db, userId: c.get('user').id }, () => next()))
  authed.route('/me', meRoutes(deps))
  authed.get('/setup/capabilities', (c) => c.json({ google: deps.google !== null }))
  authed.route('/commitments', commitmentRoutes(deps))
  authed.route('/setup/google', googleRoutes(deps))
  authed.route('/setup', setupRoutes(deps))
  authed.route('/workspace', workspaceRoutes(deps))
  authed.route('/calendar', calendarRoutes(deps))
  authed.route('/triage', triageRoutes(deps))
  authed.route('/projects', projectRoutes(deps))
  // Filter and Focus (prototype): the source rings and every item scored into action lanes
  // ?board=all (default) | unsorted | <taskboard id>: the lens over the graph
  authed.get('/focus', async (c) => {
    const graph = deps.graphFor(c.get('user').id)
    const board = c.req.query('board') ?? 'all'
    if (board !== 'all' && board !== 'unsorted' && !(await graph.taskboards.get(board).catch(() => null))) return c.json({ error: 'not found' }, 404)
    return c.json(await graph.focusView(undefined, { board }))
  })
  authed.route('/taskboards', taskboardRoutes(deps))
  authed.route('/chat', chatRoutes(deps))
  authed.route('/admin', adminRoutes(deps))
  app.route('/api', authed)
  return app
}

export type App = ReturnType<typeof createApp>
