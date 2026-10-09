import { randomBytes } from 'node:crypto'
import { and, eq, gt, isNull, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { mcpServers, oauthFlows, users } from '@weftotum/schema'
import {
  GOOGLE_MCP_ENDPOINT, GOOGLE_SCOPES, catalogEntry, exchangeGoogleCode, googleAuthUrl, loadGoogleTokens, pkcePair, saveGoogleTokens,
} from '@weftotum/mcp'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'
import { refreshStatus } from './setup'

const FLOW_TTL_MS = 10 * 60 * 1000

/**
 * Google sign-in for Google connectors (Gmail, Google Chat). Each signed-in Google account becomes its
 * own connection, labelled with the account's email, so several Gmail accounts sit side by side.
 * Signing in again with an account that is already connected refreshes that connection instead of
 * creating a duplicate.
 */
export function googleRoutes(deps: Deps) {
  const redirectUri = `${deps.apiPublicUrl}/api/setup/google/callback`
  return new Hono<AppEnv>().post(
    '/start',
    zValidator('json', z.object({ catalogSlug: z.string().optional(), serverId: z.uuid().optional(), returnTo: z.url().optional() })),
    async (c) => {
      if (!deps.google) return c.json({ error: 'Google sign-in is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.' }, 503)
      const user = c.get('user')
      const body = c.req.valid('json')
      if (body.returnTo && !deps.allowedReturnOrigins.includes(new URL(body.returnTo).origin)) return c.json({ error: 'returnTo origin not allowed' }, 400)

      // Re-sign-in for an existing connection, or a new one for a catalog entry
      let server: typeof mcpServers.$inferSelect | undefined
      let loginHint: string | undefined
      if (body.serverId) {
        ;[server] = await deps.db.select().from(mcpServers).where(and(eq(mcpServers.id, body.serverId), eq(mcpServers.userId, user.id))).limit(1)
        if (!server) return c.json({ error: 'not found' }, 404)
        loginHint = (await loadGoogleTokens(deps.vault, user.id, server.id))?.email
      } else {
        const slug = body.catalogSlug ?? ''
        const entry = catalogEntry(slug)
        const endpoint = GOOGLE_MCP_ENDPOINT[slug]
        if (!entry || entry.auth !== 'google' || !endpoint || !entry.available || !GOOGLE_SCOPES[slug]) return c.json({ error: `${slug} is not a Google connector` }, 400)
        // Clear out connections from earlier sign-ins that were abandoned before Google redirected back
        await deps.db
          .delete(mcpServers)
          .where(and(eq(mcpServers.userId, user.id), eq(mcpServers.catalogSlug, slug), eq(mcpServers.status, 'pending_auth')))
        ;[server] = await deps.db
          .insert(mcpServers)
          .values({ userId: user.id, label: `${entry.name} (signing in…)`, catalogSlug: slug, transport: 'streamable_http', endpoint })
          .returning()
        if (!server) return c.json({ error: 'insert failed' }, 500)
      }
      if (!server.catalogSlug || !GOOGLE_SCOPES[server.catalogSlug]) return c.json({ error: 'not a Google connection' }, 400)

      const { verifier, challenge } = pkcePair()
      const state = randomBytes(24).toString('base64url')
      await deps.db.insert(oauthFlows).values({
        userId: user.id, serverId: server.id, state, codeVerifier: verifier, returnTo: body.returnTo ?? null, expiresAt: new Date(Date.now() + FLOW_TTL_MS),
      })
      const authorizationUrl = googleAuthUrl(deps.google, {
        slug: server.catalogSlug, redirectUri, state, codeChallenge: challenge, ...(loginHint ? { loginHint } : {}),
      })
      return c.json({ authorizationUrl })
    },
  )
}

/** Google redirects the browser here. Outside the auth gate; `state` ties it back to the flow. */
export function googleCallbackRoutes(deps: Deps) {
  const redirectUri = `${deps.apiPublicUrl}/api/setup/google/callback`
  const fallback = `${deps.webUrl}/settings#setup`
  const back = (base: string, params: Record<string, string>) => {
    const u = new URL(base)
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
    return u.toString()
  }

  return new Hono().get('/callback', async (c) => {
    const { code, state, error } = c.req.query()
    if (!state) return c.text('missing state', 400)
    const [flow] = await deps.db.select().from(oauthFlows).where(and(eq(oauthFlows.state, state), gt(oauthFlows.expiresAt, new Date()))).limit(1)
    if (!flow) return c.redirect(back(fallback, { oauth_error: 'That sign-in link expired. Try again.' }))
    await deps.db.delete(oauthFlows).where(eq(oauthFlows.id, flow.id))
    const dest = flow.returnTo && deps.allowedReturnOrigins.includes(new URL(flow.returnTo).origin) ? flow.returnTo : fallback

    const [server] = await deps.db.select().from(mcpServers).where(eq(mcpServers.id, flow.serverId)).limit(1)
    const abandon = async (message: string) => {
      // A brand-new connection that never signed in is removed rather than left half-made
      if (server && server.status === 'pending_auth') await deps.db.delete(mcpServers).where(eq(mcpServers.id, server.id))
      return c.redirect(back(dest, { oauth_error: message }))
    }
    if (!server) return c.redirect(back(dest, { oauth_error: 'connection was removed' }))
    if (error) return abandon(error === 'access_denied' ? 'Google sign-in was cancelled.' : error)
    if (!code || !flow.codeVerifier || !deps.google) return abandon('Google sign-in did not complete.')

    try {
      const tokens = await exchangeGoogleCode(deps.google, { code, codeVerifier: flow.codeVerifier, redirectUri })

      // Same account already connected for this product? Refresh that one, drop this one.
      const [existing] = await deps.db
        .select()
        .from(mcpServers)
        .where(and(eq(mcpServers.userId, flow.userId), eq(mcpServers.catalogSlug, server.catalogSlug ?? ''), eq(mcpServers.label, tokens.email), ne(mcpServers.id, server.id)))
        .limit(1)
      const target = existing ?? server
      if (existing) await deps.db.delete(mcpServers).where(eq(mcpServers.id, server.id))

      await saveGoogleTokens(deps.vault, flow.userId, target.id, tokens)
      if (tokens.name) await deps.db.update(users).set({ displayName: tokens.name }).where(and(eq(users.id, flow.userId), isNull(users.displayName)))
      const [labelled] = await deps.db.update(mcpServers).set({ label: tokens.email, updatedAt: new Date() }).where(eq(mcpServers.id, target.id)).returning()
      const checked = await refreshStatus(deps, labelled ?? target, redirectUri)
      await deps.audit(flow.userId, 'user', 'mcp.server.authorized', target.id, { provider: 'google', catalogSlug: target.catalogSlug, account: tokens.email })
      return c.redirect(back(dest, checked.status === 'connected' ? { connected: target.id } : { oauth_error: `Signed in, but the connection test failed: ${checked.lastError ?? 'unknown error'}` }))
    } catch (err) {
      return abandon(err instanceof Error ? err.message : String(err))
    }
  })
}
