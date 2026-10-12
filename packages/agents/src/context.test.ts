import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph, acronyms, scoreLink } from '@weftotum/graph'
import { mcpServers, users } from '@weftotum/schema'

describe('event context', () => {
  let db: Db
  let close: () => Promise<void>
  let g: Graph
  let board: { eventId: string; taskId: string | null }
  const ids: Record<string, string> = {}
  const now = new Date('2026-10-07T18:00:00Z')

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'ctx', email: 'pat@x.test', timezone: 'America/Denver' }).returning()
    const [srv] = await db.insert(mcpServers).values({ userId: u!.id, label: 'pat@x.test', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    g = new Graph(db, u!.id)
    // Typed into your own calendar: no invite, no attendees. Thursday 2:00 PM Mountain.
    board = await g.upsertEvent({ key: 'hhlm|oct', serverId: srv!.id, title: 'HHLM Board Mtg.', start: '2026-10-08T20:00:00.000Z', end: '2026-10-08T21:30:00.000Z', location: null, url: null, meetUrl: null, attendees: 1, response: null, calendar: 'Me' })
    const msg = async (key: string, subject: string, from: string, at: string, snippet: string) => {
      ids[key] = await g.upsertMessage({ serverId: null, source: 'gmail', threadKey: key, externalId: key, observedAt: at, subject, from, snippet })
    }
    await msg('analytics', 'FW: Google Analytics for His Healing Light - Oct 1, 2026', 'Cyndy Sherwood <cyndyhhlm@msn.com>', '2026-10-03T15:00:00Z', 'From: Tom Streelman (via Data Studio) Sent: Thursday, October 1')
    await msg('web', 'FW: September website transactions', 'Cyndy Sherwood <cyndyhhlm@msn.com>', '2026-10-03T16:00:00Z', 'From: Tom Streelman Sent: Friday, October 2 To: Bryan Sherwood')
    await msg('reports', 'FW: Sep 2026 Monthly Reports', 'Cyndy Sherwood <cyndyhhlm@msn.com>', '2026-10-03T17:00:00Z', 'From: HHLM Finance <hhlmfinance@gmail.com> Subject: Sep 2026 Monthly Reports')
    await msg('agenda', 'Agenda', 'Cyndy Sherwood <cyndyhhlm@msn.com>', '2026-10-07T14:00:00Z', 'Hello Board: As we discussed, we will be meeting in person this month. Pat, can you take minutes? See you Thursday at 2:00.')
    await msg('hoa', 'Neighborhood board election', 'HOA <board@hoa.test>', '2026-10-05T15:00:00Z', 'Vote for the new board')
    await msg('old', 'HHLM summer picnic', 'Cyndy Sherwood <cyndyhhlm@msn.com>', '2026-07-01T15:00:00Z', 'Picnic photos')
  })
  afterAll(() => close())

  it('spells out acronyms from capitalised runs', () => {
    expect(acronyms('Thanks from His Healing Light Ministries')).toContain('hhlm')
  })

  it('links the whole HHLM board pack to Thursday, and nothing else', async () => {
    const made = await g.autoLinkContext(now)
    const ctx = await g.taskContext(board.taskId!)
    const linked = ctx!.relatedMessages!.map((m) => m.title)
    expect(linked).toEqual(['FW: Google Analytics for His Healing Light - Oct 1, 2026', 'FW: September website transactions', 'FW: Sep 2026 Monthly Reports', 'Agenda'])
    expect(made).toBe(4)
    expect(ctx!.relatedMessages!.every((m) => m.link?.by === 'auto' && m.link.when === 'before')).toBe(true)
    expect(ctx!.relatedMessages!.find((m) => m.title === 'Agenda')!.link!.reason).toMatch(/Thursday/)
    // The HOA's "board" is only a weak match, and July is outside the window
    const suggestions = (await g.messagesForMeeting(board.eventId))!.suggested.map((m) => m.title)
    expect(suggestions).not.toContain('HHLM summer picnic')
  })

  it('Undo is remembered; Keep makes the link yours', async () => {
    await g.unlinkMessageFromMeeting(ids.web!, board.eventId)
    expect(await g.autoLinkContext(now)).toBe(0)
    expect((await g.taskContext(board.taskId!))!.relatedMessages!.map((m) => m.title)).not.toContain('FW: September website transactions')
    await g.linkMessageToMeeting(ids.agenda!, board.eventId)
    const agenda = (await g.taskContext(board.taskId!))!.relatedMessages!.find((m) => m.title === 'Agenda')!
    expect(agenda.link!.by).toBe('user')
    // Linking it yourself clears an earlier Undo
    await g.linkMessageToMeeting(ids.web!, board.eventId)
    expect((await g.taskContext(board.taskId!))!.relatedMessages!.map((m) => m.title)).toContain('FW: September website transactions')
  })

  it('shows the link on the message side with its reason', async () => {
    const mm = await g.meetingsForMessage(ids.reports!, now)
    expect(mm!.linked[0]).toMatchObject({ title: 'HHLM Board Mtg.', by: 'auto' })
    expect(mm!.linked[0]!.reason).toMatch(/hhlm/)
  })

  it('scores invite-based meetings too', () => {
    const r = scoreLink(
      { subject: 'Deck for Thursday', snippet: 'attached', from: 'Dana <dana@acme.test>', observedAt: '2026-10-06T15:00:00Z', tags: [] },
      { title: 'Acme pitch', start: '2026-10-08T20:00:00Z', end: '2026-10-08T21:00:00Z', attendeeEmails: ['dana@acme.test'], organizer: null, weekday: 4 },
    )
    expect(r.score).toBeGreaterThanOrEqual(4)
    expect(r.reasons).toContain('the sender is invited')
  })
})

