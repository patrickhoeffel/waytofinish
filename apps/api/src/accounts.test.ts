import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault } from '@weftotum/mcp'
import { auditEvents, commitments, invites, nodes, users } from '@weftotum/schema'
import { createApp } from './app'
import { identifierHash, maskIdentifier, normalizeIdentifier, userIdFor } from './auth/identity'
import { identityFromClaims, LocalVerifier, type Identity, type TokenVerifier } from './auth/verifier'
import { isLoopback, planStartup } from './startup'

const pepper = randomBytes(32)
const contactKey = randomBytes(32)

describe('identifiers', () => {
  it('normalises emails and E.164 numbers, and rejects the rest', () => {
    expect(normalizeIdentifier('email', '  Pat@Example.COM ')).toBe('pat@example.com')
    expect(normalizeIdentifier('email', 'not an email')).toBeNull()
    expect(normalizeIdentifier('phone', '+1 (555) 123-4567')).toBe('+15551234567')
    expect(normalizeIdentifier('phone', '555 123 4567')).toBeNull()
    expect(normalizeIdentifier('phone', '+0123456789')).toBeNull()
  })

  it('derives a stable UUIDv8 user id from a keyed hash', () => {
    const a = userIdFor(pepper, 'email', 'pat@example.com')
    expect(a).toBe(userIdFor(pepper, 'email', 'pat@example.com'))
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    // Another key, or the same text as another kind, is another id
    expect(userIdFor(randomBytes(32), 'email', 'pat@example.com')).not.toBe(a)
    expect(identifierHash(pepper, 'email', '+15551234567')).not.toBe(identifierHash(pepper, 'phone', '+15551234567'))
    // The id is the leading bytes of the hash (with the version and variant bits set)
    expect(identifierHash(pepper, 'email', 'pat@example.com').slice(0, 8)).toBe(a.slice(0, 8))
  })

  it('masks for display', () => {
    expect(maskIdentifier('email', 'patrick@delectableai.com')).toBe('p•••@delectableai.com')
    expect(maskIdentifier('phone', '+15551234567')).toBe('+1•••••4567')
  })

  it('reads Firebase claims for email, phone and Google sign-ins', () => {
    expect(identityFromClaims({ uid: 'a', email: 'Pat@X.com', email_verified: false, firebase: { sign_in_provider: 'password' } })).toMatchObject({ kind: 'email', identifier: 'pat@x.com', verified: false, provider: 'password' })
    expect(identityFromClaims({ uid: 'b', phone_number: '+15551234567', firebase: { sign_in_provider: 'phone' } })).toMatchObject({ kind: 'phone', identifier: '+15551234567', verified: true })
    expect(identityFromClaims({ uid: 'c', email: 'p@gmail.com', email_verified: true, name: 'Pat', firebase: { sign_in_provider: 'google.com' } })).toMatchObject({ kind: 'email', verified: true, displayName: 'Pat' })
    expect(identityFromClaims({ uid: 'd', firebase: { sign_in_provider: 'anonymous' } })).toBeNull()
  })
})

describe('startup', () => {
  const key = randomBytes(32).toString('base64')
  it('only listens beyond this computer with real sign-in', () => {
    expect(isLoopback('127.0.0.1') && isLoopback('::1') && isLoopback('localhost') && !isLoopback('0.0.0.0')).toBe(true)
    expect(planStartup({}, 'pglite')).toMatchObject({ ok: true, host: '127.0.0.1', identity: 'local' })
    expect(planStartup({ API_HOST: '0.0.0.0' }, 'pglite')).toMatchObject({ ok: false })
    // Cloud database but no Firebase: no silent local identity on a network address
    expect(planStartup({ API_HOST: '0.0.0.0' }, 'postgres')).toMatchObject({ ok: false })
    expect(planStartup({}, 'postgres')).toMatchObject({ ok: true, identity: 'local' })
    // Firebase needs the pepper and the master key
    expect(planStartup({ API_HOST: '0.0.0.0', FIREBASE_PROJECT_ID: 'p' }, 'postgres')).toMatchObject({ ok: false })
    expect(planStartup({ API_HOST: '0.0.0.0', FIREBASE_PROJECT_ID: 'p', USER_ID_PEPPER: key }, 'postgres')).toMatchObject({ ok: false })
    expect(planStartup({ API_HOST: '0.0.0.0', FIREBASE_PROJECT_ID: 'p', USER_ID_PEPPER: 'c2hvcnQ=', CREDENTIAL_MASTER_KEY: key }, 'postgres')).toMatchObject({ ok: false })
    const ok = planStartup({ API_HOST: '0.0.0.0', FIREBASE_PROJECT_ID: 'p', USER_ID_PEPPER: key, CREDENTIAL_MASTER_KEY: key, SUPERUSER_IDENTIFIER: 'boss@x.com' }, 'postgres')
    expect(ok).toMatchObject({ ok: true, identity: 'firebase', accounts: { mode: 'cloud', registration: 'invite', superuserIdentifier: 'boss@x.com' } })
    expect(planStartup({ FIREBASE_PROJECT_ID: 'p', USER_ID_PEPPER: key, CREDENTIAL_MASTER_KEY: key, REGISTRATION: 'sometimes' }, 'postgres')).toMatchObject({ ok: false })
  })
})

