import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault } from '@weftotum/mcp'
import { FocusView, nodes, users } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/focus', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const get = (path: string) => app.fetch(new Request(`http://test${path}`))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier() })
  })
  afterAll(() => close())

  it('scores threads and tasks into lanes, one item per thread, scoped to you', async () => {
    const me = (await (await get('/api/me')).json()) as { id: string }
    const g = new Graph(db, me.id)
    const recent = new Date(Date.now() - 2 * 3_600_000).toISOString()
    // Two messages in one thread: one item, the newest
    const a = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-1', externalId: 'thr-1:a', observedAt: recent, subject: 'Can you send the deck?', from: 'Dana Ruiz <dana@example.test>', snippet: 'Could you send it by Friday?' })
    await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-1', externalId: 'thr-1:b', observedAt: recent, subject: 'Can you send the deck?', from: 'Dana Ruiz <dana@example.test>', snippet: 'Could you send it by Friday?' })
    const n = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-2', externalId: 'thr-2', observedAt: recent, subject: 'Weekly digest', from: 'News <news@lists.example.test>', snippet: 'This week' })
    await db.update(nodes).set({ props: { ...((await db.select().from(nodes).where(eq(nodes.id, n)))[0]!.props as object), importance: 'ignore' } }).where(eq(nodes.id, n))
    await g.createCommitment({ title: 'Book flights', priority: 1, dueAt: new Date(Date.now() - 3_600_000).toISOString() }, { by: 'user' })
    await g.createCommitment({ title: 'Tidy the garage', priority: 0 }, { by: 'user' })

    // Someone else's data never shows
    const [other] = await db.insert(users).values({ authUid: 'other', email: 'other@example.test' }).returning()
    await new Graph(db, other!.id).upsertMessage({ serverId: null, source: 'gmail', threadKey: 'x', externalId: 'x', observedAt: recent, subject: 'Secret plans?', from: 'Eve <eve@example.test>', snippet: 'Can you keep this quiet?' })

    const res = await get('/api/focus')
    expect(res.status).toBe(200)
    const view = FocusView.parse(await res.json())
    const titles = view.items.map((i) => i.title)
    expect(titles.filter((t) => t === 'Can you send the deck?')).toHaveLength(1)
    expect(titles).not.toContain('Secret plans?')
    const by = (t: string) => view.items.find((i) => i.title === t)!
    expect(by('Can you send the deck?')).toMatchObject({ type: 'message', lane: 'reply', refs: { messageId: a } })
    expect(by('Weekly digest').lane).toBe('skip')
    expect(by('Book flights')).toMatchObject({ type: 'task', lane: 'now' })
    expect(by('Tidy the garage').lane).toBe('do')
    // Items point at queues on the rings, and grouping changes only the ring
    expect(by('Book flights').queues.system).toBe('manual')
    expect(view.rings.system.queues.some((q) => q.id === 'manual')).toBe(true)
    expect(view.rings.person.queues.some((q) => q.label === 'Dana Ruiz' && q.groupKey === 'dom:example.test')).toBe(true)
    expect(view.sources).toEqual(view.rings.system.queues)
    // Lanes come in order: Now, Reply, Do, Read, Glance, then Skip
    const order = ['now', 'reply', 'do', 'read', 'glance', 'skip']
    const lanes = view.items.map((i) => order.indexOf(i.lane))
    expect([...lanes].sort((x, y) => x - y)).toEqual(lanes)
  })
})
