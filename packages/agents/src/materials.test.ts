import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { extractLinks } from '@weftotum/mcp'
import { commitments, mcpServers, nodes, users } from '@weftotum/schema'
import { eq } from 'drizzle-orm'
import { ingestItem } from './index'

const none = { extract: async () => ({ ok: true as const, commitments: [] }) }
const user = { name: 'Pat', email: 'pat@x.test', timezone: 'UTC' }

describe('materials', () => {
  let db: Db
  let close: () => Promise<void>
  let g: Graph
  let userId: string
  let gmailId: string
  let calId: string
  const now = new Date('2030-03-01T12:00:00Z')
  const event = (key: string, title: string, start: string, extra: Record<string, unknown> = {}) =>
    g.upsertEvent({ key, serverId: calId, title, start, end: new Date(new Date(start).getTime() + 3_600_000).toISOString(), location: null, url: null, meetUrl: null, attendees: 3, response: 'accepted', calendar: 'Me', ...extra })
  const ingest = (threadKey: string, o: { subject: string; from: string; at: string; attachments?: { name: string; size: number }[]; text?: string; html?: string }) =>
    ingestItem.run({ userId, user, graph: g, extractor: none }, {
      serverId: gmailId, source: 'gmail', externalId: `${threadKey}:${o.at}`, observedAt: o.at, text: o.text ?? 'body',
      meta: {
        threadKey, subject: o.subject, from: o.from, snippet: o.subject,
        attachments: (o.attachments ?? []).map((a, i) => ({ name: a.name, size: a.size, mimeType: 'application/pdf', gmailMessageId: `gm-${threadKey}`, attachmentId: `att-${i}` })),
        links: extractLinks({ text: o.text ?? '', html: o.html ?? null }),
      },
    })
  const msgId = async (threadKey: string) => (await g.findMessageByThread(gmailId, threadKey))!

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'mat', email: user.email }).returning()
    userId = u!.id
    const [gm] = await db.insert(mcpServers).values({ userId, label: 'pat@x.test', catalogSlug: 'gmail', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    const [cal] = await db.insert(mcpServers).values({ userId, label: 'pat@x.test', catalogSlug: 'google-calendar', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    gmailId = gm!.id
    calId = cal!.id
    g = new Graph(db, userId)
  })
  afterAll(() => close())

  it('stores attachments and links at ingestion, one document per file or URL', async () => {
    await ingest('pack', {
      subject: 'Board pack', from: 'Cyndy Sherwood <cyndy@hhlm.test>', at: '2030-03-01T09:00:00Z', attachments: [{ name: 'Board Pack.pdf', size: 120_000 }],
      text: 'Agenda https://docs.google.com/document/d/AG/edit?utm_source=x and https://hhlm.test/ (home) and https://hhlm.test/unsubscribe?u=1 and https://zoom.us/j/555?pwd=k',
    })
    const docs = await g.documentsForMessage(await msgId('pack'))
    expect(docs.map((d) => [d.kind, d.provider, d.actionable])).toEqual([
      ['file', 'gmail-attachment', false],
      ['link', 'google-doc', false],
      ['link', 'web', true],
      ['link', 'zoom', false],
    ])
    expect(docs[0]).toMatchObject({ name: 'Board Pack.pdf', size: 120_000, url: null, opened: false, from: { title: 'Board pack', sender: 'Cyndy Sherwood' } })
    // Google links open as the account the message came through
    expect(docs[1]!.url).toBe('https://docs.google.com/document/d/AG/edit?authuser=pat%40x.test')

    // The same file sent again (any case, same size) is the same document, attached to both messages
    await ingest('fwd', { subject: 'Fwd: Board pack', from: 'Bryan <bryan@hhlm.test>', at: '2030-03-01T10:00:00Z', attachments: [{ name: 'board pack.PDF', size: 120_000 }] })
    const fwd = await g.documentsForMessage(await msgId('fwd'))
    expect(fwd.map((d) => d.id)).toEqual([docs[0]!.id])
    expect((await db.select().from(nodes).where(eq(nodes.kind, 'document'))).length).toBe(4)
  })

  it('creates one "Read the materials" task per meeting, with a checklist of what there is to read', async () => {
    const board = await event('board', 'HHLM Board Mtg.', '2030-03-05T20:00:00.000Z')
    // The prep agent proposed reading the agenda before the materials existed; and something else
    const agenda = await g.addLinkedTask(board.taskId!, 'prep', 'Review the agenda and board pack', { proposed: true, props: { extractedBy: 'meeting-prep' } })
    const other = await g.addLinkedTask(board.taskId!, 'prep', 'Draft the treasurer questions', { proposed: true, props: { extractedBy: 'meeting-prep' } })
    await g.linkMessageToMeeting(await msgId('pack'), board.eventId)
    const r = await g.syncMaterials(now)
    expect(r.created).toBe(0) // linking already ran it

    const ctx = (await g.taskContext(board.taskId!))!
    const prep = ctx.prep.find((t) => t.title === 'Read the materials for HHLM Board Mtg.')!
    expect(prep).toMatchObject({ status: 'open', dueAt: '2030-03-05T02:00:00.000Z' })
    expect(prep.checklist!.map((c) => [c.label, c.done])).toEqual([['Board Pack.pdf', false], ['docs.google.com / edit', false]])
    // Materials leave the join link and the unsubscribe link off the checklist; the join link stays out of the list
    expect(ctx.materials!.map((d) => d.provider)).toEqual(['gmail-attachment', 'google-doc', 'web'])
    // The untouched "read the agenda" proposal is replaced; the other one stays
    expect(ctx.prep.map((t) => t.id)).not.toContain(agenda!.id)
    expect(ctx.prep.map((t) => t.id)).toContain(other!.id)
    // Idempotent: running again creates nothing
    expect(await g.syncMaterials(now)).toMatchObject({ created: 0, updated: 0 })
    expect((await g.taskContext(board.taskId!))!.prep.filter((t) => t.checklist)).toHaveLength(1)
  })

  it('ticks the checklist as documents are opened, completes the task, and reopens on untick', async () => {
    const board = (await g.listCommitments({ status: ['open', 'done'] })).find((t) => t.title.startsWith('Read the materials'))!
    const [a, b] = board.checklist!
    await g.markOpened(a!.documentId, true)
    let t = (await g.listCommitments({ status: ['open', 'done'] })).find((x) => x.id === board.id)!
    expect(t.checklist!.map((c) => c.done)).toEqual([true, false])
    expect(t.status).toBe('open')
    await g.markOpened(b!.documentId, true)
    t = (await g.listCommitments({ status: ['open', 'done'] })).find((x) => x.id === board.id)!
    expect(t.status).toBe('done')
    await g.markOpened(b!.documentId, false)
    t = (await g.listCommitments({ status: ['open', 'done'] })).find((x) => x.id === board.id)!
    expect(t).toMatchObject({ status: 'open', completedAt: null })
    expect((await g.documentsForMessage(await msgId('pack'))).find((d) => d.id === a!.documentId)!.opened).toBe(true)
    expect(await g.markOpened('00000000-0000-4000-8000-000000000000', true)).toBe(false)
  })

  it('keeps the checklist in step with linked messages', async () => {
    const board = (await g.listCommitments({ status: ['open', 'done'] })).find((t) => t.title.startsWith('Read the materials'))!
    const ev = (await g.taskContext(board.id))!.meeting!.eventId
    await ingest('minutes', { subject: 'Last minutes', from: 'Cyndy Sherwood <cyndy@hhlm.test>', at: '2030-03-02T09:00:00Z', attachments: [{ name: 'Minutes Feb.pdf', size: 9_000 }] })
    await g.linkMessageToMeeting(await msgId('minutes'), ev)
    let t = (await g.listCommitments({ status: ['open', 'done'] })).find((x) => x.id === board.id)!
    expect(t.checklist!.map((c) => [c.label, c.done])).toEqual([['Board Pack.pdf', true], ['docs.google.com / edit', false], ['Minutes Feb.pdf', false]])
    await g.unlinkMessageFromMeeting(await msgId('pack'), ev)
    t = (await g.listCommitments({ status: ['open', 'done'] })).find((x) => x.id === board.id)!
    expect(t.checklist!.map((c) => c.label)).toEqual(['Minutes Feb.pdf'])
    // Nothing left to read: the task is dropped, and it stays dropped
    await g.unlinkMessageFromMeeting(await msgId('minutes'), ev)
    const [row] = await db.select().from(commitments).where(eq(commitments.nodeId, board.id))
    expect(row!.status).toBe('dropped')
    await g.linkMessageToMeeting(await msgId('minutes'), ev)
    expect((await db.select().from(commitments).where(eq(commitments.nodeId, board.id)))[0]!.status).toBe('dropped')
  })

  it('a task from a message shows that message\'s materials', async () => {
    const t = await g.addMessageTask(await msgId('pack'), { title: 'Read the pack' })
    const ctx = (await g.taskContext(t!.id))!
    expect(ctx.materials!.map((d) => d.name)).toContain('Board Pack.pdf')
    expect(ctx.materials!.some((d) => d.provider === 'zoom')).toBe(false)
  })

  it('finds a join link in the invite description, or else in a linked message', async () => {
    const teams = await event('teams', 'Vendor review', '2030-03-03T16:00:00.000Z', { description: 'Join: <a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0">Click here to join</a>' })
    const zoom = await event('zoom', 'HHLM finance call', '2030-03-04T16:00:00.000Z')
    const meet = await event('meet', 'Staff', '2030-03-04T18:00:00.000Z', { meetUrl: 'https://meet.google.com/abc-defg-hij', account: 'pat@x.test' })
    await g.linkMessageToMeeting(await msgId('pack'), zoom.eventId)
    await g.syncMaterials(now)
    const t = (await g.taskContext(teams.taskId!))!.meeting!
    expect(t).toMatchObject({ meetUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0', joinProvider: 'teams', joinFrom: 'the invite description' })
    const z = (await g.taskContext(zoom.taskId!))!.meeting!
    expect(z).toMatchObject({ meetUrl: 'https://zoom.us/j/555?pwd=k', joinProvider: 'zoom', joinFrom: "Cyndy Sherwood's email" })
    const m = (await g.taskContext(meet.taskId!))!.meeting!
    expect(m).toMatchObject({ joinProvider: 'meet', joinFrom: null })
    expect(m.meetUrl).toContain('authuser=pat%40x.test')
    // A calendar re-sync keeps the found link; unlinking the message clears it
    await event('zoom', 'HHLM finance call', '2030-03-04T16:00:00.000Z')
    expect((await g.taskContext(zoom.taskId!))!.meeting!.meetUrl).toBe('https://zoom.us/j/555?pwd=k')
    const strip = await g.eventsBetween(new Date('2030-03-04T00:00:00Z'), new Date('2030-03-05T00:00:00Z'))
    expect(strip.find((e) => e.title === 'HHLM finance call')!.meetUrl).toBe('https://zoom.us/j/555?pwd=k')
    await g.unlinkMessageFromMeeting(await msgId('pack'), zoom.eventId)
    // (Linking runs this with the real clock; these meetings are in 2030)
    await g.syncMaterials(now)
    expect((await g.taskContext(zoom.taskId!))!.meeting).toMatchObject({ meetUrl: null, joinFrom: null })
  })
})
