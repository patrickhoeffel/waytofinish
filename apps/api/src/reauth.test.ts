import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault, saveGoogleTokens } from '@weftotum/mcp'
import { mcpServers } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

/**
 * A stored Google sign-in that Google refuses to refresh (revoked, expired, or issued to another
 * OAuth client): the conversation shows the saved copy instead of a server error, and the
 * connection is marked as needing to sign in again.
 */
describe('a Google sign-in Google no longer accepts', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const vault = new MemoryVault()
  const call = (path: string) => app.fetch(new Request(`http://test${path}`))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault, verifier: new LocalVerifier(), google: { clientId: 'new-client', clientSecret: 's' } })
  })
  afterEach(() => vi.unstubAllGlobals())
  afterAll(() => close())

  it('shows the saved preview with a reconnect note, and marks the connection', async () => {
    process.env.GOOGLE_CLIENT_ID = 'new-client'; process.env.GOOGLE_CLIENT_SECRET = 's'
    const me = (await (await call('/api/me')).json()) as { id: string }
    const [srv] = await db.insert(mcpServers).values({ userId: me.id, label: 'pat@example.com', catalogSlug: 'gmail', transport: 'streamable_http', endpoint: 'https://gmailmcp.googleapis.com/mcp/v1', status: 'connected' }).returning()
    await saveGoogleTokens(vault, me.id, srv!.id, { access_token: 'old', refresh_token: 'r', expires_at: Date.now() - 1000, scope: '', email: 'pat@example.com' } as never)
    const graph = new Graph(db, me.id)
    const msgId = await graph.upsertMessage({ serverId: srv!.id, source: 'gmail', threadKey: 't1', externalId: 't1:m1', observedAt: '2026-10-12T15:00:00Z', subject: 'Board pack', from: 'Cyndy <cyndy@example.com>', snippet: 'Reports attached for Thursday' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'unauthorized_client', error_description: 'Unauthorized' }), { status: 401 })))

    const r = await call(`/api/workspace/messages/${msgId}/conversation`)
    expect(r.status).toBe(200)
    const view = (await r.json()) as { title: string; warning: string; replyTo: string | null; entries: { body: string; from: string }[] }
    expect(view.title).toBe('Board pack')
    expect(view.entries[0]).toMatchObject({ body: 'Reports attached for Thursday', from: 'Cyndy <cyndy@example.com>' })
    expect(view.warning).toContain('needs to sign in again')
    expect(view.replyTo).toBeNull()
    const [after] = await db.select().from(mcpServers).where(eq(mcpServers.id, srv!.id))
    expect(after!.status).toBe('error')
    expect(after!.lastError).toContain('Sign in again')
  })
})