/** Tokens are just names here: "Bearer sam" signs in as whatever identity "sam" maps to */
class FakeVerifier implements TokenVerifier {
  constructor(private readonly ids: Record<string, Identity>) {}
  async verify(token: string | undefined) { return token ? this.ids[token] ?? null : null }
}

describe('accounts in cloud mode', () => {
  let db: Db
  let close: () => Promise<void>
  const ids: Record<string, Identity> = {
    boss: { uid: 'fb-boss', kind: 'email', identifier: 'boss@example.com', verified: true, provider: 'google.com', displayName: 'The Boss' },
    sam: { uid: 'fb-sam', kind: 'phone', identifier: '+15551234567', verified: true, provider: 'phone' },
    samAgain: { uid: 'fb-sam-2', kind: 'phone', identifier: '+15551234567', verified: true, provider: 'phone' },
    stranger: { uid: 'fb-x', kind: 'email', identifier: 'who@example.com', verified: true, provider: 'password' },
    unverified: { uid: 'fb-u', kind: 'email', identifier: 'new@example.com', verified: false, provider: 'password' },
  }
  let registration: 'invite' | 'open' | 'closed' = 'invite'
  const app = () => createApp({
    db, vault: new MemoryVault(), verifier: new FakeVerifier(ids),
    accounts: { mode: 'cloud', pepper, contactKey, registration, superuserIdentifier: 'BOSS@example.com' },
  })
  const call = (who: string | null, method: string, path: string, body?: unknown) =>
    app().fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))

  beforeAll(async () => { ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' })) })
  afterAll(() => close())

  it('refuses no token, unverified email, and people who are not invited', async () => {
    expect((await call(null, 'GET', '/api/me')).status).toBe(401)
    const u = await call('unverified', 'GET', '/api/me')
    expect(u.status).toBe(403)
    expect(await u.json()).toMatchObject({ error: 'verify_email' })
    const s = await call('stranger', 'GET', '/api/me')
    expect(s.status).toBe(403)
    expect(await s.json()).toMatchObject({ error: 'not_invited' })
    expect(await db.select().from(users)).toHaveLength(0)
  })

  it('lets the configured superuser in, with a hashed id and no plain identifier stored', async () => {
    const r = await call('boss', 'GET', '/api/me')
    expect(r.status).toBe(200)
    const me = await r.json() as { id: string; role: string; contact: string; kind: string; mode: string; displayName: string }
    expect(me).toMatchObject({ id: userIdFor(pepper, 'email', 'boss@example.com'), role: 'superuser', contact: 'boss@example.com', kind: 'email', mode: 'cloud', displayName: 'The Boss' })
    const [row] = await db.select().from(users).where(eq(users.id, me.id))
    expect(row!.email).toBeNull()
    expect(row!.identifierHash).toBe(identifierHash(pepper, 'email', 'boss@example.com'))
    expect(JSON.stringify(row)).not.toContain('boss@example.com')
  })

  it('invites a tester by mobile number, lists only the label, and lets them register once', async () => {
    expect((await call('boss', 'POST', '/api/admin/invites', { identifier: '555 123', label: 'Sam' })).status).toBe(400)
    const inv = await call('boss', 'POST', '/api/admin/invites', { identifier: '+1 555-123-4567', label: 'Sam' })
    expect(inv.status).toBe(201)
    const list = await (await call('boss', 'GET', '/api/admin/invites')).json() as { label: string; kind: string; usedAt: string | null }[]
    expect(list).toEqual([expect.objectContaining({ label: 'Sam', kind: 'phone', usedAt: null })])
    expect(JSON.stringify(await db.select().from(invites))).not.toContain('5551234567')

    const me = await (await call('sam', 'GET', '/api/me')).json() as { id: string; role: string; contact: string }
    expect(me).toMatchObject({ id: userIdFor(pepper, 'phone', '+15551234567'), role: 'user', contact: '+15551234567' })
    expect((await (await call('boss', 'GET', '/api/admin/invites')).json() as { usedAt: string | null }[])[0]!.usedAt).not.toBeNull()
    // Not a superuser
    expect((await call('sam', 'GET', '/api/admin/users')).status).toBe(403)
    // The superuser sees who is who, masked
    const people = await (await call('boss', 'GET', '/api/admin/users')).json() as { contactMasked: string; kind: string }[]
    expect(people.map((p) => p.contactMasked).sort()).toEqual(['+1•••••4567', 'b•••@example.com'])
  })

  it('keeps the same account when the same verified number signs in through a new provider account', async () => {
    const me = await (await call('samAgain', 'GET', '/api/me')).json() as { id: string }
    expect(me.id).toBe(userIdFor(pepper, 'phone', '+15551234567'))
    expect(await db.select().from(users)).toHaveLength(2)
  })

  it('honours closed registration and disabled accounts', async () => {
    registration = 'closed'
    const s = await call('stranger', 'GET', '/api/me')
    expect(await s.json()).toMatchObject({ error: 'registration_closed' })
    registration = 'open'
    expect((await call('stranger', 'GET', '/api/me')).status).toBe(200)
    registration = 'invite'
    const sam = userIdFor(pepper, 'phone', '+15551234567')
    expect((await call('boss', 'PATCH', `/api/admin/users/${sam}`, { disabled: true })).status).toBe(200)
    expect(await (await call('sam', 'GET', '/api/me')).json()).toMatchObject({ error: 'account_disabled' })
    await call('boss', 'PATCH', `/api/admin/users/${sam}`, { disabled: false })
  })

  it('updates your name, and deletes your account with everything in it', async () => {
    expect((await call('sam', 'PATCH', '/api/me', { displayName: 'Sam R' })).status).toBe(200)
    expect(await (await call('sam', 'GET', '/api/me')).json()).toMatchObject({ displayName: 'Sam R' })
    const id = userIdFor(pepper, 'phone', '+15551234567')
    const graph = new Graph(db, id)
    await graph.createCommitment({ title: 'Call the plumber', priority: 0 }, { by: 'user' })
    await call('sam', 'PATCH', '/api/me/preferences', { confirmDelete: false })
    expect((await db.select().from(nodes).where(eq(nodes.userId, id))).length).toBeGreaterThan(0)

    expect((await call('sam', 'DELETE', '/api/me')).status).toBe(200)
    expect(await db.select().from(users).where(eq(users.id, id))).toHaveLength(0)
    expect(await db.select().from(nodes).where(eq(nodes.userId, id))).toHaveLength(0)
    expect(await db.select().from(commitments).where(eq(commitments.userId, id))).toHaveLength(0)
    expect(await db.select().from(auditEvents).where(eq(auditEvents.userId, id))).toHaveLength(0)
    const trail = await db.select().from(auditEvents).where(eq(auditEvents.event, 'account.deleted'))
    expect(trail).toHaveLength(1)
    expect(trail[0]!.target).toBeNull()
  })
})

describe('accounts in local mode', () => {
  it('has one built-in superuser account that cannot be deleted', async () => {
    const { db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' })
    const app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier(), superuserEmail: 'local@weftotum.local' })
    const call = (method: string, path: string) => app.fetch(new Request(`http://test${path}`, { method }))
    expect(await (await call('GET', '/api/me')).json()).toMatchObject({ role: 'superuser', mode: 'local', provider: 'local', contact: null })
    expect((await call('DELETE', '/api/me')).status).toBe(409)
    await close()
  })
})
