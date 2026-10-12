import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { mcpServers, users } from '@weftotum/schema'

describe('meetings in the graph', () => {
  let db: Db
  let close: () => Promise<void>
  let graph: Graph
  let serverId: string
  const ev = (over: Partial<Parameters<Graph['upsertEvent']>[0]> = {}) => ({
    key: 'uid-1|2026-10-08T20:00:00.000Z', serverId, title: 'Board call', start: '2026-10-08T20:00:00.000Z', end: '2026-10-08T21:00:00.000Z',
    location: null, url: 'https://calendar.google.com/e', meetUrl: 'https://meet.google.com/x', attendees: 4, response: 'accepted', calendar: 'Work', ...over,
  })

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'm', email: 'pat@x.test' }).returning()
    const [s] = await db.insert(mcpServers).values({ userId: u!.id, label: 'pat@x.test', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    serverId = s!.id
    graph = new Graph(db, u!.id)
  })
  afterAll(() => close())

  it('turns an event into one meeting task and keeps it in step', async () => {
    const a = await graph.upsertEvent(ev())
    expect(a.created).toBe(true)
    const b = await graph.upsertEvent(ev({ start: '2026-10-08T21:00:00.000Z', end: '2026-10-08T22:00:00.000Z', title: 'Board call (moved)' }))
    expect(b).toEqual({ ...a, created: false })
    const [task] = (await graph.listCommitments()).filter((t) => t.id === a.taskId)
    expect(task).toMatchObject({ kind: 'meeting', title: 'Board call (moved)', startsAt: '2026-10-08T21:00:00.000Z', dueAt: '2026-10-08T21:00:00.000Z', source: { slug: 'google-calendar', label: 'pat@x.test' } })
  })

  it('keeps a title the user changed', async () => {
    const { taskId } = await graph.upsertEvent(ev({ title: 'Board call (moved)' }))
    await graph.updateCommitment(taskId!, { title: 'Board call: pricing decision' })
    await graph.upsertEvent(ev({ title: 'Q3 Board call' }))
    expect((await graph.getCommitment(taskId!))!.title).toBe('Board call: pricing decision')
  })

  it('links prep and follow-ups to the meeting as separate tasks', async () => {
    const { taskId, eventId } = await graph.upsertEvent(ev())
    const prep = await graph.addLinkedTask(taskId!, 'prep')
    const follow = await graph.addLinkedTask(prep!.id, 'followup', 'Send board minutes')
    expect(prep).toMatchObject({ title: 'Prep for Board call', dueAt: '2026-10-08T19:30:00.000Z' })
    expect(follow).toMatchObject({ title: 'Send board minutes', dueAt: '2026-10-09T21:00:00.000Z' })

    const list = await graph.listCommitments()
    expect(list.find((t) => t.id === prep!.id)).toMatchObject({ kind: 'prep', meetingId: eventId, meetingTitle: 'Board call' })
    expect(list.find((t) => t.id === follow!.id)).toMatchObject({ kind: 'followup', meetingId: eventId })

    for (const id of [taskId!, prep!.id, follow!.id]) {
      const ctx = await graph.taskContext(id)
      expect(ctx!.meeting).toMatchObject({ eventId, taskId, title: 'Board call', meetUrl: 'https://meet.google.com/x', attendees: 4 })
      expect(ctx!.prep.map((t) => t.id)).toEqual([prep!.id])
      expect(ctx!.followups.map((t) => t.id)).toEqual([follow!.id])
    }
    expect(await graph.addLinkedTask((await graph.createCommitment({ title: 'plain', priority: 0 }, { by: 'user' })).id, 'prep')).toBeNull()
  })

  it('stores all-day events without a task and serves events for the strip', async () => {
    const r = await graph.upsertEvent(ev({ key: 'offsite|2026-10-09', title: 'Offsite', start: '2026-10-09', end: '2026-10-10', allDay: true, account: 'pat@x.test', color: '#9fc6e7' }))
    expect(r.taskId).toBeNull()
    const events = await graph.eventsBetween(new Date('2026-10-08T00:00:00Z'), new Date('2026-10-11T00:00:00Z'))
    expect(events.map((e) => [e.title, e.allDay])).toEqual([['Board call', false], ['Offsite', true]])
    expect(events[1]!.calendar).toMatchObject({ account: 'pat@x.test', color: '#9fc6e7' })
  })

  it('completes meetings that have ended, at their end time', async () => {
    const { taskId } = await graph.upsertEvent(ev({ key: 'past|1', title: 'Yesterday standup', start: '2026-10-01T15:00:00.000Z', end: '2026-10-01T15:15:00.000Z' }))
    expect(await graph.completeEndedMeetings(new Date('2026-10-05T00:00:00Z'))).toBeGreaterThanOrEqual(1)
    expect(await graph.getCommitment(taskId!)).toMatchObject({ status: 'done', completedAt: '2026-10-01T15:15:00.000Z' })
  })

  it('never makes tasks from or shows calendars other people share with you, and drops untouched ones', async () => {
    const theirs = await graph.upsertEvent(ev({ key: 'dana|1', title: "Dana's dentist", start: '2026-10-12T15:00:00.000Z', end: '2026-10-12T16:00:00.000Z', owned: false }))
    expect(theirs.taskId).toBeNull()
    // Made before the rule existed, then seen again as someone else's
    const legacy = await graph.upsertEvent(ev({ key: 'sam|1', title: "Sam's 1:1", start: '2026-10-13T15:00:00.000Z', end: '2026-10-13T16:00:00.000Z' }))
    await graph.upsertEvent(ev({ key: 'sam|1', title: "Sam's 1:1", start: '2026-10-13T15:00:00.000Z', end: '2026-10-13T16:00:00.000Z', owned: false }))
    expect((await graph.getCommitment(legacy.taskId!))!.status).toBe('dropped')
    const strip = await graph.eventsBetween(new Date('2026-10-12T00:00:00Z'), new Date('2026-10-13T00:00:00Z'))
    // Other people's calendars are not shown at all, even events stored before that rule
    expect(strip.find((e) => e.title === "Dana's dentist")).toBeUndefined()
  })

  it('deletes a meeting with its subtasks and keeps it deleted across syncs', async () => {
    const m = await graph.upsertEvent(ev({ key: 'del|1', title: 'Vendor pitch', start: '2026-10-14T15:00:00.000Z', end: '2026-10-14T16:00:00.000Z' }))
    const prep = await graph.addLinkedTask(m.taskId!, 'prep')
    expect(await graph.subtaskCount(m.taskId!)).toBe(1)
    const gone = await graph.deleteTask(m.taskId!)
    expect(gone!.sort()).toEqual([m.taskId!, prep!.id].sort())
    expect(await graph.getCommitment(m.taskId!)).toBeNull()
    expect(await graph.getCommitment(prep!.id)).toBeNull()
    const again = await graph.upsertEvent(ev({ key: 'del|1', title: 'Vendor pitch', start: '2026-10-14T15:00:00.000Z', end: '2026-10-14T16:00:00.000Z' }))
    expect(again.taskId).toBeNull()
    expect(await graph.eventsBetween(new Date('2026-10-14T00:00:00Z'), new Date('2026-10-15T00:00:00Z'))).toHaveLength(0)
    expect(await graph.deleteTask(m.taskId!)).toBeNull()
  })

  it('makes one task for a meeting seen through two connected accounts', async () => {
    const [u2] = await db.insert(mcpServers).values({ userId: (await db.select().from(users))[0]!.id, label: 'pat@personal.test', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    const a = await graph.upsertEvent(ev({ key: 'both|1', title: 'Pitch day', start: '2026-10-15T15:00:00.000Z', end: '2026-10-15T16:00:00.000Z' }))
    const b = await graph.upsertEvent(ev({ key: 'both|1', serverId: u2!.id, title: 'Pitch day', start: '2026-10-15T15:00:00.000Z', end: '2026-10-15T16:00:00.000Z' }))
    expect(b).toMatchObject({ taskId: a.taskId, created: false })
    expect((await graph.listCommitments()).filter((t) => t.title === 'Pitch day')).toHaveLength(1)
  })

  it('deletes an ordinary task', async () => {
    const t = await graph.createCommitment({ title: 'junk', priority: 0 }, { by: 'user' })
    expect(await graph.deleteTask(t.id)).toEqual([t.id])
    expect(await graph.getCommitment(t.id)).toBeNull()
  })

  it('drops the meeting task, not its prep, when the event disappears', async () => {
    const { taskId } = await graph.upsertEvent(ev())
    const prep = (await graph.taskContext(taskId!))!.prep[0]!
    const retired = await graph.retireMissingEvents(serverId, new Date('2026-10-08T00:00:00Z'), new Date('2026-10-09T00:00:00Z'), new Set())
    expect(retired).toBe(1)
    expect((await graph.getCommitment(taskId!))!.status).toBe('dropped')
    expect((await graph.getCommitment(prep.id))!.status).toBe('open')
    expect((await graph.taskContext(prep.id))!.meeting!.cancelled).toBe(true)
  })
})
