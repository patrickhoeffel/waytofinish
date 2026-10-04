import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { AddMcpServer, SetToolPolicy, mcpServers, type McpServerView } from '@weftotum/schema'
import { CATALOG, probe, setPolicy } from '@weftotum/mcp'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/**
 * The setup page's API: catalog, the user's connected servers, OAuth handoff, test, tool policy.
 * The OAuth 2.1 dance itself (MCP authorization spec) is the next piece to build on top of
 * /servers/:id/authorize; it is stubbed so the UI can be wired end to end.
 */
export function setupRoutes(deps: Deps) {
  const own = (userId: string, id: string) => and(eq(mcpServers.userId, userId), eq(mcpServers.id, id))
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
    .post('/servers/:id/test', async (c) => {
      const user = c.get('user')
      const [row] = await deps.db.select().from(mcpServers).where(own(user.id, c.req.param('id'))).limit(1)
      if (!row) return c.json({ error: 'not found' }, 404)
      try {
        const tools = await probe({ id: row.id, userId: user.id, transport: row.transport, endpoint: row.endpoint }, deps.vault)
        const [updated] = await deps.db
          .update(mcpServers)
          .set({ status: 'connected', lastError: null, advertisedTools: tools, updatedAt: new Date() })
          .where(eq(mcpServers.id, row.id))
          .returning()
        return c.json(toView(updated ?? row))
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        const [updated] = await deps.db
          .update(mcpServers)
          .set({ status: 'error', lastError: message, updatedAt: new Date() })
          .where(eq(mcpServers.id, row.id))
          .returning()
        return c.json(toView(updated ?? row), 502)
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

function toView(row: typeof mcpServers.$inferSelect): McpServerView {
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
