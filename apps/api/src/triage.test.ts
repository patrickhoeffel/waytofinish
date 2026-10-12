import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault } from '@weftotum/mcp'
import { TriageClassifier } from '@weftotum/agents'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/triage', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier(), triage: new TriageClassifier() })
  })
  afterAll(() => close())

  it('lists default tags, protects built-ins, manages custom tags', async () => {
    const tags = (await (await call('GET', '/api/triage/tags')).json()) as { id: string; name: string; builtin: boolean }[]
    expect(tags.map((t) => t.name)).toContain('Work')
    const work = tags.find((t) => t.name === 'Work')!
    expect((await call('DELETE', `/api/triage/tags/${work.id}`)).status).toBe(409)
    const created = (await (await call('POST', '/api/triage/tags', { name: 'Board' })).json()) as { id: string }
    expect((await call('PATCH', `/api/triage/tags/${created.id}`, { color: '#abc' })).status).toBe(200)
    expect((await call('DELETE', `/api/triage/tags/${created.id}`)).status).toBe(200)
  })

  it('runs the classifier and lets the user set sender tier and message importance', async () => {
    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    const graph = new Graph(db, me.id)
    const msg = await graph.upsertMessage({ serverId: null, source: 'gmail', threadKey: 't1', externalId: 't1', observedAt: '2026-10-07T16:00:00Z', subject: 'Deals', from: 'Shop <noreply@shop.test>', snippet: 'Sale' })
    const run = (await (await call('POST', '/api/triage/run')).json()) as { classified: number; byRule: number }
    expect(run).toMatchObject({ classified: 1, byRule: 1 })

    const senders = (await (await call('GET', '/api/triage/senders')).json()) as { id: string; email: string; tier: string; unreviewed: boolean }[]
    const shop = senders.find((s) => s.email === 'noreply@shop.test')!
    expect(shop).toMatchObject({ tier: 'ignore', unreviewed: true })
    expect((await call('PATCH', `/api/triage/senders/${shop.id}`, { tier: 'important' })).status).toBe(200)
    const after = (await (await call('GET', '/api/triage/senders')).json()) as { id: string; tier: string; tierSource: string; unreviewed: boolean }[]
    expect(after.find((s) => s.id === shop.id)).toMatchObject({ tier: 'important', tierSource: 'user', unreviewed: false })

    expect((await call('PATCH', `/api/triage/messages/${msg}`, { importance: 'sometimes' })).status).toBe(200)
    const tags = (await (await call('GET', '/api/triage/tags')).json()) as { id: string; name: string }[]
    expect((await call('PUT', `/api/triage/messages/${msg}/tags`, { tagIds: [tags.find((t) => t.name === 'Finance')!.id] })).status).toBe(200)
    expect((await call('PATCH', `/api/triage/senders/00000000-0000-4000-8000-000000000000`, { tier: 'ignore' })).status).toBe(404)
    expect((await call('PATCH', `/api/triage/senders/${shop.id}`, { tier: 'bogus' })).status).toBe(400)
  })
})
