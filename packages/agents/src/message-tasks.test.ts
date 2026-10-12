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

describe('linking messages and meetings', () => {
  it('links a thread to a meeting, suggests likely matches, and shows it on the meeting', async () => {
    const { createDb } = await import('@weftotum/db')
    const { Graph } = await import('@weftotum/graph')
    const { mcpServers, users } = await import('@weftotum/schema')
    const { db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' })
    const [u] = await db.insert(users).values({ authUid: 'lk', email: 'pat@x.test' }).returning()
    const [srv] = await db.insert(mcpServers).values({ userId: u!.id, label: 'pat@x.test', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    const g = new Graph(db, u!.id)
    const now = new Date('2026-10-07T12:00:00Z')
    const start = '2026-10-08T20:00:00.000Z', end = '2026-10-08T21:30:00.000Z'
    const board = await g.upsertEvent({ key: 'hhlm|1', serverId: srv!.id, title: 'HHLM Board Mtg.', start, end, location: null, url: null, meetUrl: null, attendees: 5, response: 'accepted', calendar: 'Ministry', attendeeEmails: ['treasurer@hhlm.test'] })
    await g.upsertEvent({ key: 'other|1', serverId: srv!.id, title: 'Dentist', start: '2026-10-09T15:00:00.000Z', end: '2026-10-09T16:00:00.000Z', location: null, url: null, meetUrl: null, attendees: 1, response: 'accepted', calendar: 'Me' })
    const fromTreasurer = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 't1', externalId: 't1:a', observedAt: '2026-10-06T15:00:00Z', subject: 'Budget figures', from: 'Treasurer <treasurer@hhlm.test>', snippet: 'Here are the numbers' })
    const mentionsBoard = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: 't2', externalId: 't2:a', observedAt: '2026-10-06T16:00:00Z', subject: 'HHLM board agenda', from: 'Chair <chair@hhlm.test>', snippet: 'Draft agenda attached' })

    const s1 = await g.meetingsForMessage(fromTreasurer, now)
    expect(s1!.suggested[0]!.eventId).toBe(board.eventId)
    expect(s1!.suggested[0]!.reason).toContain('the sender is invited')
    const s2 = await g.meetingsForMessage(mentionsBoard, now)
    expect(s2!.suggested[0]!.eventId).toBe(board.eventId)
    expect(s2!.suggested[0]!.reason).toContain('hhlm')
    expect(s2!.upcoming.map((m) => m.title)).toEqual(['HHLM Board Mtg.', 'Dentist'])

    expect((await g.messagesForMeeting(board.taskId!))!.suggested.map((m) => m.id).sort()).toEqual([fromTreasurer, mentionsBoard].sort())

    expect(await g.linkMessageToMeeting(fromTreasurer, board.taskId!)).toBe(true)   // by meeting task id
    expect(await g.linkMessageToMeeting(mentionsBoard, board.eventId)).toBe(true)   // or event id
    const ctx = await g.taskContext(board.taskId!)
    expect(ctx!.relatedMessages!.map((m) => m.title).sort()).toEqual(['Budget figures', 'HHLM board agenda'])
    expect((await g.meetingsForMessage(fromTreasurer, now))!.linked.map((m) => m.title)).toEqual(['HHLM Board Mtg.'])

    expect(await g.unlinkMessageFromMeeting(fromTreasurer, board.eventId)).toBe(true)
    expect((await g.taskContext(board.taskId!))!.relatedMessages!.map((m) => m.title)).toEqual(['HHLM board agenda'])
    expect(await g.linkMessageToMeeting(fromTreasurer, '00000000-0000-4000-8000-000000000000')).toBe(false)
    await close()
  })
})
