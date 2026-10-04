import { count, desc, eq, max, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { auditEvents, mcpServers, users, type AdminUserView, type AuditEventView, type ConnectorHealth } from '@weftotum/schema'
import type { Deps } from '../deps'
import { requireSuperuser, type AppEnv } from '../auth/middleware'

/**
 * Admin console API. Superuser only. Deliberately small: accounts, activity, connector fleet health.
 * Test and deployment status come from CI and the hosting platform; the console links out to those
 * rather than re-implementing them.
 */
export function adminRoutes(deps: Deps) {
  return new Hono<AppEnv>()
    .use(requireSuperuser)
    .get('/users', async (c) => {
      const rows = await deps.db
        .select({
          u: users,
          connectedServers: sql<number>`(select count(*) from ${mcpServers} where ${mcpServers.userId} = ${users.id} and ${mcpServers.status} = 'connected')`,
        })
        .from(users)
        .orderBy(desc(users.createdAt))
      const view: AdminUserView[] = rows.map(({ u, connectedServers }) => ({
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        disabledAt: u.disabledAt?.toISOString() ?? null,
        createdAt: u.createdAt.toISOString(),
        connectedServers: Number(connectedServers),
      }))
      return c.json(view)
    })
    .patch('/users/:id', zValidator('json', z.object({ role: z.enum(['user', 'superuser']).optional(), disabled: z.boolean().optional() })), async (c) => {
      const body = c.req.valid('json')
      const [row] = await deps.db
        .update(users)
        .set({
          ...(body.role ? { role: body.role } : {}),
          ...(body.disabled !== undefined ? { disabledAt: body.disabled ? new Date() : null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, c.req.param('id')))
        .returning()
      if (!row) return c.json({ error: 'not found' }, 404)
      await deps.audit(row.id, `admin:${c.get('user').email}`, 'admin.user.updated', row.id, { ...body })
      return c.json({ ok: true })
    })
    .get('/activity', async (c) => {
      const rows = await deps.db.select().from(auditEvents).orderBy(desc(auditEvents.at)).limit(200)
      const view: AuditEventView[] = rows.map((r) => ({ ...r, at: r.at.toISOString() }))
      return c.json(view)
    })
    .get('/connectors', async (c) => {
      const rows = await deps.db
        .select({
          catalogSlug: sql<string>`coalesce(${mcpServers.catalogSlug}, 'custom')`,
          total: count(),
          connected: sql<number>`count(*) filter (where ${mcpServers.status} = 'connected')`,
          errored: sql<number>`count(*) filter (where ${mcpServers.status} = 'error')`,
          lastSyncedAt: max(mcpServers.lastSyncedAt),
        })
        .from(mcpServers)
        .groupBy(sql`coalesce(${mcpServers.catalogSlug}, 'custom')`)
      const view: ConnectorHealth[] = rows.map((r) => ({
        catalogSlug: r.catalogSlug,
        total: Number(r.total),
        connected: Number(r.connected),
        errored: Number(r.errored),
        lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
      }))
      return c.json(view)
    })
}
