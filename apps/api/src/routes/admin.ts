import { count, desc, eq, max, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { openString } from '@weftotum/mcp'
import { LOCAL_EMAIL } from '@weftotum/graph'
import { CreateInvite, auditEvents, invites, mcpServers, users, type AdminUserView, type AuditEventView, type ConnectorHealth, type InviteView } from '@weftotum/schema'
import type { Deps } from '../deps'
import { requireSuperuser, type AppEnv } from '../auth/middleware'
import { detectKind, identifierHash, maskIdentifier, normalizeIdentifier } from '../auth/identity'
import { usdToMicros } from '@weftotum/agents'
import { usageReport } from '../usage'

/**
 * Admin console API. Superuser only. Deliberately small: accounts, activity, connector fleet health.
 * Test and deployment status come from CI and the hosting platform; the console links out to those
 * rather than re-implementing them.
 */
export function adminRoutes(deps: Deps) {
  /** Who an account is, masked: the superuser sees p•••@example.com, never the full identifier */
  const masked = (u: typeof users.$inferSelect): Pick<AdminUserView, 'kind' | 'contactMasked'> => {
    const kind = (u.identifierKind as 'email' | 'phone' | null) ?? (u.email ? 'email' : null)
    const plain = u.contactEnc && deps.accounts.contactKey ? openString(deps.accounts.contactKey, u.contactEnc) : u.email && u.email !== LOCAL_EMAIL ? u.email : null
    return { kind, contactMasked: plain && kind ? maskIdentifier(kind, plain) : u.email === LOCAL_EMAIL ? 'local user' : null }
  }
  return new Hono<AppEnv>()
    .use(requireSuperuser)
    /**
     * Testers. Invite by email or mobile number with a label you will recognise; only the keyed hash
     * of the identifier is stored, so the list shows labels, not addresses.
     */
    .get('/invites', async (c) => {
      const rows = await deps.db.select().from(invites).orderBy(desc(invites.createdAt))
      const view: InviteView[] = rows.map((r) => ({ id: r.identifierHash.slice(0, 16), kind: r.kind, label: r.label, createdAt: r.createdAt.toISOString(), usedAt: r.usedAt?.toISOString() ?? null }))
      return c.json(view)
    })
    .post('/invites', zValidator('json', CreateInvite), async (c) => {
      if (!deps.accounts.pepper) return c.json({ error: 'Invites need USER_ID_PEPPER (cloud mode).' }, 409)
      const { identifier, label } = c.req.valid('json')
      const kind = detectKind(identifier)
      const normal = normalizeIdentifier(kind, identifier)
      if (!normal) return c.json({ error: kind === 'email' ? 'That is not an email address.' : 'Mobile numbers need the country code, e.g. +1 555 123 4567.' }, 400)
      const hash = identifierHash(deps.accounts.pepper, kind, normal)
      const [row] = await deps.db.insert(invites).values({ identifierHash: hash, kind, label, invitedBy: c.get('user').id })
        .onConflictDoUpdate({ target: invites.identifierHash, set: { label } }).returning()
      await deps.audit(c.get('user').id, 'user', 'admin.invite.created', hash.slice(0, 16), { kind, label })
      const view: InviteView = { id: hash.slice(0, 16), kind, label: row!.label, createdAt: row!.createdAt.toISOString(), usedAt: row!.usedAt?.toISOString() ?? null }
      return c.json(view, 201)
    })
    .delete('/invites/:id', async (c) => {
      const id = c.req.param('id')
      if (!/^[0-9a-f]{16}$/.test(id)) return c.json({ error: 'not found' }, 404)
      const gone = await deps.db.delete(invites).where(sql`left(${invites.identifierHash}, 16) = ${id}`).returning()
      if (gone.length === 0) return c.json({ error: 'not found' }, 404)
      await deps.audit(c.get('user').id, 'user', 'admin.invite.revoked', id)
      return c.json({ ok: true as const })
    })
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
        ...masked(u),
        displayName: u.displayName,
        role: u.role,
        disabledAt: u.disabledAt?.toISOString() ?? null,
        createdAt: u.createdAt.toISOString(),
        connectedServers: Number(connectedServers),
      }))
      return c.json(view)
    })
    /** The cost meter: AI spend per day, per user, per agent and model. ?days=1..90 (default 30) */
    .get('/usage', async (c) => {
      const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 30) || 30))
      const label = (u: typeof users.$inferSelect) => masked(u).contactMasked ?? u.displayName ?? `user ${u.id.slice(0, 8)}`
      return c.json(await usageReport(deps.db, { days, label }))
    })
    .patch('/users/:id', zValidator('json', z.object({
      role: z.enum(['user', 'superuser']).optional(),
      disabled: z.boolean().optional(),
      /** Daily AI allowance in USD for this user; null = the role default, 0 = AI off */
      aiDailyLimitUsd: z.number().min(0).max(1000).nullable().optional(),
    })), async (c) => {
      const body = c.req.valid('json')
      const [row] = await deps.db
        .update(users)
        .set({
          ...(body.role ? { role: body.role } : {}),
          ...(body.disabled !== undefined ? { disabledAt: body.disabled ? new Date() : null } : {}),
          ...(body.aiDailyLimitUsd !== undefined ? { aiDailyLimitMicros: body.aiDailyLimitUsd === null ? null : usdToMicros(body.aiDailyLimitUsd) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, c.req.param('id')))
        .returning()
      if (!row) return c.json({ error: 'not found' }, 404)
      await deps.audit(row.id, `admin:${c.get('user').id}`, 'admin.user.updated', row.id, { ...body })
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
