import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { MemoryVault } from '@weftotum/mcp'
import { chatMemories, type ChatEvent } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/chat', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const turns: string[] = []
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))
  /** Reads an SSE response into its events */
  const events = async (res: Response): Promise<ChatEvent[]> =>
    (await res.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as ChatEvent)

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({
      db, vault: new MemoryVault(), verifier: new LocalVerifier(),
      chatLimit: { max: 3, windowMs: 60_000 },
      chat: {
        turn: async (i) => {
          turns.push(i.content)
          await i.emit({ type: 'start', userMessageId: '00000000-0000-4000-8000-000000000001', blocked: false })
          await i.emit({ type: 'text', text: 'Hel' })
          await i.emit({ type: 'text', text: 'lo' })
          await i.emit({ type: 'done', messageId: '00000000-0000-4000-8000-000000000002', title: 'T' })
          return { userMessageId: 'u', assistantMessageId: 'a', blocked: false }
        },
      },
    })
  })
  afterAll(() => close())

  it('creates threads, streams replies as SSE, and enforces the length and rate limits', async () => {
    const t = (await (await call('POST', '/api/chat/threads', {})).json()) as { id: string; title: string }
    expect(t.title).toBe('New chat')
    expect(((await (await call('GET', '/api/chat/threads')).json()) as unknown[]).length).toBe(1)

    const res = await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'Hi there' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const ev = await events(res)
    expect(ev.map((e) => e.type)).toEqual(['start', 'text', 'text', 'done'])
    expect(ev.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('Hello')

    // Too long or empty: refused before the agent, and not counted against the rate limit
    expect((await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'x'.repeat(4001) })).status).toBe(400)
    expect((await call('POST', `/api/chat/threads/${t.id}/messages`, { content: '   ' })).status).toBe(400)
    expect((await call('POST', '/api/chat/threads/00000000-0000-4000-8000-000000000009/messages', { content: 'hi' })).status).toBe(404)
    expect((await call('POST', '/api/chat/threads/not-a-uuid/messages', { content: 'hi' })).status).toBe(404)
    expect(turns).toEqual(['Hi there'])

    await events(await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'two' }))
    await events(await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'three' }))
    const limited = await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'four' })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBeTruthy()
    expect(((await limited.json()) as { error: string }).error).toContain('try again')
    expect(turns).toEqual(['Hi there', 'two', 'three'])
  })

  it('lists, deletes one, and forgets every memory', async () => {
    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    const [a] = await db.insert(chatMemories).values([{ userId: me.id, content: 'Prefers mornings' }, { userId: me.id, content: 'Works with Dana' }]).returning()
    expect(((await (await call('GET', '/api/chat/memories')).json()) as unknown[]).length).toBe(2)
    expect((await call('DELETE', `/api/chat/memories/${a!.id}`)).status).toBe(200)
    expect((await call('DELETE', `/api/chat/memories/${a!.id}`)).status).toBe(404)
    expect(await (await call('DELETE', '/api/chat/memories')).json()).toEqual({ ok: true, deleted: 1 })
    expect(await (await call('GET', '/api/chat/memories')).json()).toEqual([])
  })

  it('reads and deletes a thread', async () => {
    const t = (await (await call('POST', '/api/chat/threads', { title: 'Planning' })).json()) as { id: string; title: string }
    expect(t.title).toBe('Planning')
    expect(await (await call('GET', `/api/chat/threads/${t.id}/messages`)).json()).toEqual([])
    expect((await call('DELETE', `/api/chat/threads/${t.id}`)).status).toBe(200)
    expect((await call('GET', `/api/chat/threads/${t.id}/messages`)).status).toBe(404)
  })
})
