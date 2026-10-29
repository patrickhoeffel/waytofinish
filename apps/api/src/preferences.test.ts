import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@weftotum/db'
import { MemoryVault } from '@weftotum/mcp'
import { users } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/me/preferences', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier() })
  })
  afterAll(() => close())

  it('starts with defaults, saves changes, and keeps only what changed', async () => {
    expect(await (await call('GET', '/api/me/preferences')).json()).toEqual({ confirmDelete: true, agentProjects: true, chatMemory: true, colorStrength: 'subtle', autoSync: true })
    const r = await call('PATCH', '/api/me/preferences', { confirmDelete: false })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ confirmDelete: false, agentProjects: true, chatMemory: true, colorStrength: 'subtle', autoSync: true })
    expect(await (await call('GET', '/api/me/preferences')).json()).toEqual({ confirmDelete: false, agentProjects: true, chatMemory: true, colorStrength: 'subtle', autoSync: true })
    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    const [row] = await db.select({ p: users.preferences }).from(users).where(eq(users.id, me.id))
    expect(row?.p).toEqual({ confirmDelete: false })
  })

  it('turns chat memory off and back on', async () => {
    expect(await (await call('PATCH', '/api/me/preferences', { chatMemory: false })).json()).toMatchObject({ chatMemory: false })
    expect(await (await call('GET', '/api/me/preferences')).json()).toMatchObject({ chatMemory: false })
    expect((await call('PATCH', '/api/me/preferences', { chatMemory: 'off' })).status).toBe(400)
    expect(await (await call('PATCH', '/api/me/preferences', { chatMemory: true })).json()).toMatchObject({ chatMemory: true })
  })

  it('saves colour strength and rejects values it does not know', async () => {
    const r = await call('PATCH', '/api/me/preferences', { colorStrength: 'vivid' })
    expect(r.status).toBe(200)
    expect(((await r.json()) as { colorStrength: string }).colorStrength).toBe('vivid')
    expect(((await (await call('GET', '/api/me/preferences')).json()) as { colorStrength: string }).colorStrength).toBe('vivid')
    expect((await call('PATCH', '/api/me/preferences', { colorStrength: 'neon' })).status).toBe(400)
    expect((await call('PATCH', '/api/me/preferences', { colorStrength: 'subtle' })).status).toBe(200)
  })

  it('rejects unknown keys and wrong types', async () => {
    expect((await call('PATCH', '/api/me/preferences', { confirmDelete: 'no' })).status).toBe(400)
    expect((await call('PATCH', '/api/me/preferences', { isAdmin: true })).status).toBe(400)
    expect((await call('PATCH', '/api/me/preferences', null)).status).toBe(400)
  })

  it('falls back to the default for a stored value that no longer validates', async () => {
    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    await db.update(users).set({ preferences: { confirmDelete: 'yes', retired: 1 } }).where(eq(users.id, me.id))
    expect(await (await call('GET', '/api/me/preferences')).json()).toEqual({ confirmDelete: true, agentProjects: true, chatMemory: true, colorStrength: 'subtle', autoSync: true })
  })
})
