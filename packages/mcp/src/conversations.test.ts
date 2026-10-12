import { describe, expect, it } from 'vitest'
import { buildReplyMime, chatConversation, gmailConversation, sendChatReply, sendGmailReply, stripQuoted } from './conversations'

const enc = (s: string) => Buffer.from(s).toString('base64url')
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })
const msg = (id: string, from: string, to: string, body: string, extra: { name: string; value: string }[] = []) => ({
  id, internalDate: '1791000000000',
  payload: { mimeType: 'text/plain', body: { data: enc(body) }, headers: [{ name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: 'Board deck' }, { name: 'Message-ID', value: `<${id}@mail>` }, ...extra] },
})

describe('Gmail conversation', () => {
  const thread = { messages: [
    msg('a', 'Dana <dana@x.test>', 'pat@x.test', 'Can you send the deck by Friday?'),
    msg('b', 'Pat <pat@x.test>', 'Dana <dana@x.test>', 'Yes.\n\nOn Mon, Dana wrote:\n> Can you send the deck by Friday?', [{ name: 'References', value: '<a@mail>' }]),
  ] }

  it('marks my messages, strips quoted history, and replies to the other person', async () => {
    const c = await gmailConversation({ token: 't', threadId: 'T', account: 'pat@x.test', fetchFn: async () => json(thread) })
    expect(c.entries.map((e) => [e.mine, e.body])).toEqual([[false, 'Can you send the deck by Friday?'], [true, 'Yes.']])
    expect(c.reply).toEqual({ to: 'Dana <dana@x.test>', subject: 'Board deck', inReplyTo: '<b@mail>', references: '<a@mail> <b@mail>' })
  })

  it('sends a threaded reply', async () => {
    let sent: any
    const fetchFn = async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith('/messages/send')) { sent = JSON.parse(String(init!.body)); return json({ id: 'new' }) }
      return json({ messages: [msg('a', 'Dana <dana@x.test>', 'pat@x.test', 'Deck?')] })
    }
    const r = await sendGmailReply({ token: 't', threadId: 'T', account: 'pat@x.test', body: 'Sending it now.', fetchFn })
    expect(r).toEqual({ id: 'new', to: 'Dana <dana@x.test>' })
    expect(sent.threadId).toBe('T')
    const mime = Buffer.from(sent.raw, 'base64url').toString('utf8')
    expect(mime).toContain('To: Dana <dana@x.test>')
    expect(mime).toContain('Subject: Re: Board deck')
    expect(mime).toContain('In-Reply-To: <a@mail>')
    expect(Buffer.from(mime.split('\r\n\r\n')[1]!, 'base64').toString('utf8')).toBe('Sending it now.')
  })

  it('never makes the bounce robot the next recipient, and marks the bounced reply', async () => {
    const bounced = { messages: [
      msg('a', 'Chase Fraud Alert <Chase@fraudalert.chase.com>', 'pat@x.test', 'Please confirm this transaction.'),
      msg('b', 'Pat <pat@x.test>', 'Chase@fraudalert.chase.com', 'Yes, I recognize it.'),
      msg('c', 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', 'pat@x.test', "** Message not delivered ** Your message couldn't be delivered to Chase@fraudalert.chase.com. 550 5.7.1 relaying denied"),
    ] }
    const c = await gmailConversation({ token: 't', threadId: 'T', account: 'pat@x.test', fetchFn: async () => json(bounced) })
    expect(c.reply?.to).toBe('Chase@fraudalert.chase.com')
    expect(c.entries.map((e) => [e.id, !!e.undelivered, !!e.system])).toEqual([['a', false, false], ['b', true, false], ['c', false, true]])
    expect(c.warning).toMatch(/was not delivered to Chase@fraudalert\.chase\.com/)
  })

  it('warns when the sender is notification-only', async () => {
    const t1 = { messages: [msg('a', 'Google Pay <googlepay-noreply@google.com>', 'pat@x.test', 'Card added.')] }
    expect((await gmailConversation({ token: 't', threadId: 'T', account: 'pat@x.test', fetchFn: async () => json(t1) })).warning).toMatch(/does not accept replies/)
    const t2 = { messages: [msg('a', 'Bank <alerts@bank.test>', 'pat@x.test', 'This mailbox is not monitored. Please do not reply to this message.')] }
    expect((await gmailConversation({ token: 't', threadId: 'T', account: 'pat@x.test', fetchFn: async () => json(t2) })).warning).toMatch(/does not accept replies/)
    const t3 = { messages: [msg('a', 'Dana <dana@x.test>', 'pat@x.test', 'Deck by Friday?')] }
    expect((await gmailConversation({ token: 't', threadId: 'T', account: 'pat@x.test', fetchFn: async () => json(t3) })).warning).toBeNull()
  })

  it('refuses to send to a mail delivery robot', async () => {
    const only = { messages: [msg('c', 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', 'pat@x.test', 'Message not delivered')] }
    await expect(sendGmailReply({ token: 't', threadId: 'T', account: 'pat@x.test', body: 'hi', fetchFn: async () => json(only) })).rejects.toThrow(/nothing to reply to|delivery robot/)
  })

  it('cannot be tricked into extra headers', () => {
    const mime = buildReplyMime({ from: 'pat@x.test', to: 'dana@x.test\r\nBcc: evil@x.test', subject: 'Hi', body: 'x' })
    expect(mime).not.toMatch(/\r\nBcc:/)
  })

  it('strips a wrapped attribution line and reflows hard-wrapped paragraphs', () => {
    const body = 'There are also some legal terms and conditions I would like to discuss,\nlike term duration and termination, but aligning on the broader engagement\nstructure is the most important point.\n\nJeff\n\nOn Wed, Sep 16, 2026 at 2:43 PM Joseph Lee <joseph@x.test>\nwrote:\n> earlier'
    expect(stripQuoted(body)).toBe('There are also some legal terms and conditions I would like to discuss, like term duration and termination, but aligning on the broader engagement structure is the most important point.\n\nJeff')
  })

  it('leaves lists and short lines alone', () => {
    expect(stripQuoted('Agenda:\n- pricing\n- terms')).toBe('Agenda:\n- pricing\n- terms')
    expect(stripQuoted('Jeff Williams\nFair Warning LLC\n555-1212')).toBe('Jeff Williams\nFair Warning LLC\n555-1212')
  })

  it('keeps the message when nothing looks quoted', () => {
    expect(stripQuoted('Line one\n> a quote mid-message\nLine three')).toBe('Line one\n> a quote mid-message\nLine three')
  })
})

describe('Chat conversation', () => {
  const routes = (calls: { url: string; body?: any }[]) => async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url))
    calls.push({ url: u.toString(), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    if (u.pathname === '/v1/spaces/AAA') return json({ displayName: 'Launch', spaceType: 'SPACE' })
    if (u.pathname === '/v1/spaces/AAA/messages/1') return json({ name: 'spaces/AAA/messages/1', thread: { name: 'spaces/AAA/threads/T' } })
    if (init?.method === 'POST') return json({ name: 'spaces/AAA/messages/2' })
    return json({ messages: [{ name: 'spaces/AAA/messages/1', text: 'I will draft the brief', createTime: '2026-10-04T09:00:00Z', sender: { displayName: 'Sam' } }] })
  }

  it('shows the thread and replies into it', async () => {
    const calls: { url: string; body?: any }[] = []
    const c = await chatConversation({ token: 't', messageName: 'spaces/AAA/messages/1', fetchFn: routes(calls) })
    expect(c).toMatchObject({ title: 'Launch', thread: 'spaces/AAA/threads/T', entries: [{ from: 'Sam', body: 'I will draft the brief' }] })
    expect(new URL(calls.find((x) => x.url.includes('/messages?'))!.url).searchParams.get('filter')).toBe('thread.name = spaces/AAA/threads/T')
    await sendChatReply({ token: 't', messageName: 'spaces/AAA/messages/1', body: 'Thanks Sam', fetchFn: routes(calls) })
    const post = calls.at(-1)!
    expect(post.body).toEqual({ text: 'Thanks Sam', thread: { name: 'spaces/AAA/threads/T' } })
    expect(post.url).toContain('messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD')
  })

  it('refuses a malformed message name', async () => {
    await expect(chatConversation({ token: 't', messageName: '../../users/me', fetchFn: routes([]) })).rejects.toThrow(/not a Chat message/)
  })
})
