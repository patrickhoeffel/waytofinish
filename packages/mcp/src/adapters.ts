import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { asGoogleAccount } from './google'
import { extractLinks, type FoundLink } from './links'

/**
 * Turns "what's new on this connector" into plain-text items the extractor can read. One adapter per
 * catalog slug, written against the tools of that product's official MCP server:
 *   Gmail (gmailmcp.googleapis.com):  search_threads, get_thread
 *   Chat  (chatmcp.googleapis.com):   search_conversations, list_messages
 */
export type FetchedItem = {
  externalId: string
  externalUrl?: string
  observedAt: string
  text: string
  raw?: unknown
  /** What the workspace shows and groups by. `threadKey` identifies the conversation across updates. */
  meta?: {
    threadKey: string
    subject?: string
    from?: string
    conversation?: string
    snippet?: string
    channel?: { id: string; name: string | null; type: 'space' | 'group' | 'dm' }
    /** Triage rule inputs: Gmail labels of the newest message, bulk-mail headers, sender address, chat DM */
    labels?: string[]
    bulk?: boolean
    fromEmail?: string | null
    dm?: boolean
    /** File attachments across the thread (inline images under 20 KB and calendar .ics files left out) */
    attachments?: FetchedAttachment[]
    /** Links across the thread's bodies, normalised and classified */
    links?: FoundLink[]
  }
}
export type FetchedAttachment = { name: string; mimeType: string | null; size: number | null; gmailMessageId: string; attachmentId: string }

/** Small inline images (logos, signatures, spacers) and invite .ics files are not materials. */
export function keepAttachment(a: { name: string; mimeType?: string | null; size?: number | null; inline?: boolean }): boolean {
  const name = a.name.trim(), mime = (a.mimeType ?? '').toLowerCase()
  if (!name) return false
  if (/\.ics$/i.test(name) || mime === 'text/calendar' || mime === 'application/ics') return false
  if (mime.startsWith('image/') && (a.size ?? 0) < 20 * 1024) return false
  return true
}

/** Links of several message bodies, de-duplicated by URL (first occurrence wins). */
export function linksOf(bodies: { text?: string | null; html?: string | null }[]): FoundLink[] {
  const seen = new Map<string, FoundLink>()
  for (const b of bodies) for (const l of extractLinks(b)) if (!seen.has(l.url)) seen.set(l.url, l)
  return [...seen.values()]
}
export type Adapter = (client: Pick<Client, 'callTool'>, o: { since: Date | null; max: number; account?: string }) => Promise<FetchedItem[]>

export async function callJson<T>(client: Pick<Client, 'callTool'>, name: string, args: Record<string, unknown>): Promise<T> {
  const r = await client.callTool({ name, arguments: args })
  const texts = Array.isArray(r.content) ? r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])) : []
  if (r.isError) throw new Error(`${name} failed: ${texts.join(' ') || 'unknown error'}`)
  if (r.structuredContent) return r.structuredContent as T
  if (!texts[0]) throw new Error(`${name} returned no content`)
  return JSON.parse(texts[0]) as T
}

/** The bare address in "Name <a@b>" or "a@b", lower-cased. */
export const addressOf = (s: string | undefined | null): string | null => {
  const m = (s ?? '').match(/<([^>]+@[^>]+)>/) ?? (s ?? '').match(/([^\s<>"]+@[^\s<>"]+)/)
  return m ? m[1]!.toLowerCase() : null
}

/** First 280 characters on one line, for list previews. */
export const snippetOf = (t: string | undefined) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, 280)

const toIso = (d: string | undefined) => {
  const t = d ? Date.parse(d) : NaN
  return Number.isNaN(t) ? new Date().toISOString() : new Date(t).toISOString()
}

// ---- Gmail ----

type GmailMessage = {
  id: string
  snippet?: string
  subject?: string
  sender?: string
  toRecipients?: string[]
  ccRecipients?: string[]
  date?: string
  plaintextBody?: string
  htmlBody?: string
  labelIds?: string[]
  attachments?: { id?: string; attachmentId?: string; mimeType?: string; filename?: string; size?: number }[]
}
type GmailThread = { id: string; messages?: GmailMessage[] }

/** Most recent messages of a thread a model needs to see; older ones are summarised by count. */
const THREAD_TAIL = 8

export function renderThread(t: GmailThread): string {
  const msgs = t.messages ?? []
  const shown = msgs.slice(-THREAD_TAIL)
  const head = msgs.length > shown.length ? [`(${msgs.length - shown.length} earlier messages in this thread not shown)`, ''] : []
  const body = shown.map((m) =>
    [
      `From: ${m.sender ?? ''}`,
      `To: ${(m.toRecipients ?? []).join(', ')}`,
      m.ccRecipients?.length ? `Cc: ${m.ccRecipients.join(', ')}` : null,
      `Date: ${m.date ?? ''}`,
      `Subject: ${m.subject ?? ''}`,
      '',
      (m.plaintextBody ?? m.snippet ?? '').trim(),
    ]
      .filter((l) => l !== null)
      .join('\n'),
  )
  return [...head, ...body].join('\n\n---\n\n')
}

