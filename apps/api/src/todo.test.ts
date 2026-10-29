import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault } from '@weftotum/mcp'
import { TodoView, nodes, users, type TodoItem } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/todo', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))
  const view = async (q = '') => TodoView.parse(await (await call('GET', `/api/todo${q}`)).json())
  const items = (v: TodoView): TodoItem[] => v.groups.flatMap((g) => g.items)
  let me: { id: string }
  let g: Graph
  let ask: string
  let digest: string

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier() })
    me = (await (await call('GET', '/api/me')).json()) as { id: string }
    g = new Graph(db, me.id)
    const recent = new Date(Date.now() - 2 * 3_600_000).toISOString()
    ask = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-1', externalId: 'thr-1:a', observedAt: recent, subject: 'Can you send the deck?', from: 'Dana Ruiz <dana@example.test>', snippet: 'Could you send it by Friday?' })
    await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-1', externalId: 'thr-1:b', observedAt: recent, subject: 'Can you send the deck?', from: 'Dana Ruiz <dana@example.test>', snippet: 'Could you send it by Friday?' })
    digest = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-2', externalId: 'thr-2', observedAt: recent, subject: 'Weekly digest', from: 'News <news@lists.example.test>', snippet: 'This week' })
    await db.update(nodes).set({ props: { ...((await db.select().from(nodes).where(eq(nodes.id, digest)))[0]!.props as object), importance: 'ignore' } }).where(eq(nodes.id, digest))
    await g.createCommitment({ title: 'Book flights', priority: 1, dueAt: new Date(Date.now() - 3_600_000).toISOString() }, { by: 'user' })
    await g.createCommitment({ title: 'Tidy the garage', priority: 0 }, { by: 'user' })
    // Someone else's data never shows
    const [other] = await db.insert(users).values({ authUid: 'other', email: 'other@example.test' }).returning()
    await new Graph(db, other!.id).upsertMessage({ serverId: null, source: 'gmail', threadKey: 'x', externalId: 'x', observedAt: recent, subject: 'Secret plans?', from: 'Eve <eve@example.test>', snippet: 'Can you keep this quiet?' })
  })
  afterAll(() => close())

  it('verb-phrased items in groups, one per thread, no newsletters, yours only', async () => {
    const v = await view()
    expect(v.groups.map((x) => x.key)).toEqual(['now', 'today', 'tomorrow', 'week', 'upcoming', 'later', 'waiting'])
    const all = items(v)
    expect(all.filter((i) => i.title.includes('send the deck'))).toHaveLength(1)
    expect(all.find((i) => i.id === `thread:${ask}`)).toMatchObject({ verb: 'reply', title: 'Reply to Dana: Can you send the deck?' })
    expect(all.some((i) => i.title.includes('Weekly digest'))).toBe(false)
    expect(all.some((i) => i.title.includes('Secret'))).toBe(false)
    expect(all.find((i) => i.title === 'Book flights')).toMatchObject({ verb: 'do', group: 'now' })
    expect(all.find((i) => i.title === 'Tidy the garage')).toMatchObject({ verb: 'do', group: 'later' })
    expect(v.finished).toMatchObject({ inboxFinished: false, replyLeft: 1, clearedToday: 0 })
    expect(v.lens).toBeNull()
  })

  it('a source narrows the list to its items', async () => {
    const typed = items(await view('?source=manual')).map((i) => i.title).sort()
    expect(typed).toEqual(['Book flights', 'Tidy the garage'])
  })

  it('handle and undo: "no reply needed" clears the thread and counts toward the catch-up', async () => {
    expect((await call('POST', `/api/todo/items/thread:${ask}/handle`, { as: 'no_reply' })).status).toBe(200)
    let v = await view()
    expect(items(v).some((i) => i.id === `thread:${ask}`)).toBe(false)
    expect(v.finished).toMatchObject({ inboxFinished: true, replyLeft: 0, clearedToday: 1 })
    expect(v.finished.medianWaitTodayMinutes).toBeGreaterThanOrEqual(100)
    expect((await call('POST', `/api/todo/items/thread:${ask}/undo`)).status).toBe(200)
    v = await view()
    expect(items(v).some((i) => i.id === `thread:${ask}`)).toBe(true)
  })

  it('a task is done, and undo reopens it', async () => {
    const flights = items(await view()).find((i) => i.title === 'Book flights')!
    expect((await call('POST', `/api/todo/items/${flights.id}/handle`, { as: 'done' })).status).toBe(200)
    expect(items(await view()).some((i) => i.id === flights.id)).toBe(false)
    expect((await g.getCommitment(flights.refs.taskId!))!.status).toBe('done')
    await call('POST', `/api/todo/items/${flights.id}/undo`)
    expect((await g.getCommitment(flights.refs.taskId!))!.status).toBe('open')
  })

  it('a newer message reopens a handled thread', async () => {
    await g.todo.markThreadHandled(ask, 'replied', new Date(Date.now() - 60_000))
    expect(items(await view()).some((i) => i.id === `thread:${ask}`)).toBe(false)
    await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-1', externalId: 'thr-1:c', observedAt: new Date().toISOString(), subject: 'Can you send the deck?', from: 'Dana Ruiz <dana@example.test>', snippet: 'Any update?' })
    expect(items(await view()).some((i) => i.id === `thread:${ask}`)).toBe(true)
  })

  it('refuses unknown or foreign items', async () => {
    expect((await call('POST', '/api/todo/items/nonsense/handle', { as: 'read' })).status).toBe(404)
    expect((await call('POST', '/api/todo/items/thread:00000000-0000-4000-8000-000000000000/handle', { as: 'read' })).status).toBe(404)
    expect((await call('POST', `/api/todo/items/thread:${ask}/handle`, { as: 'whatever' })).status).toBe(400)
    expect((await call('GET', '/api/todo?board=not-a-board')).status).toBe(404)
  })
})
