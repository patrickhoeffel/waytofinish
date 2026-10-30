import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { MemoryVault, saveGoogleTokens } from '@weftotum/mcp'
import { syncEveryone } from '@weftotum/agents'
import { mcpServers } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

/** The Sync button (every source at once) and the "Sync in the background" preference */
describe('sync', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const vault = new MemoryVault()
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault, verifier: new LocalVerifier(), google: { clientId: 'c', clientSecret: 's' } })
    process.env.GOOGLE_CLIENT_ID = 'c'; process.env.GOOGLE_CLIENT_SECRET = 's'
  })
  afterEach(() => vi.unstubAllGlobals())
  afterAll(() => close())

  it('reports nothing connected, then names an account Google refuses', async () => {
    expect(await (await call('GET', '/api/sync')).json()).toEqual({ lastSyncedAt: null, connections: 0, needsSignIn: [] })

    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    const [srv] = await db.insert(mcpServers).values({ userId: me.id, label: 'pat@example.com', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'https://calendarmcp.googleapis.com/mcp/v1', status: 'connected' }).returning()
    await saveGoogleTokens(vault, me.id, srv!.id, { access_token: 'old', refresh_token: 'r', expires_at: Date.now() - 1000, scope: '', email: 'pat@example.com' } as never)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })))

    const r = await call('POST', '/api/sync')
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ connections: 1, failed: 1, needsSignIn: ['pat@example.com'], errors: [] })
    // Marked: the next status names it, and the next sync reports it without trying again
    expect(await (await call('GET', '/api/sync')).json()).toEqual({ lastSyncedAt: null, connections: 0, needsSignIn: ['pat@example.com'] })
    expect(await (await call('POST', '/api/sync')).json()).toMatchObject({ connections: 0, needsSignIn: ['pat@example.com'] })
  })

  it('the timed sync skips accounts that turned it off', async () => {
    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    await db.insert(mcpServers).values({ userId: me.id, label: 'work@example.com', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'https://calendarmcp.googleapis.com/mcp/v1', status: 'connected' })
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))
    vi.stubGlobal('fetch', fetchSpy)

    expect((await call('PATCH', '/api/me/preferences', { autoSync: false })).status).toBe(200)
    expect(await syncEveryone({ db, vault })).toMatchObject({ connections: 0, skippedUsers: 1 })
    expect(fetchSpy).not.toHaveBeenCalled()

    await call('PATCH', '/api/me/preferences', { autoSync: true })
    expect(await syncEveryone({ db, vault })).toMatchObject({ connections: 1, skippedUsers: 0 })
  })
})

describe('the deployment default for background sync', () => {
  it('AUTO_SYNC_DEFAULT=off turns it off for anyone who has not chosen, and a choice still wins', async () => {
    const { preferenceDefaultsFromEnv, resolvePreferences, setPreferenceDefaults } = await import('@weftotum/schema')
    expect(preferenceDefaultsFromEnv({})).toEqual({})
    expect(preferenceDefaultsFromEnv({ AUTO_SYNC_DEFAULT: 'off' })).toEqual({ autoSync: false })
    try {
      setPreferenceDefaults(preferenceDefaultsFromEnv({ AUTO_SYNC_DEFAULT: 'off' }))
      expect(resolvePreferences(null).autoSync).toBe(false)
      expect(resolvePreferences({ autoSync: true }).autoSync).toBe(true)
      expect(resolvePreferences(null).confirmDelete).toBe(true)
    } finally {
      setPreferenceDefaults({})
    }
    expect(resolvePreferences(null).autoSync).toBe(true)
  })
})
