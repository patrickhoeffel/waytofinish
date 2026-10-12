import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { bodyText } from './gmail-rest'

/**
 * Live conversations for the workspace column, and replies the user writes there.
 *
 * Read and send go through the products' REST APIs for now, because Google's Gmail and Chat MCP
 * servers are gated behind the Developer Preview Program. Gmail's MCP server also has no send tool
 * (only create_draft). Once enrolled, history can move to get_thread / list_messages and Chat replies
 * to send_message; Gmail sending stays REST unless Google adds a send tool.
 *
 * These are user actions, not agent actions: they run only when the user presses Send.
 */
/** system: a bounce or other delivery notice; undelivered: my reply that bounced */
export type Entry = { id: string; from: string; at: string; body: string; mine: boolean; system?: boolean; undelivered?: boolean }

class ApiError extends Error {}
async function call<T>(fetchFn: FetchLike, token: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetchFn(url, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> | undefined) } })
  if (!res.ok) {
    let msg = `${res.status}`
    try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? msg } catch { /* not json */ }
    throw new ApiError(`${new URL(url).host} ${res.status}: ${msg}`)
  }
  return (await res.json()) as T
}

// ---------------- Gmail ----------------

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
type Header = { name: string; value: string }
type RawMessage = { id: string; internalDate?: string; snippet?: string; payload?: { headers?: Header[]; mimeType?: string; body?: { data?: string }; parts?: unknown[] } }

const header = (m: RawMessage, name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? ''
const emailOf = (addr: string) => (addr.match(/<([^>]+)>/)?.[1] ?? addr).trim().toLowerCase()

/**
 * Drops the quoted history most mail clients append, so the workspace shows each message once.
 * The "On <date>, <name> wrote:" attribution is often hard-wrapped over two or three lines.
 */
export function stripQuoted(body: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const cut = lines.findIndex((l, i) =>
    (/^On\s.+/.test(l) && [1, 2, 3].some((k) => /wrote:\s*$/.test(lines.slice(i, i + k).join(' ')))) ||
    (/^>/.test(l) && lines.slice(i).every((x) => /^>|^\s*$/.test(x))) ||
    /^-{2,}\s*Original Message\s*-{2,}/i.test(l) ||
    /^_{5,}\s*$/.test(l) && /^From:/i.test(lines[i + 1] ?? ''))
  return unwrap((cut > 0 ? lines.slice(0, cut) : lines).join('\n').trim())
}

/**
 * Plain-text mail is hard-wrapped at ~72 columns. Rejoin wrapped lines inside a paragraph so the text
 * reflows in a narrow column, leaving lists, quotes and short lines (signatures, addresses) alone.
 */
export function unwrap(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split('\n')
      if (lines.length < 2) return para
      const structured = lines.some((l) => /^\s*([-*•>]|\d+[.)])\s/.test(l))
      const wrapped = lines.slice(0, -1).every((l) => l.trim().length >= 45)
      return structured || !wrapped ? para : lines.map((l) => l.trim()).join(' ')
    })
    .join('\n\n')
}

/** Bounce robots: never a reply target. */
const BOUNCER = /^(mailer-daemon|postmaster|mail-daemon)@/i
/** Notification-only senders: replies are usually discarded or bounced. */
const NO_REPLY_ADDR = /(^|[._-])(no-?reply|do-?not-?reply|donotreply|noreply|notifications?|alerts?-?noreply)([._-]|@)/i
const NO_REPLY_TEXT = /(do not reply|don't reply|notification-only|not monitored|cannot accept (incoming )?(e-?mail|replies)|does not accept (incoming )?(e-?mail|replies)|replies to this (e-?mail|message) (will not|won't|are not))/i