describe('event context among many internal meetings', () => {
  it('does not spray a colleague’s mail across every internal meeting', async () => {
    const { createDb } = await import('@weftotum/db')
    const { Graph } = await import('@weftotum/graph')
    const { mcpServers, users } = await import('@weftotum/schema')
    const { db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' })
    const [u] = await db.insert(users).values({ authUid: 'int', email: 'pat@delectableai.test', displayName: 'Pat Hoeffel', timezone: 'America/Denver' }).returning()
    const [srv] = await db.insert(mcpServers).values({ userId: u!.id, label: 'pat@delectableai.test', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    const g = new Graph(db, u!.id)
    const team = ['joseph@delectableai.test', 'sanjay@delectableai.test', 'elena@delectableai.test', 'kim@delectableai.test', 'lee@delectableai.test']
    const ev = (key: string, title: string, start: string) => g.upsertEvent({ key, serverId: srv!.id, title, start, end: new Date(new Date(start).getTime() + 3_600_000).toISOString(), location: null, url: null, meetUrl: null, attendees: team.length + 1, response: 'accepted', calendar: 'Work', attendeeEmails: team })
    await ev('w1', 'Delectable - weekly sync', '2026-10-08T17:00:00.000Z')
    const pipeline = await ev('p1', 'Biweekly Delectable Pipeline Review', '2026-10-09T16:00:00.000Z')
    for (const [i, d] of ['2026-10-08', '2026-10-09', '2026-10-12'].entries()) await ev(`f${i}`, 'Founder Sync for 2026', `${d}T19:00:00.000Z`)
    const msg = (key: string, subject: string, snippet: string) => g.upsertMessage({ serverId: null, source: 'gmail', threadKey: key, externalId: key, observedAt: '2026-10-07T15:00:00Z', subject, from: 'Joseph Lee <joseph@delectableai.test>', snippet })
    const generic = await msg('g', 'Costco, Sysco, and Investment Round', 'Quick thoughts on the retail channel')
    const notice = await msg('n', 'Updated invitation: Founder Sync for 2026 @ Thu Oct 8, 2026', 'Joseph updated the event')
    const agenda = await msg('a', 'Pipeline review prep', 'Here is the pipeline sheet for Friday’s review')
    await g.autoLinkContext(new Date('2026-10-07T18:00:00Z'))
    const linkedTo = async (id: string) => (await g.meetingsForMessage(id, new Date('2026-10-07T18:00:00Z')))!.linked.map((m) => m.title)
    expect(await linkedTo(generic)).toEqual([])
    expect(await linkedTo(notice)).toEqual([])
    expect(await linkedTo(agenda)).toEqual(['Biweekly Delectable Pipeline Review'])
    expect((await g.taskContext(pipeline.taskId!))!.relatedMessages!.map((m) => m.title)).toEqual(['Pipeline review prep'])
    await close()
  })
})
