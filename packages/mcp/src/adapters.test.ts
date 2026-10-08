import { describe, expect, it } from 'vitest'
import { ADAPTERS } from './adapters'

/** A stand-in MCP client answering with canned tool results, recording the calls. */
function fakeClient(answers: Record<string, (args: any) => unknown>) {
  const calls: { name: string; args: any }[] = []
  return {
    calls,
    callTool: async ({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }) => {
      calls.push({ name, args })
      const f = answers[name]
      if (!f) return { isError: true, content: [{ type: 'text', text: 'no such tool' }] }
      return { content: [{ type: 'text', text: JSON.stringify(f(args)) }] }
    },
  } as any
}

describe('Gmail adapter', () => {
  it('searches recent threads and renders each with its latest messages', async () => {
    const c = fakeClient({
      search_threads: () => ({ threads: [{ id: 't1' }] }),
      get_thread: () => ({
        id: 't1',
        messages: [
          { id: 'm1', sender: 'Dana <dana@x.test>', toRecipients: ['pat@x.test'], date: '2026-10-03T15:00:00Z', subject: 'Deck', plaintextBody: 'Can you send the deck by Friday?' },
          { id: 'm2', sender: 'Pat <pat@x.test>', toRecipients: ['dana@x.test'], date: '2026-10-03T16:00:00Z', subject: 'Re: Deck', plaintextBody: "Yes, I'll send it Friday." },
        ],
      }),
    })
    const items = await ADAPTERS.gmail!(c, { since: null, max: 25, account: 'pat@x.test' })
    expect(c.calls[0]).toMatchObject({ name: 'search_threads', args: { pageSize: 25 } })
    expect(c.calls[0].args.query).toContain('newer_than:2d')
    expect(c.calls[1]).toEqual({ name: 'get_thread', args: { threadId: 't1', messageFormat: 'FULL_CONTENT' } })
    expect(items).toHaveLength(1)
    expect(items[0]!.externalId).toBe('t1:m2')
    expect(items[0]!.observedAt).toBe('2026-10-03T16:00:00.000Z')
    expect(items[0]!.text).toContain("Yes, I'll send it Friday.")
    expect(items[0]!.text.indexOf('Can you send')).toBeLessThan(items[0]!.text.indexOf("Yes, I'll"))
    expect(items[0]!.externalUrl).toContain('authuser=pat%40x.test')
  })

  it('carries attachment metadata and links from get_thread', async () => {
    const c = fakeClient({
      search_threads: () => ({ threads: [{ id: 't1' }] }),
      get_thread: () => ({
        id: 't1',
        messages: [{
          id: 'm1', sender: 'Dana <dana@x.test>', date: '2026-10-03T15:00:00Z', subject: 'Pack', plaintextBody: 'Slides: https://docs.google.com/presentation/d/S/edit',
          htmlBody: '<a href="https://teams.microsoft.com/l/meetup-join/abc">Join</a>',
          attachments: [{ id: 'A1', mimeType: 'application/pdf', filename: 'Pack.pdf' }, { id: 'A2', mimeType: 'text/calendar', filename: 'invite.ics' }],
        }],
      }),
    })
    const [item] = await ADAPTERS.gmail!(c, { since: null, max: 5 })
    expect(item!.meta!.attachments).toEqual([{ name: 'Pack.pdf', mimeType: 'application/pdf', size: null, gmailMessageId: 'm1', attachmentId: 'A1' }])
    expect(item!.meta!.links!.map((l) => l.provider).sort()).toEqual(['google-slides', 'teams'])
  })

  it('continues from the last sync', async () => {
    const c = fakeClient({ search_threads: () => ({ threads: [] }) })
    await ADAPTERS.gmail!(c, { since: new Date('2026-10-04T00:00:00Z'), max: 80 })
    expect(c.calls[0].args.query).toMatch(/^after:\d+ /)
    expect(c.calls[0].args.pageSize).toBe(50)
  })

  it('surfaces tool errors instead of returning nothing', async () => {
    await expect(ADAPTERS.gmail!(fakeClient({}), { since: null, max: 5 })).rejects.toThrow(/search_threads failed/)
  })
})

describe('Google Chat adapter', () => {
  it('reads only conversations active since the cursor', async () => {
    const c = fakeClient({
      search_conversations: () => ({
        conversations: [
          { conversationId: 'spaces/AAA', displayName: 'Launch', conversationType: 'NAMED_SPACE', lastActiveTimestamp: '2026-10-04T09:00:00Z' },
          { conversationId: 'spaces/OLD', displayName: 'Old', conversationType: 'NAMED_SPACE', lastActiveTimestamp: '2026-01-01T00:00:00Z' },
        ],
      }),
      list_messages: () => ({ messages: [{ messageId: 'spaces/AAA/messages/1', plaintextBody: 'I will draft the brief by Tuesday', sender: { displayName: 'Sam', email: 'sam@x.test' }, createTime: '2026-10-04T09:00:00Z' }] }),
    })
    const items = await ADAPTERS['google-chat']!(c, { since: new Date('2026-10-03T00:00:00Z'), max: 25 })
    expect(c.calls.filter((x: { name: string }) => x.name === 'list_messages')).toHaveLength(1)
    expect(c.calls[1].args).toMatchObject({ conversationId: 'spaces/AAA', startTime: '2026-10-03T00:00:00.000Z' })
    expect(items[0]).toMatchObject({ externalId: 'spaces/AAA/messages/1', externalUrl: 'https://chat.google.com/room/AAA' })
    expect(items[0]!.text).toContain('Space: Launch\nFrom: Sam <sam@x.test>')
  })
})
