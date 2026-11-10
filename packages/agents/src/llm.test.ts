import { randomBytes } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { createDb, type Db } from '@weftotum/db'
import { aiUsage, llmKeys, users } from '@weftotum/schema'
import {
  GeminiProvider, Llm, LlmKeyStore, OpenAIProvider, XaiProvider, checkKey, compatUsage, keyMismatch, providerOf,
  setLlmKeyMaster, strictJsonSchema, type LlmProvider, type OpenAIClient,
} from './llm'
import { costOf, hasPrice } from './pricing'
import { AiBudgetExceeded, AiUnavailable, assertAiBudget, runWithAi, setAiDb } from './usage'
import { TriageClassifier, TriageModel } from './triage-classifier'

/** A stand-in Chat Completions client: answers from a script, records every request */
function compat(o: { content?: string; refusal?: string; finish?: string; usage?: object; chunks?: object[] } = {}) {
  const calls: any[] = []
  const client: OpenAIClient = {
    chat: {
      completions: {
        create: (async (p: any) => {
          calls.push(p)
          if (p.stream) return (async function* () { for (const c of o.chunks ?? []) yield c })()
          return { choices: [{ finish_reason: o.finish ?? 'stop', message: { content: o.content ?? null, refusal: o.refusal ?? null } }], usage: o.usage ?? { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }
        }) as any,
      },
    },
    models: { list: (async function* () { for (const id of ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-image-2', 'tts-1', 'whisper-1']) yield { id } }) as any },
  }
  return { client, calls }
}

const meter = () => { const seen: any[] = []; return { seen, fn: (u: any) => { seen.push(u) } } }
const Out = z.object({ items: z.array(z.object({ title: z.string(), due: z.string().nullable() })) })

describe('OpenAI-compatible providers', () => {
  it('ask for strict structured output and read it back, validated', async () => {
    const { client, calls } = compat({ content: JSON.stringify({ items: [{ title: 'Send the deck', due: null }] }), usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_tokens_details: { cached_tokens: 800 } } })
    const m = meter()
    const r = await new OpenAIProvider({ client }).structured({ model: 'gpt-6.1-sol', maxTokens: 500, effort: 'medium', meter: m.fn, system: { frozen: 'SYS', context: 'CTX' }, user: 'hi', schema: Out, schemaName: 'out' })
    expect(r).toEqual({ stop: 'end', data: { items: [{ title: 'Send the deck', due: null }] } })
    expect(calls[0]).toMatchObject({ model: 'gpt-6.1-sol', max_completion_tokens: 500, reasoning_effort: 'medium', messages: [{ role: 'system', content: 'SYS\n\nCTX' }, { role: 'user', content: 'hi' }] })
    expect(calls[0].response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'out', strict: true } })
    // Cached tokens come out of input
    expect(m.seen).toEqual([{ input: 200, cacheRead: 800, cacheWrite5m: 0, cacheWrite1h: 0, output: 50 }])
  })

  it('report refusals, truncation and output that does not fit the schema', async () => {
    const ask = { model: 'gpt-6-luna', maxTokens: 10, meter: () => {}, system: { frozen: 'x' }, user: 'x', schema: Out, schemaName: 'out' }
    expect(await new OpenAIProvider({ client: compat({ refusal: 'No.' }).client }).structured(ask)).toMatchObject({ stop: 'refusal', data: null, detail: 'No.' })
    expect(await new OpenAIProvider({ client: compat({ finish: 'length', content: '{"it' }).client }).structured(ask)).toMatchObject({ stop: 'max_tokens', data: null })
    expect(await new OpenAIProvider({ client: compat({ content: '{"items": [{"title": 3}]}' }).client }).structured(ask)).toMatchObject({ stop: 'end', data: null })
    expect(await new OpenAIProvider({ client: compat({ content: 'not json' }).client }).structured(ask)).toMatchObject({ stop: 'end', data: null })
  })

  it('map effort per provider and model', async () => {
    const effortOf = async (p: LlmProvider & { }, model: string, effort?: any, thinking?: any) => {
      const { client, calls } = compat({ content: 'hi' })
      await new (p as any)({ client }).text({ model, maxTokens: 10, effort, thinking, meter: () => {}, system: { frozen: 'x' }, user: 'x' })
      return calls[0].reasoning_effort
    }
    expect(await effortOf(OpenAIProvider as any, 'gpt-6-astra', 'max')).toBe('max')
    expect(await effortOf(OpenAIProvider as any, 'gpt-6-luna', 'low', 'off')).toBe('none')
    expect(await effortOf(OpenAIProvider as any, 'gpt-5.4', 'xhigh')).toBe('high')
    expect(await effortOf(OpenAIProvider as any, 'gpt-4.1', 'high')).toBeUndefined()
    expect(await effortOf(GeminiProvider as any, 'gemini-4-argon', 'xhigh')).toBe('high')
    expect(await effortOf(GeminiProvider as any, 'gemini-2.5-flash', 'low', 'off')).toBe('none')
    expect(await effortOf(XaiProvider as any, 'grok-4.7', 'max')).toBe('xhigh')
    expect(await effortOf(XaiProvider as any, 'grok-4.5', 'xhigh')).toBe('high')
    expect(await effortOf(XaiProvider as any, 'grok-4.3', 'high')).toBeUndefined()
    // Gemini takes max_tokens, OpenAI and xAI max_completion_tokens
    const g = compat({ content: 'hi' })
    await new GeminiProvider({ client: g.client }).text({ model: 'gemini-3.8-flash', maxTokens: 77, meter: () => {}, system: { frozen: 'x' }, user: 'x' })
    expect(g.calls[0]).toMatchObject({ max_tokens: 77 })
    expect(g.calls[0].max_completion_tokens).toBeUndefined()
  })

  it('stream a chat turn: text as it arrives, tool calls assembled from pieces, extra fields kept for the replay', async () => {
    const chunks = [
      { choices: [{ delta: { content: 'Let me ' } }] },
      { choices: [{ delta: { content: 'look.' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_tasks', arguments: '{"que' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"deck"}' }, extra_content: { google: { thought_signature: 'sig' } } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 640 } },
    ]
    const { client, calls } = compat({ chunks })
    const m = meter()
    const text: string[] = []
    const p = new GeminiProvider({ client })
    const r = await p.chat({ model: 'gemini-4-argon', maxTokens: 100, meter: m.fn, system: { frozen: 'x' }, tools: [{ name: 'list_tasks', description: 'd', parameters: { type: 'object', properties: {} } }], messages: [{ role: 'user', text: 'deck?' }], onText: (d) => text.push(d) })
    expect(text.join('')).toBe('Let me look.')
    expect(r.stop).toBe('tool_use')
    expect(r.calls).toEqual([{ id: 'call_1', name: 'list_tasks', input: { query: 'deck' } }])
    expect(calls[0]).toMatchObject({ stream: true, stream_options: { include_usage: true }, tools: [{ type: 'function', function: { name: 'list_tasks' } }] })
    // Gemini's thinking (in the total, not in completion_tokens) is billed as output
    expect(m.seen).toEqual([{ input: 500, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 140 }])

    // The next request replays the assistant turn exactly, signature included, then the tool result
    const next = compat({ chunks: [{ choices: [{ delta: { content: 'Found it.' }, finish_reason: 'stop' }] }] })
    await new GeminiProvider({ client: next.client }).chat({
      model: 'gemini-4-argon', maxTokens: 100, meter: () => {}, system: { frozen: 'x' }, tools: [], onText: () => {},
      messages: [{ role: 'user', text: 'deck?' }, r.assistant, { role: 'tool', results: [{ id: 'call_1', content: 'none', isError: true }] }],
    })
    const sent = next.calls[0].messages
    expect(sent[2]).toEqual({ role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_tasks', arguments: '{"query":"deck"}' }, extra_content: { google: { thought_signature: 'sig' } } }] })
    expect(sent[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'Error: none' })
  })

  it('a turn from another provider is rebuilt from its text and calls', async () => {
    const { client, calls } = compat({ chunks: [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }] })
    await new XaiProvider({ client }).chat({
      model: 'grok-4.7', maxTokens: 10, meter: () => {}, system: { frozen: 'x' }, tools: [], onText: () => {},
      messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: '', calls: [{ id: 'toolu_1', name: 'list_projects', input: {} }], native: { provider: 'anthropic', value: [] } }, { role: 'tool', results: [{ id: 'toolu_1', content: '[]' }] }],
    })
    expect(calls[0].messages[2]).toEqual({ role: 'assistant', content: null, tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'list_projects', arguments: '{}' } }] })
  })

  it('strict JSON Schema: every property required, nothing extra, no safe-integer bounds', () => {
    const s = strictJsonSchema(z.object({ a: z.string().nullable(), n: z.number().int(), o: z.object({ b: z.boolean() }) }))
    expect(s).toMatchObject({ type: 'object', required: ['a', 'n', 'o'], additionalProperties: false, properties: { o: { required: ['b'], additionalProperties: false } } })
    expect(JSON.stringify(s)).not.toContain('9007199254740991')
    expect(s.$schema).toBeUndefined()
  })

  it('a key check lists the text models a key can use', async () => {
    const { client } = compat()
    expect(await checkKey('openai', 'sk-x', { provider: new OpenAIProvider({ client }) })).toEqual({ ok: true, models: ['gpt-6-luna', 'gpt-6.1-sol'] })
    const denied = { listModels: async () => { throw Object.assign(new Error('401'), { status: 401 }) } } as unknown as LlmProvider
    expect(await checkKey('xai', 'xai-x', { provider: denied })).toEqual({ ok: false, error: "xAI (Grok) didn't accept this key." })
    // xAI says a wrong key is a bad request (400), with its reason quoted
    const wrong = { listModels: async () => { throw Object.assign(new Error('400 "Incorrect API key provided. You can obtain an API key from https://console.x.ai."'), { status: 400 }) } } as unknown as LlmProvider
    expect(await checkKey('xai', 'xai-x', { provider: wrong })).toEqual({ ok: false, error: "xAI (Grok) didn't accept this key: Incorrect API key provided. You can obtain an API key from https://console.x.ai." })
  })
})

describe('pricing and the catalog', () => {
  const u = (input: number, output = 0, cacheRead = 0) => ({ input, output, cacheRead, cacheWrite5m: 0, cacheWrite1h: 0 })
  it('prices every provider, with long-prompt tiers and dated changes', () => {
    expect(costOf('gpt-6.1-sol', u(100_000, 100_000))).toBe(100_000 * 2 + 100_000 * 10)
    expect(costOf('gpt-6.1-sol', u(300_000))).toBe(300_000 * 4) // past 272K the whole prompt pays the long rate
    expect(costOf('grok-4.7', u(1000, 1000, 1000))).toBe(2000 + 6000 + 500)
    expect(costOf('gemini-4-argon', u(1000, 1000), new Date('2026-11-30T12:00:00Z'))).toBe(2000 + 10_000)
    expect(costOf('gemini-4-argon', u(1000, 1000), new Date('2026-12-01T00:00:00Z'))).toBe(4000 + 20_000)
    expect(costOf('gemini-3.8-flash', u(1_000_000), new Date('2027-01-02T00:00:00Z'))).toBe(1_500_000)
    // A dated snapshot is priced as its model; an unknown model at its provider's best default
    expect(hasPrice('gpt-5.4-2026-03-05')).toBe(true)
    expect(costOf('grok-9', u(1000))).toBe(costOf('grok-4.7', u(1000)))
    expect(costOf('gpt-unknown', u(1000))).toBe(costOf('gpt-6-astra', u(1000)))
  })

  it('knows which provider a model and a key belong to', () => {
    expect([providerOf('claude-opus-5-5'), providerOf('gpt-6-luna'), providerOf('o4-mini'), providerOf('gemini-3.8-flash'), providerOf('grok-4.7'), providerOf('llama-9')])
      .toEqual(['anthropic', 'openai', 'openai', 'gemini', 'xai', null])
    expect(keyMismatch('openai', 'sk-ant-api03-x')).toBe('anthropic')
    expect(keyMismatch('anthropic', 'sk-ant-api03-x')).toBeNull()
    expect(keyMismatch('openai', 'sk-proj-x')).toBeNull()
    expect(keyMismatch('gemini', 'xai-123')).toBe('xai')
    expect(keyMismatch('xai', 'something-else')).toBeNull()
  })
})

describe('routing: the app’s key or the user’s own', () => {
  let db: Db
  let close: () => Promise<void>
  let userId: string
  const env = { ...process.env }
  const rows = () => db.select().from(aiUsage).orderBy(aiUsage.at)
  /** A provider that answers every call and records which model it was asked for */
  const fake = (id: any, models: string[]): LlmProvider => ({
    id,
    structured: async (r: any) => { models.push(r.model); await r.meter({ input: 1000, output: 100, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }); return { stop: 'end', data: { tags: [], items: [] } as any } },
    text: async (r: any) => { models.push(r.model); await r.meter({ input: 1000, output: 100, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 }); return { stop: 'end', text: 'hi' } },
    chat: async () => { throw new Error('unused') },
    listModels: async () => [],
  })
  const ask = { maxTokens: 10, system: { frozen: 'x' }, user: 'hi' }

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    const [u] = await db.insert(users).values({ authUid: 'u1', email: 'own@example.test', role: 'user', timezone: 'UTC' }).returning()
    userId = u!.id
    setLlmKeyMaster(randomBytes(32))
  })
  afterAll(() => { setLlmKeyMaster(null); return close() })
  beforeEach(async () => {
    await db.delete(aiUsage); await db.delete(llmKeys)
    await db.update(users).set({ llmProvider: null, llmDailyLimitMicros: null })
  })
  afterEach(() => { setAiDb(null); process.env = { ...env } })

  it('uses the user’s own key once they choose it: their models, metered as theirs, outside the app’s allowance', async () => {
    process.env.AI_DAILY_LIMIT_USD = '0' // the app's AI is off for this user
    const appModels: string[] = [], ownModels: string[] = []
    const keysSeen: string[] = []
    const llm = new Llm({ providers: { anthropic: fake('anthropic', appModels) }, ownProvider: (id, key) => { keysSeen.push(`${id}:${key}`); return fake(id, ownModels) } })
    const store = new LlmKeyStore(db, userId)

    // No own key yet: the app's key, refused by its allowance
    await expect(runWithAi({ db, userId }, () => llm.text('draft', ask))).rejects.toBeInstanceOf(AiBudgetExceeded)

    await store.save('openai', ' sk-proj-secret1234 ')
    expect(await store.list()).toMatchObject([{ provider: 'openai', last4: '1234', models: {} }])
    expect(JSON.stringify(await db.select().from(llmKeys))).not.toContain('secret') // sealed at rest
    expect(await store.use('gemini')).toBe(false) // no key for it
    expect(await store.use('openai')).toBe(true)
    await store.setModels('openai', { best: 'gpt-6.1-sol', fast: '  ' })

    await runWithAi({ db, userId }, async () => {
      await llm.text('draft', ask) // best tier: the user's choice
      await llm.text('triage', ask) // fast tier: the provider's default
    })
    expect(ownModels).toEqual(['gpt-6.1-sol', 'gpt-6-luna'])
    expect(keysSeen[0]).toBe('openai:sk-proj-secret1234')
    expect((await rows()).map((r) => [r.agent, r.provider, r.model, r.byok])).toEqual([['draft', 'openai', 'gpt-6.1-sol', true], ['triage', 'openai', 'gpt-6-luna', true]])
    // Own-key spend never counts against the app's allowance
    process.env.AI_DAILY_LIMIT_USD = '0.01'
    await db.update(aiUsage).set({ costMicros: 5_000_000 })
    await expect(runWithAi({ db, userId }, () => assertAiBudget())).resolves.toBeUndefined()
  })

  it('the cap the user sets on their key stops it; a pinned model always uses the app’s key', async () => {
    const appModels: string[] = [], ownModels: string[] = []
    const llm = new Llm({ providers: { anthropic: fake('anthropic', appModels) }, ownProvider: (id) => fake(id, ownModels) })
    const store = new LlmKeyStore(db, userId)
    await store.save('xai', 'xai-abcd')
    await store.use('xai')
    await db.update(users).set({ llmDailyLimitMicros: 1000 }).where(eq(users.id, userId))
    await runWithAi({ db, userId }, () => llm.text('chat', ask)) // 1000 × $2 + 100 × $6 per M = 2,600 micro-dollars
    const err = await runWithAi({ db, userId }, () => llm.text('chat', ask)).catch((e: unknown) => e)
    expect(err).toMatchObject({ scope: 'own_key', message: "You've reached the daily limit you set on your own AI key. It resets at midnight UTC." })
    await runWithAi({ db, userId }, () => llm.text('chat', { ...ask, model: 'claude-opus-5-5' }))
    expect([ownModels, appModels]).toEqual([['grok-4.7'], ['claude-opus-5-5']])
  })

  it('without any key, calls stop with AiUnavailable and triage files by rules alone', async () => {
    const llm = new Llm({ env: {} })
    const err = await runWithAi({ db, userId }, () => llm.text('draft', ask)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiUnavailable)
    expect((err as Error).message).toBe('AI is not set up. Add your own AI key in Settings › AI.')
    expect(await runWithAi({ db, userId }, () => new TriageModel({ llm }).available())).toBe(false)
    const run = await new TriageClassifier({ model: new TriageModel({ llm }) }).run(db, userId)
    expect(run.errors).toEqual([])
    // Removing the key in use goes back to the app's AI
    const store = new LlmKeyStore(db, userId)
    await store.save('gemini', 'AIza-x'); await store.use('gemini')
    expect(await store.remove('gemini')).toBe(true)
    expect(await store.active()).toBeNull()
  })

  it('a key sealed with another master key can’t be used, and says so', async () => {
    const store = new LlmKeyStore(db, userId)
    await store.save('anthropic', 'sk-ant-x'); await store.use('anthropic')
    setLlmKeyMaster(randomBytes(32))
    const err = await runWithAi({ db, userId }, () => new Llm({ env: {} }).text('draft', ask)).catch((e: unknown) => e)
    expect((err as Error).message).toBe("Your Anthropic (Claude) key can't be used. Add it again in Settings › AI, or switch back to the app's AI.")
  })

  it('usage of Chat Completions counts cached and hidden thinking tokens right', () => {
    expect(compatUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })).toEqual({ input: 10, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 5 })
    expect(compatUsage(null)).toBeNull()
  })
})
