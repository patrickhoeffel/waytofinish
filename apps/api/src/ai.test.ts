import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { MemoryVault } from '@weftotum/mcp'
import { Llm, setLlmKeyMaster } from '@weftotum/agents'
import { AiSettingsView, auditEvents, llmKeys } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/ai: the app’s AI or your own key', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const checked: string[] = []
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))
  const view = async (r: Response | Promise<Response>) => AiSettingsView.parse(await (await r).json())

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    setLlmKeyMaster(randomBytes(32))
    app = createApp({
      db, vault: new MemoryVault(), verifier: new LocalVerifier(),
      llm: new Llm({ env: {} }),
      // Stands in for the provider: keys ending "bad" are refused
      checkLlmKey: async (id, key) => { checked.push(id); return key.endsWith('bad') ? { ok: false, error: 'Refused.' } : { ok: true, models: ['gpt-6-luna', 'gpt-6.1-sol'] } },
    })
  })
  afterAll(() => { setLlmKeyMaster(null); return close() })

  it('lists the providers, with no key and the app’s AI not set up', async () => {
    const v = await view(call('GET', '/api/ai'))
    expect(v).toMatchObject({ active: null, canStoreKeys: true, app: { available: false }, own: { todayUsd: 0, limitUsd: null } })
    expect(v.providers.map((p) => [p.id, p.key])).toEqual([['anthropic', null], ['openai', null], ['gemini', null], ['xai', null]])
    expect(v.providers[1]!.defaults).toEqual({ fast: 'gpt-6-luna', standard: 'gpt-6.1-sol', best: 'gpt-6-astra' })
  })

  it('checks a key with its provider before keeping it; the first key saved is used', async () => {
    expect(await (await call('PUT', '/api/ai/keys/openai', { key: 'sk-ant-api03-wrongplace' })).json()).toEqual({ error: 'That key looks like it’s from Anthropic (Claude), not OpenAI (GPT).' })
    const refused = await call('PUT', '/api/ai/keys/openai', { key: 'sk-proj-xxxxbad' })
    expect([refused.status, await refused.json()]).toEqual([400, { error: 'Refused.' }])
    const ok = await call('PUT', '/api/ai/keys/openai', { key: 'sk-proj-secret-9876' })
    expect(ok.status).toBe(200)
    const body = await ok.json() as AiSettingsView & { models: string[] }
    expect(body.models).toEqual(['gpt-6-luna', 'gpt-6.1-sol'])
    expect(body.active).toBe('openai')
    expect(body.providers[1]!.key).toMatchObject({ last4: '9876', models: {} })
    // The key never comes back, and is sealed at rest
    expect(JSON.stringify(await (await call('GET', '/api/ai')).json())).not.toContain('secret')
    expect(JSON.stringify(await db.select().from(llmKeys))).not.toContain('secret')
    expect(checked).toEqual(['openai', 'openai'])
  })

  it('chooses models (only that provider’s), the key in use, and a daily cap', async () => {
    expect((await call('PATCH', '/api/ai/keys/openai', { best: 'claude-opus-5-5' })).status).toBe(400)
    const v = await view(call('PATCH', '/api/ai/keys/openai', { best: 'gpt-6.1-sol' }))
    expect(v.providers[1]!.key!.models).toEqual({ best: 'gpt-6.1-sol' })
    expect((await call('PATCH', '/api/ai', { active: 'xai' })).status).toBe(400) // no xAI key
    expect((await view(call('PATCH', '/api/ai', { dailyLimitUsd: 2.5 }))).own.limitUsd).toBe(2.5)
    expect((await view(call('PATCH', '/api/ai', { active: null }))).active).toBeNull()
    expect((await view(call('PATCH', '/api/ai', { active: 'openai' }))).active).toBe('openai')
    expect((await call('POST', '/api/ai/keys/openai/check')).status).toBe(200)
  })

  it('removing the key in use goes back to the app’s AI, and every change is audited', async () => {
    const v = await view(call('DELETE', '/api/ai/keys/openai'))
    expect([v.active, v.providers[1]!.key]).toEqual([null, null])
    expect((await call('DELETE', '/api/ai/keys/openai')).status).toBe(404)
    expect((await call('PUT', '/api/ai/keys/mistral', { key: 'abcdefghijk' })).status).toBe(404)
    const events = (await db.select().from(auditEvents)).map((e) => e.event).filter((e) => e.startsWith('ai.'))
    expect(events).toEqual(['ai.key.saved', 'ai.key.models', 'ai.settings.updated', 'ai.settings.updated', 'ai.settings.updated', 'ai.key.removed'])
  })
})
