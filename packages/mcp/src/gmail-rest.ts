import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { addressOf, renderThread, snippetOf, type FetchedItem } from './adapters'

/**
 * Temporary Gmail ingestion through the regular Gmail REST API, used while the Cloud project is not
 * yet enrolled in Google's Workspace Developer Preview Program (which gates the Gmail MCP server).
 * Same scope (gmail.readonly), same access token, same output as the MCP adapter, so the rest of the
 * pipeline cannot tell the difference. Read-only: it only lists and reads threads.
 *
 * Remove once the project is enrolled and GMAIL_INGEST=auto has been seen using MCP.
 */
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'

type Header = { name: string; value: string }
type Part = { mimeType?: string; filename?: string; body?: { data?: string }; parts?: Part[]; headers?: Header[] }
type RawMessage = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part }

/**
 * Google's Workspace MCP servers refuse projects outside the Developer Preview Program. Gmail says
 * "...enrolled in the Google Workspace Developer Preview Program"; Chat says "Chat MCP access is not
 * enabled for this project".
 */
export const isPreviewGated = (err: unknown) =>
  err instanceof Error && /Developer Preview Program|MCP access is not enabled for this project/i.test(err.message)

async function get<T>(fetchFn: FetchLike, token: string, url: string): Promise<T> {
  const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) {
    let msg = `${res.status}`
    try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? msg } catch { /* not json */ }
    throw new Error(`Gmail API ${res.status}: ${msg}`)
  }
  return (await res.json()) as T
}

const b64 = (data: string) => Buffer.from(data, 'base64url').toString('utf8')

function findPart(p: Part, mime: string): Part | undefined {
  if (p.mimeType === mime && p.body?.data && !p.filename) return p
  for (const c of p.parts ?? []) {
    const hit = findPart(c, mime)
    if (hit) return hit
  }
  return undefined
}

/** Enough HTML-to-text for the extractor: drop style/script, keep line breaks, decode common entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function bodyText(payload: Part | undefined): string {
  if (!payload) return ''
  const plain = findPart(payload, 'text/plain')
  if (plain?.body?.data) return b64(plain.body.data).trim()
  const html = findPart(payload, 'text/html')
  if (html?.body?.data) return htmlToText(b64(html.body.data))
  return payload.body?.data ? b64(payload.body.data).trim() : ''
}

const split = (v: string) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])

function toMcpShape(m: RawMessage) {
  const h = (name: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? ''
  const date = m.internalDate ? new Date(Number(m.internalDate)).toISOString() : h('date')
  return {
    id: m.id,
    sender: h('from'),
    toRecipients: split(h('to')),
    ccRecipients: split(h('cc')),
    subject: h('subject'),
    date,
    plaintextBody: bodyText(m.payload) || m.snippet || '',
    labelIds: m.labelIds ?? [],
  }
}

/** Same query, keys and rendering as the MCP Gmail adapter. */
export async function gmailViaRest(o: { token: string; since: Date | null; max: number; account?: string; fetchFn?: FetchLike }): Promise<FetchedItem[]> {
  const fetchFn = o.fetchFn ?? fetch
  const window = o.since ? `after:${Math.floor(o.since.getTime() / 1000) - 60}` : 'newer_than:2d'
  const u = new URL(`${BASE}/threads`)
  u.searchParams.set('q', `${window} -category:promotions -category:social`)
  u.searchParams.set('maxResults', String(Math.min(Math.max(o.max, 1), 50)))
  const { threads = [] } = await get<{ threads?: { id: string }[] }>(fetchFn, o.token, u.toString())

  const items: FetchedItem[] = []
  for (const { id } of threads) {
    const item = await gmailThreadItem({ token: o.token, threadId: id, ...(o.account ? { account: o.account } : {}), fetchFn })
    if (item) items.push(item)
  }
  return items
}

/** One Gmail thread as an ingestion item (the same shape the sync produces). */
export async function gmailThreadItem(o: { token: string; threadId: string; account?: string; fetchFn?: FetchLike }): Promise<FetchedItem | null> {
  const fetchFn = o.fetchFn ?? fetch
  const t = await get<{ id: string; messages?: RawMessage[] }>(fetchFn, o.token, `${BASE}/threads/${encodeURIComponent(o.threadId)}?format=full`)
  const messages = (t.messages ?? []).map(toMcpShape)
  const last = messages.at(-1)
  if (!last) return null
  // Bulk-mail markers on the newest message: an unsubscribe header or a bulk/list precedence
  const lastRaw = t.messages?.at(-1)
  const hdr = (n: string) => lastRaw?.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? ''
  const bulk = !!hdr('list-unsubscribe') || /^(bulk|list|junk)$/i.test(hdr('precedence').trim())
  return {
    externalId: `${t.id}:${last.id}`,
    externalUrl: `https://mail.google.com/mail/${o.account ? `?authuser=${encodeURIComponent(o.account)}` : ''}#all/${t.id}`,
    observedAt: last.date || new Date().toISOString(),
    text: renderThread({ id: t.id, messages }),
    raw: { threadId: t.id, messageIds: messages.map((m) => m.id), labels: last.labelIds, via: 'gmail-api' },
    meta: { threadKey: t.id, subject: last.subject || messages[0]?.subject || '', from: last.sender, snippet: snippetOf(last.plaintextBody), labels: last.labelIds, bulk, fromEmail: addressOf(last.sender) },
  }
}

export type MailHit = { threadId: string; subject: string; from: string; date: string; snippet: string; messages: number }

/**
 * Searches one Gmail account with Gmail's own query syntax (words, from:, subject:, before:/after:),
 * across all mail, not only what Weftotum has synced. Metadata only, so it is quick.
 */
export async function searchGmail(o: { token: string; query: string; max?: number; fetchFn?: FetchLike }): Promise<MailHit[]> {
  const fetchFn = o.fetchFn ?? fetch
  const u = new URL(`${BASE}/threads`)
  u.searchParams.set('q', o.query)
  u.searchParams.set('maxResults', String(Math.min(o.max ?? 10, 25)))
  const { threads = [] } = await get<{ threads?: { id: string; snippet?: string }[] }>(fetchFn, o.token, u.toString())
  return Promise.all(threads.map(async (th) => {
    const m = new URL(`${BASE}/threads/${encodeURIComponent(th.id)}`)
    m.searchParams.set('format', 'metadata')
    for (const h of ['Subject', 'From', 'Date']) m.searchParams.append('metadataHeaders', h)
    const t = await get<{ messages?: RawMessage[] }>(fetchFn, o.token, m.toString())
    const msgs = t.messages ?? []
    const first = msgs[0], last = msgs.at(-1)
    const h = (x: RawMessage | undefined, n: string) => x?.payload?.headers?.find((y) => y.name.toLowerCase() === n)?.value ?? ''
    return {
      threadId: th.id,
      subject: h(first, 'subject') || '(no subject)',
      from: h(last, 'from'),
      date: last?.internalDate ? new Date(Number(last.internalDate)).toISOString() : h(last, 'date'),
      snippet: (th.snippet ?? last?.snippet ?? '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
      messages: msgs.length,
    }
  }))
}
