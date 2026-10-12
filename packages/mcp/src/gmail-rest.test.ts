import { describe, expect, it } from 'vitest'
import { bodyText, gmailViaRest, htmlToText, isPreviewGated } from './gmail-rest'

const enc = (s: string) => Buffer.from(s).toString('base64url')
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })

describe('Gmail REST fallback', () => {
  it('recognises the preview-program refusal and nothing else', () => {
    expect(isPreviewGated(new Error('search_threads failed: Access to this tool requires that your Google Cloud project (1) is enrolled in the Google Workspace Developer Preview Program.'))).toBe(true)
    expect(isPreviewGated(new Error('search_conversations failed: Chat MCP access is not enabled for this project.'))).toBe(true)
    expect(isPreviewGated(new Error('search_threads failed: 401 unauthenticated'))).toBe(false)
    expect(isPreviewGated(new Error('search_conversations failed: Google Chat app not found.'))).toBe(false)
  })

  it('produces the same items as the MCP adapter', async () => {
    const urls: string[] = []
    let auth: string | null = null
    const fetchFn = async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input.toString())
      urls.push(url.toString())
      auth = new Headers(init?.headers).get('authorization')
      if (url.pathname.endsWith('/threads')) return json({ threads: [{ id: 't1' }] })
      return json({
        id: 't1',
        messages: [
          { id: 'm1', threadId: 't1', internalDate: '1791000000000', payload: { headers: [{ name: 'From', value: 'Dana <dana@x.test>' }, { name: 'To', value: 'pat@x.test, sam@x.test' }, { name: 'Subject', value: 'Deck' }], mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: enc('Can you send the deck by Friday?') } }] } },
          { id: 'm2', threadId: 't1', internalDate: '1791003600000', labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: 'Pat <pat@x.test>' }], mimeType: 'text/html', body: { data: enc('<p>Yes, Friday.</p>') } } },
        ],
      })
    }
    const items = await gmailViaRest({ token: 'tok', since: null, max: 25, account: 'pat@x.test', fetchFn })
    expect(auth).toBe('Bearer tok')
    expect(new URL(urls[0]!).searchParams.get('q')).toBe('newer_than:2d -category:promotions -category:social')
    expect(urls[1]).toContain('/threads/t1?format=full')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ externalId: 't1:m2', observedAt: new Date(1791003600000).toISOString() })
    expect(items[0]!.text).toContain('To: pat@x.test, sam@x.test')
    expect(items[0]!.text).toContain('Can you send the deck by Friday?')
    expect(items[0]!.text).toContain('Yes, Friday.')
    expect(items[0]!.externalUrl).toContain('authuser=pat%40x.test')
  })

  it('turns HTML into readable text', () => {
    expect(htmlToText('<div>Hi<br>there &amp;amp; you</div><style>x{}</style>')).toBe('Hi\nthere &amp; you')
    expect(bodyText({ mimeType: 'text/html', body: { data: enc('<p>a</p><p>b</p>') } })).toBe('a\nb')
  })
})

describe('searchGmail', () => {
  it('searches all mail with Gmail syntax and returns thread summaries', async () => {
    const { searchGmail } = await import('./gmail-rest')
    const urls: string[] = []
    const fetchFn = async (input: string | URL) => {
      const u = new URL(input.toString()); urls.push(u.toString())
      if (u.pathname.endsWith('/threads')) return json({ threads: [{ id: 'T1', snippet: 'Draft agenda &amp; minutes' }] })
      return json({ messages: [
        { id: 'a', internalDate: '1790000000000', payload: { headers: [{ name: 'Subject', value: 'HHLM board agenda' }, { name: 'From', value: 'Chair <chair@hhlm.test>' }] } },
        { id: 'b', internalDate: '1790100000000', payload: { headers: [{ name: 'Subject', value: 'Re: HHLM board agenda' }, { name: 'From', value: 'Treasurer <t@hhlm.test>' }] } },
      ] })
    }
    const hits = await searchGmail({ token: 't', query: 'from:hhlm.test board', fetchFn })
    expect(new URL(urls[0]!).searchParams.get('q')).toBe('from:hhlm.test board')
    expect(new URL(urls[1]!).searchParams.get('format')).toBe('metadata')
    expect(hits).toEqual([{ threadId: 'T1', subject: 'HHLM board agenda', from: 'Treasurer <t@hhlm.test>', date: new Date(1790100000000).toISOString(), snippet: 'Draft agenda & minutes', messages: 2 }])
  })
})

describe('Gmail attachments and links', () => {
  const thread = {
    id: 't9',
    messages: [{
      id: 'm9', threadId: 't9', internalDate: '1791000000000',
      payload: {
        mimeType: 'multipart/mixed',
        headers: [{ name: 'From', value: 'Cyndy <cyndy@hhlm.test>' }, { name: 'Subject', value: 'Board pack' }],
        parts: [
          { mimeType: 'multipart/alternative', parts: [
            { mimeType: 'text/plain', body: { data: enc('Pack attached. Agenda: https://docs.google.com/document/d/AG/edit?usp=sharing&utm_source=x') } },
            { mimeType: 'text/html', body: { data: enc('<p>Pack attached. <a href="https://docs.google.com/document/d/AG/edit?usp=sharing">Agenda</a> <a href="https://zoom.us/j/99?pwd=k">Join Zoom</a></p>') } },
          ] },
          { mimeType: 'application/pdf', filename: 'Board pack.pdf', headers: [{ name: 'Content-Disposition', value: 'attachment; filename="Board pack.pdf"' }], body: { attachmentId: 'ATT1', size: 120_000 } },
          { mimeType: 'image/png', filename: 'logo.png', headers: [{ name: 'Content-Disposition', value: 'inline' }], body: { attachmentId: 'ATT2', size: 3_000 } },
          { mimeType: 'text/calendar', filename: 'invite.ics', body: { attachmentId: 'ATT3', size: 2_000 } },
        ],
      },
    }],
  }

  it('captures file attachments (not logos or invites) and classified links', async () => {
    const { gmailThreadItem } = await import('./gmail-rest')
    const item = await gmailThreadItem({ token: 'tok', threadId: 't9', fetchFn: async () => json(thread) })
    expect(item!.meta!.attachments).toEqual([{ name: 'Board pack.pdf', mimeType: 'application/pdf', size: 120_000, gmailMessageId: 'm9', attachmentId: 'ATT1' }])
    expect(item!.meta!.links!.map((l) => [l.provider, l.label])).toEqual([['google-doc', 'Agenda'], ['zoom', 'Join Zoom']])
  })

  it('downloads an attachment, finding it again by name when the id went stale', async () => {
    const { gmailAttachment } = await import('./gmail-rest')
    const urls: string[] = []
    const fetchFn = async (input: string | URL) => {
      const u = input.toString(); urls.push(u)
      if (u.endsWith('/attachments/OLD')) return new Response(JSON.stringify({ error: { message: 'Invalid attachment token' } }), { status: 400 })
      if (u.includes('format=full')) return json(thread.messages[0])
      return json({ size: 5, data: Buffer.from('%PDF-').toString('base64url') })
    }
    const bytes = await gmailAttachment({ token: 'tok', messageId: 'm9', attachmentId: 'OLD', name: 'Board pack.pdf', fetchFn })
    expect(Buffer.from(bytes).toString()).toBe('%PDF-')
    expect(urls.at(-1)).toContain('/messages/m9/attachments/ATT1')
    await expect(gmailAttachment({ token: 'tok', messageId: 'm9', attachmentId: 'ATT1', maxBytes: 2, fetchFn })).rejects.toThrow(/too large/)
  })
})
