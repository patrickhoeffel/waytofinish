import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { aiUsage, chatMessages, chatThreads, users, type ChatEvent } from '@weftotum/schema'
import { costMicros, HAIKU_LONG_PROMPT, tokensOf } from './pricing'
import { effortOf, fallbackOptions, modelFor, ROLE_DEFAULTS, thinkingOff } from './models'
import { AiBudgetExceeded, assertAiBudget, limitsFromEnv, metered, nextUtcMidnight, runWithAi, setAiDb, userAllowance, withAgent } from './usage'
import { CommitmentExtractor } from './extractor'
import { ChatAgent } from './chat'
import { ingestItem } from './index'

describe('pricing', () => {
  it('prices each token category per model, in micro-dollars', () => {
    // Opus 5.5: $4 in, $5 5m write, $8 1h write, $0.20 read, $20 out per million
    expect(costMicros('claude-opus-5-5', { input_tokens: 1_000_000 })).toBe(4_000_000)
    expect(costMicros('claude-opus-5-5', { output_tokens: 1000 })).toBe(20_000)
    expect(costMicros('claude-opus-5-5', { cache_read_input_tokens: 1_000_000 })).toBe(200_000)
    expect(costMicros('claude-opus-5-5', { cache_creation_input_tokens: 1_000_000 })).toBe(5_000_000)
    expect(costMicros('claude-opus-5-5', { cache_creation_input_tokens: 2_000_000, cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 } })).toBe(13_000_000)
    expect(costMicros('claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 1000 })).toBe(2000 + 10_000 + 100)
    expect(costMicros('claude-sonnet-5', { cache_read_input_tokens: 1_000_000 })).toBe(200_000)
    expect(costMicros('claude-haiku-4-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBe(6_000_000)
  })

  it('prices Claude Haiku 5.5 by prompt length, counting cache reads and writes in the prompt', () => {
    const short = { input_tokens: HAIKU_LONG_PROMPT, output_tokens: 1000 }
    expect(costMicros('claude-haiku-5-5', short)).toBe(Math.round(HAIKU_LONG_PROMPT * 0.1 + 1000 * 0.5))
    // One token over the threshold, partly from the cache: the whole request is priced at the higher tier
    const long = { input_tokens: 50_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 1, output_tokens: 1000 }
    expect(costMicros('claude-haiku-5-5', long)).toBe(Math.round(50_000 * 0.5 + 50_000 * 0.05 + 1 * 0.625 + 1000 * 2.5))
  })

  it('counts unknown models at Opus 5.5 rates and tolerates missing fields', () => {
    expect(costMicros('claude-something-new', { input_tokens: 1000 })).toBe(4000)
    expect(tokensOf({})).toEqual({ input: 0, write5m: 0, write1h: 0, read: 0, output: 0 })
  })
})

describe('models per role', () => {
  it('uses the defaults, MODEL_<ROLE> overrides, and the legacy extraction variable', () => {
    expect(modelFor('triage', {})).toBe('claude-haiku-5-5')
    expect(modelFor('extraction', {})).toBe('claude-sonnet-5-5')
    expect(modelFor('prep', {})).toBe('claude-sonnet-5-5')
    expect(modelFor('chat', {})).toBe('claude-opus-5-5')
    expect(modelFor('chat', { MODEL_CHAT: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5')
    expect(modelFor('extraction', { WEFTOTUM_EXTRACTION_MODEL: 'claude-opus-5-5' })).toBe('claude-opus-5-5')
    expect(modelFor('extraction', { WEFTOTUM_EXTRACTION_MODEL: 'claude-opus-5-5', MODEL_EXTRACTION: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5')
    expect(Object.keys(ROLE_DEFAULTS).sort()).toEqual(['chat', 'draft', 'extraction', 'followups', 'moderation', 'prep', 'triage'])
  })

  it('sends server-side fallback and effort only where the model accepts them', () => {
    expect(fallbackOptions('claude-haiku-5-5')).toEqual({})
    expect(fallbackOptions('claude-opus-5-5')).toEqual({ betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
    expect(effortOf('claude-haiku-4-5', 'triage')).toEqual({})
    expect(effortOf('claude-haiku-5-5', 'triage')).toEqual({ effort: 'low' })
    expect(thinkingOff('claude-haiku-5-5')).toEqual({ thinking: { type: 'disabled' } })
    expect(thinkingOff('claude-opus-5-5')).toEqual({})
  })
})

/** A stub of client.beta.messages that answers with a fixed usage block */
function stub(usage = { input_tokens: 1000, output_tokens: 100 }, o: { parsed?: unknown; text?: string[] } = {}) {
  const calls: any[] = []
  const client = {
    beta: {
      messages: {
        create: async (p: any) => { calls.push(p); return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }], usage } },
        parse: async (p: any) => { calls.push(p); return { stop_reason: 'end_turn', parsed_output: o.parsed ?? { commitments: [] }, usage } },
        stream: (p: any) => {
          calls.push(p)
          const listeners: ((d: string) => void)[] = []
          return {
            on(e: string, cb: (d: string) => void) { if (e === 'text') listeners.push(cb); return this },
            async finalMessage() {
              for (const d of o.text ?? ['ok']) listeners.forEach((l) => l(d))
              return { stop_reason: 'end_turn', content: [{ type: 'text', text: (o.text ?? ['ok']).join('') }], usage }
            },
          }
        },
      },
    },
  } as any
  return { client, calls }
}

describe('metering and limits', () => {
  let db: Db
  let close: () => Promise<void>
  let userId: string
  let superId: string
  const env = { ...process.env }
  const rows = () => db.select().from(aiUsage).orderBy(aiUsage.at)

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'u1', email: 'tester@example.test', role: 'user', displayName: 'Tess', timezone: 'UTC' }).returning()
    const [s] = await db.insert(users).values({ authUid: 's1', email: 'boss@example.test', role: 'superuser' }).returning()
    userId = u!.id; superId = s!.id
  })
  afterAll(() => close())
  beforeEach(async () => {
    await db.delete(aiUsage)
    await db.update(users).set({ aiDailyLimitMicros: null })
    for (const k of ['AI_DAILY_LIMIT_USD', 'AI_DAILY_LIMIT_SUPERUSER_USD', 'AI_DAILY_LIMIT_TOTAL_USD']) delete process.env[k]
  })
  afterEach(() => { setAiDb(null); process.env = { ...env } })

  it('records each call with the user and agent from the context, for create, parse and stream', async () => {
    const { client } = stub({ input_tokens: 1000, output_tokens: 100 })
    const c = metered(client)
    await runWithAi({ db, userId }, async () => {
      await withAgent('draft', () => c.beta.messages.create({ model: 'claude-opus-5-5', max_tokens: 10, messages: [] }))
      await withAgent('triage', () => c.beta.messages.parse({ model: 'claude-haiku-5-5', max_tokens: 10, messages: [] }))
      const s = withAgent('chat', () => c.beta.messages.stream({ model: 'claude-opus-5-5', max_tokens: 10, messages: [] }))
      await s.finalMessage()
      await s.finalMessage() // recorded once, however often it is awaited
    })
    const r = await rows()
    expect(r.map((x) => [x.agent, x.model, x.userId === userId])).toEqual([
      ['draft', 'claude-opus-5-5', true], ['triage', 'claude-haiku-5-5', true], ['chat', 'claude-opus-5-5', true],
    ])
    expect(r[0]).toMatchObject({ inputTokens: 1000, outputTokens: 100, costMicros: 1000 * 4 + 100 * 20 })
    expect(r[1]!.costMicros).toBe(Math.round(1000 * 0.1 + 100 * 0.5))
    // Wrapping twice does not double-count
    expect(metered(c)).toBe(c)
  })

  it('records calls outside any user as unattributed, and never lets a recording failure break the call', async () => {
    setAiDb(db)
    const c = metered(stub().client)
    await c.beta.messages.create({ model: 'claude-opus-5-5', max_tokens: 10, messages: [] })
    expect((await rows())[0]).toMatchObject({ userId: null, agent: 'unknown' })
    // A context whose database fails: the reply still comes back
    const broken = { insert: () => { throw new Error('db down') }, select: () => { throw new Error('db down') } } as unknown as Db
    const res = await runWithAi({ db: broken }, () => metered(stub().client).beta.messages.stream({ model: 'claude-opus-5-5', max_tokens: 1, messages: [] }).finalMessage())
    expect(res.stop_reason).toBe('end_turn')
  })

  it('refuses calls once the user has spent their allowance today; superusers are unlimited by default', async () => {
    process.env.AI_DAILY_LIMIT_USD = '0.01' // 10,000 micro-dollars
    await db.insert(aiUsage).values({ userId, agent: 'chat', model: 'claude-opus-5-5', costMicros: 10_000 })
    await expect(runWithAi({ db, userId }, () => assertAiBudget())).rejects.toBeInstanceOf(AiBudgetExceeded)
    const c = metered(stub().client)
    const err = await runWithAi({ db, userId }, () => c.beta.messages.parse({ model: 'claude-haiku-5-5', max_tokens: 1, messages: [] })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiBudgetExceeded)
    expect(err).toMatchObject({ code: 'ai_limit', scope: 'user', limitUsd: 0.01, resetsAt: nextUtcMidnight().toISOString() })
    // Yesterday's spend does not count
    await db.update(aiUsage).set({ at: new Date(Date.now() - 2 * 86_400_000) })
    await expect(runWithAi({ db, userId }, () => assertAiBudget())).resolves.toBeUndefined()
    // A superuser with no limit set is never refused
    await db.insert(aiUsage).values({ userId: superId, agent: 'chat', model: 'claude-opus-5-5', costMicros: 99_000_000 })
    await expect(runWithAi({ db, userId: superId }, () => assertAiBudget())).resolves.toBeUndefined()
    expect((await userAllowance(db, superId)).limitMicros).toBeNull()
  })

  it('a per-user limit beats the role default, and 0 turns AI off', async () => {
    await db.update(users).set({ aiDailyLimitMicros: 0 }).where(eq(users.id, superId))
    await expect(runWithAi({ db, userId: superId }, () => assertAiBudget())).rejects.toBeInstanceOf(AiBudgetExceeded)
    await db.update(users).set({ aiDailyLimitMicros: 50_000_000 }).where(eq(users.id, userId))
    expect(await userAllowance(db, userId)).toMatchObject({ limitMicros: 50_000_000, overrideMicros: 50_000_000, spentMicros: 0 })
    expect(limitsFromEnv({})).toEqual({ userMicros: 1_000_000, superuserMicros: null, totalMicros: null })
  })

  it('a total cap stops everyone', async () => {
    process.env.AI_DAILY_LIMIT_TOTAL_USD = '0.05'
    await db.insert(aiUsage).values({ userId: null, agent: 'unknown', model: 'claude-opus-5-5', costMicros: 50_000 })
    const err = await runWithAi({ db, userId: superId }, () => assertAiBudget()).catch((e: unknown) => e)
    expect(err).toMatchObject({ scope: 'global' })
  })

  it('ingest defers an item (not marked done) when the allowance is used up', async () => {
    process.env.AI_DAILY_LIMIT_USD = '0'
    const graph = new Graph(db, userId)
    const extractor = new CommitmentExtractor({ client: stub().client })
    const item = { serverId: null, source: 'gmail', externalId: 'thr-9:msg-1', observedAt: '2026-10-04T12:00:00Z', text: 'Can you send the deck?', meta: { threadKey: 'thr-9', subject: 'Deck', from: 'Dana <dana@example.test>' } }
    const r = await runWithAi({ db, userId }, () => ingestItem.run({ userId, user: { name: 'Tess', email: null, timezone: 'UTC' }, graph, extractor }, item))
    expect(r).toEqual({ status: 'deferred' })
    expect(await graph.hasIngested(null, 'thr-9:msg-1')).toBe(false)
    // With allowance again it goes through and is marked done
    process.env.AI_DAILY_LIMIT_USD = '5'
    const again = await runWithAi({ db, userId }, () => ingestItem.run({ userId, user: { name: 'Tess', email: null, timezone: 'UTC' }, graph, extractor }, item))
    expect(again).toMatchObject({ status: 'proposed' })
    expect(await graph.hasIngested(null, 'thr-9:msg-1')).toBe(true)
    expect((await rows()).at(-1)).toMatchObject({ agent: 'extraction', model: 'claude-sonnet-5-5', userId })
  })

  it('chat refuses before saving anything, and meters chat and moderation separately', async () => {
    const [t] = await db.insert(chatThreads).values({ userId }).returning()
    const events: ChatEvent[] = []
    const { client } = stub({ input_tokens: 2000, output_tokens: 200 }, { parsed: { allowed: true, category: 'none' }, text: ['Hello'] })
    process.env.AI_DAILY_LIMIT_USD = '0'
    const err = await new ChatAgent({ client }).turn({ db, userId, threadId: t!.id, content: 'hi', emit: (e) => { events.push(e) } }).catch((e: unknown) => e as any)
    expect(err).toBeInstanceOf(AiBudgetExceeded)
    expect(err.message).toBe("You've used today's AI allowance. It resets at midnight UTC.")
    expect(await db.select().from(chatMessages).where(eq(chatMessages.threadId, t!.id))).toHaveLength(0)
    expect(events).toHaveLength(0)

    process.env.AI_DAILY_LIMIT_USD = '5'
    await new ChatAgent({ client }).turn({ db, userId, threadId: t!.id, content: 'hi', emit: (e) => { events.push(e) } })
    const agents = (await rows()).map((r) => r.agent).sort()
    expect(agents).toEqual(['chat', 'moderation', 'moderation'])
  })
})