export const isBouncer = (addr: string) => BOUNCER.test(emailOf(addr))
const bounceText = /(message (was )?not delivered|delivery (status notification|has failed|failed)|undeliverable|couldn't be delivered|could not be delivered|address not found)/i

export async function gmailConversation(o: { token: string; threadId: string; account: string; fetchFn?: FetchLike }) {
  const fetchFn = o.fetchFn ?? fetch
  const t = await call<{ messages?: RawMessage[] }>(fetchFn, o.token, `${GMAIL}/threads/${encodeURIComponent(o.threadId)}?format=full`)
  const msgs = t.messages ?? []
  const me = o.account.toLowerCase()
  const isMine = (m: RawMessage) => emailOf(header(m, 'from')) === me
  const isBounce = (m: RawMessage) => isBouncer(header(m, 'from')) || (/^auto-replied|auto-generated/i.test(header(m, 'auto-submitted')) && bounceText.test(header(m, 'subject')))
  const bodies = msgs.map((m) => stripQuoted(bodyText(m.payload as never) || m.snippet || ''))

  // A reply of mine that is followed by a bounce did not arrive
  const undelivered = new Set<string>()
  msgs.forEach((m, i) => {
    if (!isBounce(m)) return
    for (let j = i - 1; j >= 0; j--) if (isMine(msgs[j]!)) { undelivered.add(msgs[j]!.id); break }
  })

  const entries: Entry[] = msgs.map((m, i) => ({
    id: m.id,
    from: header(m, 'from'),
    at: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : header(m, 'date'),
    body: bodies[i]!,
    mine: isMine(m),
    ...(isBounce(m) ? { system: true } : {}),
    ...(undelivered.has(m.id) ? { undelivered: true } : {}),
  }))

  // Reply to the latest real message: skip bounces, so a failed send never makes the bounce robot
  // the next recipient. If that message is mine, the reply goes to whoever I wrote to.
  const realIdx = msgs.map((m, i) => (isBounce(m) ? -1 : i)).filter((i) => i >= 0)
  const lastIdx = realIdx.at(-1)
  const last = lastIdx === undefined ? undefined : msgs[lastIdx]
  const lastMine = last ? isMine(last) : false
  const replyTo = last ? (lastMine ? header(last, 'to') : header(last, 'reply-to') || header(last, 'from')) : ''

  // The person or system we would reply to, and whether they say they read replies
  const theirs = msgs.filter((m) => !isMine(m) && !isBounce(m))
  const lastTheirs = theirs.at(-1)
  const lastTheirsIdx = lastTheirs ? msgs.indexOf(lastTheirs) : -1
  let warning: string | null = null
  if (replyTo && (NO_REPLY_ADDR.test(emailOf(replyTo)) || (lastTheirsIdx >= 0 && NO_REPLY_TEXT.test(bodies[lastTheirsIdx]!)))) {
    warning = 'This sender says it does not accept replies. Use the contact options in their message instead.'
  }
  const lastMineIdx = msgs.map((m, i) => (isMine(m) ? i : -1)).filter((i) => i >= 0).at(-1)
  if (lastMineIdx !== undefined && undelivered.has(msgs[lastMineIdx]!.id)) {
    warning = `Your last reply was not delivered to ${header(msgs[lastMineIdx]!, 'to') || 'the recipient'}. Their mail server refused it, so another reply is likely to bounce too.`
  }

  return {
    subject: msgs[0] ? header(msgs[0], 'subject') : '',
    entries,
    warning,
    reply: last && replyTo && !isBouncer(replyTo)
      ? {
          to: replyTo,
          subject: header(last, 'subject') || (msgs[0] ? header(msgs[0], 'subject') : ''),
          inReplyTo: header(last, 'message-id'),
          references: [header(last, 'references'), header(last, 'message-id')].filter(Boolean).join(' '),
        }
      : null,
  }
}

const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`)
const strip = (v: string) => v.replace(/[\r\n]+/g, ' ').trim()

/** RFC 2822 reply, threaded by In-Reply-To / References. Header values are stripped of line breaks. */
export function buildReplyMime(o: { from: string; to: string; subject: string; inReplyTo?: string; references?: string; body: string }): string {
  const subject = /^re:/i.test(o.subject.trim()) ? o.subject.trim() : `Re: ${o.subject.trim()}`
  const body = Buffer.from(o.body.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')
  return [
    `From: ${strip(o.from)}`,
    `To: ${strip(o.to)}`,
    `Subject: ${encodeHeader(strip(subject))}`,
    o.inReplyTo ? `In-Reply-To: ${strip(o.inReplyTo)}` : null,
    o.references ? `References: ${strip(o.references)}` : null,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].filter((l) => l !== null).join('\r\n')
}

export async function sendGmailReply(o: { token: string; threadId: string; account: string; body: string; fetchFn?: FetchLike }) {
  const fetchFn = o.fetchFn ?? fetch
  const conv = await gmailConversation({ token: o.token, threadId: o.threadId, account: o.account, fetchFn })
  if (!conv.reply) throw new Error('nothing to reply to in this thread')
  if (isBouncer(conv.reply.to)) throw new Error('refusing to reply to a mail delivery robot')
  const raw = Buffer.from(buildReplyMime({ from: o.account, ...conv.reply, body: o.body }), 'utf8').toString('base64url')
  const sent = await call<{ id: string }>(fetchFn, o.token, `${GMAIL}/messages/send`, { method: 'POST', body: JSON.stringify({ raw, threadId: o.threadId }) })
  return { id: sent.id, to: conv.reply.to }
}

// ---------------- Google Chat ----------------

const CHAT = 'https://chat.googleapis.com/v1'
type ChatMessage = { name: string; text?: string; createTime?: string; sender?: { name?: string; displayName?: string }; thread?: { name?: string } }

const spaceOf = (messageName: string) => {
  const m = messageName.match(/^(spaces\/[\w-]+)\/messages\/[\w.-]+$/)
  if (!m) throw new Error('not a Chat message name')
  return m[1]!
}

export async function chatConversation(o: { token: string; messageName: string; fetchFn?: FetchLike }) {
  const fetchFn = o.fetchFn ?? fetch
  const space = spaceOf(o.messageName)
  const [info, msg] = await Promise.all([
    call<{ displayName?: string; spaceType?: string }>(fetchFn, o.token, `${CHAT}/${space}`),
    call<ChatMessage>(fetchFn, o.token, `${CHAT}/${o.messageName}`),
  ])
  // Named spaces: the message's thread. DMs and group chats: the recent conversation.
  const threaded = info.spaceType === 'SPACE' && msg.thread?.name
  const u = new URL(`${CHAT}/${space}/messages`)
  u.searchParams.set('pageSize', '30')
  u.searchParams.set('orderBy', 'createTime desc')
  if (threaded) u.searchParams.set('filter', `thread.name = ${msg.thread!.name}`)
  const { messages = [] } = await call<{ messages?: ChatMessage[] }>(fetchFn, o.token, u.toString())
  const entries: Entry[] = messages
    .reverse()
    .filter((m) => m.text?.trim())
    .map((m) => ({ id: m.name, from: m.sender?.displayName ?? m.sender?.name ?? 'unknown', at: m.createTime ?? '', body: m.text!.trim(), mine: false }))
  const title = info.spaceType === 'DIRECT_MESSAGE' ? 'Direct message' : info.displayName || space
  return { space, thread: threaded ? msg.thread!.name! : null, title, entries }
}

export async function sendChatReply(o: { token: string; messageName: string; body: string; fetchFn?: FetchLike }) {
  const fetchFn = o.fetchFn ?? fetch
  const conv = await chatConversation({ token: o.token, messageName: o.messageName, fetchFn })
  const u = new URL(`${CHAT}/${conv.space}/messages`)
  if (conv.thread) u.searchParams.set('messageReplyOption', 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD')
  const sent = await call<{ name: string }>(fetchFn, o.token, u.toString(), {
    method: 'POST',
    body: JSON.stringify({ text: o.body, ...(conv.thread ? { thread: { name: conv.thread } } : {}) }),
  })
  return { id: sent.name, to: conv.title }
}
