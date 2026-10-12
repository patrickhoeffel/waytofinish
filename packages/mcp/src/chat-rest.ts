import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { chatType, linksOf, snippetOf, type FetchedItem } from './adapters'
import { asGoogleAccount } from './google'

/**
 * Temporary Google Chat ingestion through the regular Chat REST API, used while the Cloud project is
 * not yet in Google's Workspace Developer Preview Program (which gates the Chat MCP server). Uses the
 * read-only scopes already granted (chat.spaces.readonly, chat.messages.readonly) and produces the
 * same items as the MCP adapter. Remove once the project is enrolled.
 *
 * With user authentication the Chat API often omits sender display names, so senders may appear as
 * a user resource name (users/123...) rather than a person's name.
 */
const BASE = 'https://chat.googleapis.com/v1'

type Space = { name: string; displayName?: string; spaceType?: string; lastActiveTime?: string }
type Message = { name: string; text?: string; createTime?: string; sender?: { name?: string; displayName?: string }; thread?: { name?: string } }

async function get<T>(fetchFn: FetchLike, token: string, url: string): Promise<T> {
  const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}` } })
  if (!res.ok) {
    let msg = `${res.status}`
    try { msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? msg } catch { /* not json */ }
    throw new Error(`Chat API ${res.status}: ${msg}`)
  }
  return (await res.json()) as T
}

export async function chatViaRest(o: { token: string; since: Date | null; max: number; account?: string; fetchFn?: FetchLike }): Promise<FetchedItem[]> {
  const fetchFn = o.fetchFn ?? fetch
  const sinceIso = (o.since ?? new Date(Date.now() - 2 * 86_400_000)).toISOString()
  const su = new URL(`${BASE}/spaces`)
  su.searchParams.set('pageSize', '100')
  const { spaces = [] } = await get<{ spaces?: Space[] }>(fetchFn, o.token, su.toString())
  const active = spaces.filter((s) => !s.lastActiveTime || s.lastActiveTime >= sinceIso)

  const items: FetchedItem[] = []
  for (const space of active) {
    if (items.length >= o.max) break
    if (!/^spaces\/[\w-]+$/.test(space.name)) continue
    const mu = new URL(`${BASE}/${space.name}/messages`)
    mu.searchParams.set('pageSize', String(Math.min(50, o.max - items.length)))
    mu.searchParams.set('filter', `createTime > "${sinceIso}"`)
    mu.searchParams.set('orderBy', 'createTime desc')
    const { messages = [] } = await get<{ messages?: Message[] }>(fetchFn, o.token, mu.toString())
    const where = space.spaceType === 'DIRECT_MESSAGE' ? 'Direct message' : `Space: ${space.displayName || space.name}`
    const spaceId = space.name.split('/')[1]
    for (const m of messages) {
      const text = m.text?.trim()
      if (!text) continue
      items.push({
        externalId: m.name,
        ...(spaceId ? { externalUrl: asGoogleAccount(`https://chat.google.com/room/${spaceId}`, o.account)! } : {}),
        observedAt: m.createTime ? new Date(m.createTime).toISOString() : new Date().toISOString(),
        text: `${where}\nFrom: ${m.sender?.displayName ?? m.sender?.name ?? 'unknown'}\nSent: ${m.createTime ?? ''}\n\n${text}`,
        raw: { conversationId: space.name, threadId: m.thread?.name ?? null, via: 'chat-api' },
        meta: { threadKey: m.name, from: m.sender?.displayName ?? m.sender?.name ?? 'unknown', conversation: where, snippet: snippetOf(text), channel: { id: space.name, name: space.displayName || null, type: chatType(space.spaceType) }, fromEmail: null, dm: chatType(space.spaceType) === 'dm', links: linksOf([{ text }]) },
      })
    }
  }
  return items
}
