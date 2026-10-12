import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { zValidator } from '@hono/zod-validator'
import { and, asc, desc, eq } from 'drizzle-orm'
import { ChatAgent, AiBudgetExceeded } from '@weftotum/agents'
import { CHAT_MAX_CHARS, CreateChatThread, chatMemories, chatMessages, chatThreads, type ChatEvent, type ChatMemoryView, type ChatMessageView, type ChatThreadView } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** Messages per user per window; in memory, so per API instance (enough to stop runaway loops and abuse) */
const DEFAULT_LIMIT = { max: 40, windowMs: 60 * 60_000 }

export function chatRoutes(deps: Deps) {
  const limit = deps.chatLimit ?? DEFAULT_LIMIT
  const sent = new Map<string, number[]>()
  /** Counts this message if it fits; returns seconds to wait when it does not */
  const take = (userId: string): number | null => {
    const now = Date.now()
    const recent = (sent.get(userId) ?? []).filter((t) => now - t < limit.windowMs)
    if (recent.length >= limit.max) return Math.ceil((recent[0]! + limit.windowMs - now) / 1000)
    recent.push(now)
    sent.set(userId, recent)
    return null
  }
  let agent: Pick<ChatAgent, 'turn'> | undefined
  const chat = () => (agent ??= deps.chat ?? new ChatAgent())

  const thread = async (userId: string, id: string) =>
    (await deps.db.select().from(chatThreads).where(and(eq(chatThreads.id, id), eq(chatThreads.userId, userId))).limit(1))[0] ?? null
  const threadView = (t: typeof chatThreads.$inferSelect): ChatThreadView => ({ id: t.id, title: t.title, updatedAt: t.updatedAt.toISOString() })
  const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)

  return new Hono<AppEnv>()
    .get('/threads', async (c) => {
      const rows = await deps.db.select().from(chatThreads).where(eq(chatThreads.userId, c.get('user').id)).orderBy(desc(chatThreads.updatedAt)).limit(30)
      return c.json(rows.map(threadView))
    })
    .post('/threads', zValidator('json', CreateChatThread), async (c) => {
      const title = c.req.valid('json').title
      const [t] = await deps.db.insert(chatThreads).values({ userId: c.get('user').id, ...(title ? { title } : {}) }).returning()
      return c.json(threadView(t!), 201)
    })
    .delete('/threads/:id', async (c) => {
      if (!isUuid(c.req.param('id'))) return c.json({ error: 'not found' }, 404)
      const gone = await deps.db.delete(chatThreads).where(and(eq(chatThreads.id, c.req.param('id')), eq(chatThreads.userId, c.get('user').id))).returning()
      if (!gone.length) return c.json({ error: 'not found' }, 404)
      return c.json({ ok: true as const })
    })
    .get('/threads/:id/messages', async (c) => {
      if (!isUuid(c.req.param('id'))) return c.json({ error: 'not found' }, 404)
      const t = await thread(c.get('user').id, c.req.param('id'))
      if (!t) return c.json({ error: 'not found' }, 404)
      const rows = await deps.db.select().from(chatMessages).where(eq(chatMessages.threadId, t.id)).orderBy(asc(chatMessages.createdAt))
      const view: ChatMessageView[] = rows.map((m) => ({ id: m.id, role: m.role, content: m.content, blocked: m.blocked, createdAt: m.createdAt.toISOString() }))
      return c.json(view)
    })
    /** Sends a message; the reply streams back as Server-Sent Events (see ChatEvent) */
    .post('/threads/:id/messages', async (c) => {
      const user = c.get('user')
      const id = c.req.param('id')
      const body = (await c.req.json().catch(() => null)) as { content?: unknown } | null
      const content = typeof body?.content === 'string' ? body.content.trim() : ''
      if (!content) return c.json({ error: 'Type a message first.' }, 400)
      if (content.length > CHAT_MAX_CHARS) return c.json({ error: `Messages are limited to ${CHAT_MAX_CHARS} characters.` }, 400)
      if (!isUuid(id) || !(await thread(user.id, id))) return c.json({ error: 'not found' }, 404)
      const wait = take(user.id)
      if (wait !== null) {
        c.header('Retry-After', String(wait))
        const minutes = Math.max(1, Math.ceil(wait / 60))
        return c.json({ error: `You've sent a lot of messages in the last hour. Please try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.` }, 429)
      }
      const abort = new AbortController()
      return streamSSE(c, async (stream) => {
        stream.onAbort(() => abort.abort())
        const emit = async (e: ChatEvent) => { if (!abort.signal.aborted) await stream.writeSSE({ event: e.type, data: JSON.stringify(e) }) }
        try {
          await chat().turn({
            db: deps.db, userId: user.id, threadId: id, content, signal: abort.signal, emit,
            audit: (event, detail) => deps.audit(user.id, 'agent:chat', event, id, detail),
          })
        } catch (err) {
          if (err instanceof AiBudgetExceeded) { await emit({ type: 'error', error: err.message }); return }
          await emit({ type: 'error', error: 'The assistant is unavailable right now. Please try again in a moment.' })
          console.error('chat turn failed', err instanceof Error ? err.message : err)
        }
      })
    })
    .get('/memories', async (c) => {
      const rows = await deps.db.select().from(chatMemories).where(eq(chatMemories.userId, c.get('user').id)).orderBy(desc(chatMemories.createdAt))
      const view: ChatMemoryView[] = rows.map((m) => ({ id: m.id, content: m.content, createdAt: m.createdAt.toISOString() }))
      return c.json(view)
    })
    .delete('/memories/:id', async (c) => {
      if (!isUuid(c.req.param('id'))) return c.json({ error: 'not found' }, 404)
      const gone = await deps.db.delete(chatMemories).where(and(eq(chatMemories.id, c.req.param('id')), eq(chatMemories.userId, c.get('user').id))).returning()
      if (!gone.length) return c.json({ error: 'not found' }, 404)
      return c.json({ ok: true as const })
    })
    .delete('/memories', async (c) => {
      const gone = await deps.db.delete(chatMemories).where(eq(chatMemories.userId, c.get('user').id)).returning()
      await deps.audit(c.get('user').id, 'user', 'chat.memories.cleared', undefined, { count: gone.length })
      return c.json({ ok: true as const, deleted: gone.length })
    })
}
