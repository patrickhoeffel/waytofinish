import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { AddMcpServer, SetCredential, SetToolPolicy, mcpServers, type AuthorizeResult, type McpServerView, type SyncResult } from '@weftotum/schema'
import { CATALOG, beginAuthorization, completeAuthorization, googleAccessToken, probe, setPolicy } from '@weftotum/mcp'
import { CommitmentExtractor, syncConnection } from '@weftotum/agents'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/**
 * The setup page's API: catalog, the user's connected servers, credentials, OAuth, test, tool policy.
 */
export function setupRoutes(deps: Deps) {
  const own = (userId: string, id: string) => and(eq(mcpServers.userId, userId), eq(mcpServers.id, id))
  const redirectUrl = `${deps.apiPublicUrl}/api/setup/oauth/callback`

  return new Hono<AppEnv>()
    .get('/catalog', (c) => c.json(CATALOG))
    .get('/servers', async (c) => {
      const rows = await deps.db.select().from(mcpServers).where(eq(mcpServers.userId, c.get('user').id))
      return c.json(rows.map(toView))
    })
    .post('/servers', zValidator('json', AddMcpServer), async (c) => {
      const body = c.req.valid('json')
      const [row] = await deps.db
        .insert(mcpServers)
        .values({ userId: c.get('user').id, label: body.label, catalogSlug: body.catalogSlug ?? null, transport: body.transport, endpoint: body.endpoint })
        .returning()
      if (!row) return c.json({ error: 'insert failed' }, 500)
      await deps.audit(c.get('user').id, 'user', 'mcp.server.added', row.id, { catalogSlug: row.catalogSlug })
      return c.json(toView(row), 201)
    })
    /** Paste-an-API-key connectors. The value goes straight to the vault; the row never sees it. */
    .put('/servers/:id/credential', zValidator('json', SetCredential), async (c) => {
      const user = c.get('user')
      const [row] = await deps.db.select({ id: mcpServers.id }).from(mcpServers).where(own(user.id, c.req.param('id'))).limit(1)
      if (!row) return c.json({ error: 'not found' }, 404)
      const body = c.req.valid('json')
      await deps.vault.put(user.id, row.id, { kind: body.kind, value: body.value })
      await deps.audit(user.id, 'user', 'mcp.credential.set', row.id, { kind: body.kind })
      return c.json({ ok: true })
    })
    /** Start OAuth 2.1. Returns where to send the browser, or `authorized` if tokens already exist. */
    .post('/servers/:id/authorize', zValidator('json', z.object({ returnTo: z.url().optional() })), async (c) => {
      const user = c.get('user')
      const [row] = await deps.db.select().from(mcpServers).where(own(user.id, c.req.param('id'))).limit(1)
      if (!row) return c.json({ error: 'not found' }, 404)
      const returnTo = c.req.valid('json').returnTo
      if (returnTo && !deps.allowedReturnOrigins.includes(new URL(returnTo).origin)) return c.json({ error: 'returnTo origin not allowed' }, 400)
      try {
        const result = await beginAuthorization(
          { db: deps.db, vault: deps.vault, redirectUrl },
          { userId: user.id, serverId: row.id, serverUrl: row.endpoint, ...(returnTo ? { returnTo } : {}) },
        )
        if ('authorized' in result) await refreshStatus(deps, row, redirectUrl)
        const view: AuthorizeResult = result
        return c.json(view)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await deps.db.update(mcpServers).set({ status: 'error', lastError: message, updatedAt: new Date() }).where(eq(mcpServers.id, row.id))
        return c.json({ error: message }, 502)
      }
    })
    .post('/servers/:id/test', async (c) => {
      const user = c.get('user')
      const [row] = await deps.db.select().from(mcpServers).where(own(user.id, c.req.param('id'))).limit(1)
      if (!row) return c.json({ error: 'not found' }, 404)
      const updated = await refreshStatus(deps, row, redirectUrl)
      return c.json(toView(updated), updated.status === 'connected' ? 200 : 502)
    })
    /**
     * Pull what is new right now and extract commitments, without waiting for the Temporal schedule.
     * Needs Anthropic credentials (ANTHROPIC_API_KEY) for the extractor.
     */
    .post('/servers/:id/sync', async (c) => {
      const user = c.get('user')
      let extractor: Pick<CommitmentExtractor, 'extract'>
      try {
        extractor = deps.extractor ?? new CommitmentExtractor(process.env.WEFTOTUM_EXTRACTION_MODEL ? { model: process.env.WEFTOTUM_EXTRACTION_MODEL } : {})
      } catch (err) {
        return c.json({ error: `The extractor needs Anthropic credentials: ${err instanceof Error ? err.message : String(err)}` }, 503)
      }
      try {
        const result: SyncResult = await syncConnection({ db: deps.db, vault: deps.vault, extractor, userId: user.id, serverId: c.req.param('id') })
        await deps.audit(user.id, 'user', 'mcp.server.synced', c.req.param('id'), { ...result, errors: result.errors.length })
        return c.json(result)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
    .put('/servers/:id/policies', zValidator('json', SetToolPolicy), async (c) => {
      const [row] = await deps.db.select({ id: mcpServers.id }).from(mcpServers).where(own(c.get('user').id, c.req.param('id'))).limit(1)
      if (!row) return c.json({ error: 'not found' }, 404)
      const body = c.req.valid('json')
      await setPolicy(deps.db, row.id, body.toolName, body.policy)
      await deps.audit(c.get('user').id, 'user', 'mcp.policy.set', row.id, { ...body })
      return c.json({ ok: true })
    })
    .delete('/servers/:id', async (c) => {
      const res = await deps.db.delete(mcpServers).where(own(c.get('user').id, c.req.param('id'))).returning()
      if (res.length === 0) return c.json({ error: 'not found' }, 404)
      await deps.audit(c.get('user').id, 'user', 'mcp.server.removed', c.req.param('id'))
      return new Response(null, { status: 204 })
    })
}

/**
 * The authorization server sends the browser here. No bearer token arrives with a redirect, so this
 * is mounted outside the auth gate; the `state` parameter is what ties it back to a user and server.
 */
export function oauthCallbackRoutes(deps: Deps) {
  const redirectUrl = `${deps.apiPublicUrl}/api/setup/oauth/callback`
  const fallback = `${deps.webUrl}/settings#setup`
  const back = (base: string, params: Record<string, string>) => {
    const u = new URL(base)
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
    return u.toString()
  }
  return new Hono().get('/callback', async (c) => {
    const { code, state, error, error_description } = c.req.query()
    if (error) return c.redirect(back(fallback, { oauth_error: error_description ?? error }))
    if (!code || !state) return c.text('missing code or state', 400)
    try {
      const { userId, serverId, returnTo } = await completeAuthorization({ db: deps.db, vault: deps.vault, redirectUrl }, { state, code })
      const [row] = await deps.db.select().from(mcpServers).where(eq(mcpServers.id, serverId)).limit(1)
      if (row) await refreshStatus(deps, row, redirectUrl)
      await deps.audit(userId, 'user', 'mcp.server.authorized', serverId)
      const dest = returnTo && deps.allowedReturnOrigins.includes(new URL(returnTo).origin) ? returnTo : fallback
      return c.redirect(back(dest, { connected: serverId }))
    } catch (err) {
      return c.redirect(back(fallback, { oauth_error: err instanceof Error ? err.message : String(err) }))
    }
  })
}

/** Handshake with the server and record the outcome plus its tool list on the row. */
export async function refreshStatus(deps: Deps, row: typeof mcpServers.$inferSelect, redirectUrl: string) {
  try {
    // Calendar is read through its REST API (the Calendar MCP server is preview-gated), so the
    // connection check reads the calendar list instead of asking the MCP server for tools.
    const tools = row.catalogSlug === 'google-calendar'
      ? await checkCalendar(deps, row)
      : await probe({ id: row.id, userId: row.userId, transport: row.transport, endpoint: row.endpoint }, deps.vault, { redirectUrl })
    const [updated] = await deps.db
      .update(mcpServers)
      .set({ status: 'connected', lastError: null, advertisedTools: tools, updatedAt: new Date() })
      .where(eq(mcpServers.id, row.id))
      .returning()
    return updated ?? row
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const [updated] = await deps.db
      .update(mcpServers)
      .set({ status: 'error', lastError: message, updatedAt: new Date() })
      .where(eq(mcpServers.id, row.id))
      .returning()
    return updated ?? row
  }
}

async function checkCalendar(deps: Deps, row: typeof mcpServers.$inferSelect) {
  const token = await googleAccessToken(deps.vault, row.userId, row.id)
  if (!token) throw new Error('needs to sign in again')
  const res = await fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1', { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) {
    let msg = `${res.status}`
    try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? msg } catch { /* not json */ }
    throw new Error(`Calendar API ${res.status}: ${msg}`)
  }
  return []
}

export function toView(row: typeof mcpServers.$inferSelect): McpServerView {
  return {
    id: row.id,
    label: row.label,
    catalogSlug: row.catalogSlug,
    transport: row.transport,
    endpoint: row.endpoint,
    status: row.status,
    lastError: row.lastError,
    advertisedTools: row.advertisedTools,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  }
}