const gmail: Adapter = async (client, { since, max, account }) => {
  // First sync looks back two days; later ones pick up from the last (Gmail accepts epoch seconds).
  // Promotions and social rarely hold commitments and cost model calls, so they are skipped.
  const window = since ? `after:${Math.floor(since.getTime() / 1000) - 60}` : 'newer_than:2d'
  const { threads = [] } = await callJson<{ threads?: GmailThread[] }>(client, 'search_threads', {
    query: `${window} -category:promotions -category:social`,
    pageSize: Math.min(max, 50),
  })
  const items: FetchedItem[] = []
  for (const summary of threads) {
    const thread = await callJson<GmailThread>(client, 'get_thread', { threadId: summary.id, messageFormat: 'FULL_CONTENT' })
    const last = thread.messages?.at(-1)
    if (!last) continue
    items.push({
      // Keyed by thread *and* its newest message, so a new reply re-reads the thread once
      externalId: `${thread.id}:${last.id}`,
      externalUrl: `https://mail.google.com/mail/${account ? `?authuser=${encodeURIComponent(account)}` : ''}#all/${thread.id}`,
      observedAt: toIso(last.date),
      text: renderThread(thread),
      raw: { threadId: thread.id, messageIds: thread.messages?.map((m) => m.id), labels: last.labelIds ?? [] },
      meta: {
        threadKey: thread.id, subject: last.subject ?? thread.messages?.[0]?.subject ?? '', from: last.sender ?? '', snippet: snippetOf(last.plaintextBody ?? last.snippet), labels: last.labelIds ?? [], bulk: false, fromEmail: addressOf(last.sender),
        attachments: (thread.messages ?? []).flatMap((m) => (m.attachments ?? []).flatMap((a) => {
          const attachmentId = a.attachmentId ?? a.id
          return attachmentId && a.filename && keepAttachment({ name: a.filename, mimeType: a.mimeType ?? null, size: a.size ?? null })
            ? [{ name: a.filename, mimeType: a.mimeType ?? null, size: a.size ?? null, gmailMessageId: m.id, attachmentId }]
            : []
        })),
        links: linksOf((thread.messages ?? []).map((m) => ({ text: m.plaintextBody ?? null, html: m.htmlBody ?? null }))),
      },
    })
  }
  return items
}

// ---- Google Chat ----

type Conversation = { conversationId: string; displayName?: string; conversationType?: string; lastActiveTimestamp?: string }
type ChatMessage = {
  messageId: string
  threadId?: string
  plaintextBody?: string
  sender?: { displayName?: string; email?: string }
  createTime?: string
}

/** Chat space types across the MCP server (NAMED_SPACE) and the REST API (SPACE). */
export const chatType = (t: string | undefined): 'space' | 'group' | 'dm' => (t === 'DIRECT_MESSAGE' ? 'dm' : t === 'GROUP_CHAT' ? 'group' : 'space')

const googleChat: Adapter = async (client, { since, max, account }) => {
  const sinceIso = (since ?? new Date(Date.now() - 2 * 86_400_000)).toISOString()
  const { conversations = [] } = await callJson<{ conversations?: Conversation[] }>(client, 'search_conversations', { pageSize: 100 })
  const active = conversations.filter((c) => !c.lastActiveTimestamp || c.lastActiveTimestamp >= sinceIso)
  const items: FetchedItem[] = []
  for (const conv of active) {
    if (items.length >= max) break
    const { messages = [] } = await callJson<{ messages?: ChatMessage[] }>(client, 'list_messages', {
      conversationId: conv.conversationId,
      startTime: sinceIso,
      pageSize: Math.min(50, max - items.length),
    })
    const where = conv.conversationType === 'DIRECT_MESSAGE' ? `Direct message${conv.displayName ? ` with ${conv.displayName}` : ''}` : `Space: ${conv.displayName ?? conv.conversationId}`
    const spaceId = conv.conversationId.split('/')[1]
    for (const m of messages) {
      const text = m.plaintextBody?.trim()
      if (!text) continue
      const who = m.sender?.displayName ? `${m.sender.displayName}${m.sender.email ? ` <${m.sender.email}>` : ''}` : (m.sender?.email ?? 'unknown')
      items.push({
        externalId: m.messageId,
        ...(spaceId ? { externalUrl: asGoogleAccount(`https://chat.google.com/room/${spaceId}`, account)! } : {}),
        observedAt: toIso(m.createTime),
        text: `${where}\nFrom: ${who}\nSent: ${m.createTime ?? ''}\n\n${text}`,
        raw: { conversationId: conv.conversationId, threadId: m.threadId ?? null },
        meta: { threadKey: m.messageId, from: who, conversation: where, snippet: snippetOf(text), channel: { id: conv.conversationId, name: conv.displayName || null, type: chatType(conv.conversationType) }, fromEmail: m.sender?.email?.toLowerCase() ?? null, dm: chatType(conv.conversationType) === 'dm', links: linksOf([{ text }]) },
      })
    }
  }
  return items
}

export const ADAPTERS: Record<string, Adapter> = { gmail, 'google-chat': googleChat }
