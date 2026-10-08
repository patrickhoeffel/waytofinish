import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { users } from '@weftotum/schema'

describe('follow-up tasks on messages', () => {
  let db: Db
  let close: () => Promise<void>
  let graph: Graph
  let messageId: string

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'mt', email: 'pat@x.test' }).returning()
    graph = new Graph(db, u!.id)
    messageId = await graph.upsertMessage({ serverId: null, source: 'gmail', threadKey: 'thr-9', externalId: 'thr-9:m1', observedAt: '2026-10-07T15:00:00Z', subject: 'Invoice for September', from: 'Bill <bill@x.test>', url: 'https://mail.google.com/mail/#all/thr-9', snippet: 'Attached is my invoice' })
  })
  afterAll(() => close())

  it('attaches a scheduled follow-up to a message and links it back', async () => {
    const t = await graph.addMessageTask(messageId, { dueAt: '2026-10-09T16:00:00.000Z' })
    expect(t).toMatchObject({ title: 'Follow up: Invoice for September', status: 'open', dueAt: '2026-10-09T16:00:00.000Z', kind: 'task', regarding: { messageId, title: 'Invoice for September' } })
    const ctx = await graph.taskContext(t!.id)
    expect(ctx!.meeting).toBeNull()
    expect(ctx!.messages.map((m) => m.id)).toEqual([messageId])
    expect((await graph.tasksForMessage(messageId)).map((x) => x.id)).toEqual([t!.id])
  })

  it('proposes agent-found tasks and keeps custom titles', async () => {
    const p = await graph.addMessageTask(messageId, { title: 'Pay Bill for September', proposed: true, props: { extractedBy: 'find-tasks' } })
    expect(p).toMatchObject({ title: 'Pay Bill for September', status: 'proposed' })
    expect(await graph.tasksForMessage(messageId)).toHaveLength(2)
  })

  it('returns null for an unknown message', async () => {
    expect(await graph.addMessageTask('00000000-0000-4000-8000-000000000000')).toBeNull()
  })
})
