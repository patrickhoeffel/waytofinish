import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { MemoryVault } from '@weftotum/mcp'
import { ChatAgent } from '@weftotum/agents'
import { aiUsage, users, type AdminUsageView, type ChatEvent, type MeUsage } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

const DAY = 86_400_000

describe('AI usage: cost meter, own usage, limits', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  let me: string
  let tester: string
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    // The chat agent with a stub model client, so the real metering and budget checks run
    const client = {
      beta: {
        messages: {
          parse: async () => ({ stop_reason: 'end_turn', parsed_output: { allowed: true, category: 'none' }, usage: { input_tokens: 100, output_tokens: 5 } }),
          stream: () => {
            const listeners: ((d: string) => void)[] = []
            return {
              on(e: string, cb: (d: string) => void) { if (e === 'text') listeners.push(cb); return this },
              async finalMessage() {
                listeners.forEach((l) => l('ok'))
                return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1000, output_tokens: 50 } }
              },
            }
          },
        },
      },
    } as any
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier(), superuserEmail: 'local@weftotum.local', chat: new ChatAgent({ client }) })
    me = ((await (await call('GET', '/api/me')).json()) as { id: string }).id
    const [t] = await db.insert(users).values({ authUid: 'tester', role: 'user', displayName: 'Sam' }).returning()
    tester = t!.id
    const now = Date.now()
    await db.insert(aiUsage).values([
      { userId: tester, agent: 'extraction', model: 'claude-haiku-5-5', costMicros: 120_000, at: new Date(now) },
      { userId: tester, agent: 'chat', model: 'claude-opus-5-5', costMicros: 300_000, at: new Date(now) },
      { userId: tester, agent: 'chat', model: 'claude-opus-5-5', costMicros: 1_000_000, at: new Date(now - 3 * DAY) },
      { userId: tester, agent: 'prep', model: 'claude-sonnet-5-5', costMicros: 2_000_000, at: new Date(now - 20 * DAY) },
      { userId: me, agent: 'draft', model: 'claude-opus-5-5', costMicros: 50_000, at: new Date(now) },
      { userId: null, agent: 'unknown', model: 'claude-opus-5-5', costMicros: 7_000, at: new Date(now) },
      // Outside 30 days: not counted
      { userId: tester, agent: 'chat', model: 'claude-opus-5-5', costMicros: 9_000_000, at: new Date(now - 45 * DAY) },
    ])
  })
  afterAll(() => close())

  it('the cost meter totals today, 7 and 30 days, per user, agent, model and day', async () => {
    const r = (await (await call('GET', '/api/admin/usage?days=30')).json()) as AdminUsageView
    expect(r.days).toBe(30)
    expect(r.daily).toHaveLength(30)
    expect(r.daily.at(-1)!.usd).toBeCloseTo(0.12 + 0.3 + 0.05 + 0.007)
    expect(r.totals).toMatchObject({ todayUsd: 0.477, d7Usd: 1.477, d30Usd: 3.477, calls: 6 })
    expect(r.unattributedUsd).toBe(0.007)
    const sam = r.users.find((u) => u.id === tester)!
    expect(sam).toMatchObject({ label: 'Sam', role: 'user', todayUsd: 0.42, d7Usd: 1.42, d30Usd: 3.42, calls: 4, limitUsd: 1, limitOverrideUsd: null })
    expect(sam.byAgent).toEqual([{ name: 'prep', usd: 2, calls: 1 }, { name: 'chat', usd: 1.3, calls: 2 }, { name: 'extraction', usd: 0.12, calls: 1 }])
    expect(sam.byModel.map((m) => m.name)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'])
    const self = r.users.find((u) => u.id === me)!
    expect(self).toMatchObject({ role: 'superuser', limitUsd: null, label: 'local user' })
    expect(r.defaults).toEqual({ userUsd: 1, superuserUsd: null, totalUsd: null })
  })

  it('a superuser sets a per-user limit (audited); null restores the default', async () => {
    expect((await call('PATCH', `/api/admin/users/${tester}`, { aiDailyLimitUsd: 2.5 })).status).toBe(200)
    let sam = ((await (await call('GET', '/api/admin/usage')).json()) as AdminUsageView).users.find((u) => u.id === tester)!
    expect(sam).toMatchObject({ limitUsd: 2.5, limitOverrideUsd: 2.5 })
    expect((await call('PATCH', `/api/admin/users/${tester}`, { aiDailyLimitUsd: -1 })).status).toBe(400)
    expect((await call('PATCH', `/api/admin/users/${tester}`, { aiDailyLimitUsd: null })).status).toBe(200)
    sam = ((await (await call('GET', '/api/admin/usage')).json()) as AdminUsageView).users.find((u) => u.id === tester)!
    expect(sam).toMatchObject({ limitUsd: 1, limitOverrideUsd: null })
  })

  it('you see your own spend today and your allowance', async () => {
    const u = (await (await call('GET', '/api/me/usage')).json()) as MeUsage
    expect(u.todayUsd).toBe(0.05)
    expect(u.limitUsd).toBeNull() // the local user is a superuser: no limit by default
    expect(Date.parse(u.resetsAt) - Date.now()).toBeLessThanOrEqual(DAY)
  })

  it('chat answers with the allowance message when you are out, and is metered when you are not', async () => {
    const t = (await (await call('POST', '/api/chat/threads', {})).json()) as { id: string }
    const events = async (res: Response): Promise<ChatEvent[]> => (await res.text()).split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as ChatEvent)
    await call('PATCH', `/api/admin/users/${me}`, { aiDailyLimitUsd: 0 })
    const out = await events(await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'hello' }))
    expect(out).toEqual([{ type: 'error', error: "You've used today's AI allowance. It resets at midnight UTC." }])
    await call('PATCH', `/api/admin/users/${me}`, { aiDailyLimitUsd: null })
    const before = (await db.select().from(aiUsage)).length
    const ok = await events(await call('POST', `/api/chat/threads/${t.id}/messages`, { content: 'hello' }))
    expect(ok.at(-1)).toMatchObject({ type: 'done' })
    const after = await db.select().from(aiUsage)
    expect(after.length - before).toBe(3) // input moderation, the reply, output moderation
    expect(after.filter((r) => r.userId === me).map((r) => r.agent)).toEqual(expect.arrayContaining(['chat', 'moderation']))
  })
})
