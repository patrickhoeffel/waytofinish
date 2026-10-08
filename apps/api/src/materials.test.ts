import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault, saveGoogleTokens } from '@weftotum/mcp'
import { TriageClassifier } from '@weftotum/agents'
import { mcpServers } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'
import { contentDisposition, safeMime } from './routes/workspace'

const enc = (s: string) => Buffer.from(s).toString('base64url')
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })

describe('/api/workspace materials', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  let graph: Graph
  let serverId: string
  let messageId: string
  const vault = new MemoryVault()
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }))

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault, verifier: new LocalVerifier(), triage: new TriageClassifier() })
    const me = (await (await call('GET', '/api/me')).json()) as { id: string }
    graph = new Graph(db, me.id)
    const [s] = await db.insert(mcpServers).values({ userId: me.id, label: 'pat@x.test', catalogSlug: 'gmail', transport: 'streamable_http', endpoint: 'x', status: 'connected' }).returning()
    serverId = s!.id
    await saveGoogleTokens(vault, me.id, serverId, { access_token: 'tok', refresh_token: 'r', expires_at: Date.now() + 3_600_000, scope: 'gmail.readonly', email: 'pat@x.test' })
    // Arrived before the inventory existed: no documents yet
    messageId = await graph.upsertMessage({ serverId, source: 'gmail', threadKey: 'T1', externalId: 'T1:m1', observedAt: new Date(Date.now() - 86_400_000).toISOString(), subject: 'Board pack', from: 'Cyndy <cyndy@hhlm.test>', snippet: 'attached' })
  })
  afterEach(() => vi.unstubAllGlobals())
  afterAll(() => close())

  it('backfills documents for recent Gmail messages', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const u = input.toString(); urls.push(u)
      return json({ id: 'T1', messages: [{ id: 'm1', threadId: 'T1', internalDate: String(Date.now() - 86_400_000), payload: {
        mimeType: 'multipart/mixed', headers: [{ name: 'From', value: 'Cyndy <cyndy@hhlm.test>' }, { name: 'Subject', value: 'Board pack' }],
        parts: [
          { mimeType: 'text/plain', body: { data: enc('Agenda: https://docs.google.com/document/d/AG/edit') } },
          { mimeType: 'application/pdf', filename: 'Pack "Q1".pdf', body: { attachmentId: 'A1', size: 9 } },
        ],
      } }] })
    })
    const r = (await (await call('POST', '/api/workspace/inventory/backfill')).json()) as { messages: number; documents: number; errors: string[] }
    expect(r).toEqual({ messages: 1, documents: 2, pruned: 0, errors: [] })
    expect(urls[0]).toContain('/threads/T1?format=full')
    const docs = (await (await call('GET', `/api/workspace/messages/${messageId}/documents`)).json()) as { id: string; kind: string; name: string; url: string | null }[]
    expect(docs.map((d) => [d.kind, d.name])).toEqual([['file', 'Pack "Q1".pdf'], ['link', 'docs.google.com / edit']])
    // Running it again finds nothing new
    expect(((await (await call('POST', '/api/workspace/inventory/backfill')).json()) as { documents: number }).documents).toBe(0)
  })

  it('streams a file through the API, marks it opened, and refuses to proxy links', async () => {
    const docs = (await (await call('GET', `/api/workspace/messages/${messageId}/documents`)).json()) as { id: string; kind: string; url: string | null; opened: boolean }[]
    const file = docs.find((d) => d.kind === 'file')!
    const link = docs.find((d) => d.kind === 'link')!
    let auth: string | null = null
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      auth = new Headers(init?.headers).get('authorization')
      expect(input.toString()).toContain('/messages/m1/attachments/A1')
      return json({ size: 9, data: enc('%PDF-1.7\n') })
    })
    const res = await call('GET', `/api/workspace/documents/${file.id}/content`)
    expect(res.status).toBe(200)
    expect(auth).toBe('Bearer tok')
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toBe(`inline; filename="Pack _Q1_.pdf"; filename*=UTF-8''Pack%20%22Q1%22.pdf`)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.text()).toBe('%PDF-1.7\n')
    const after = (await (await call('GET', `/api/workspace/messages/${messageId}/documents`)).json()) as { id: string; opened: boolean }[]
    expect(after.find((d) => d.id === file.id)!.opened).toBe(true)

    const l = await call('GET', `/api/workspace/documents/${link.id}/content`)
    expect(l.status).toBe(409)
    expect(await l.json()).toMatchObject({ url: 'https://docs.google.com/document/d/AG/edit' })
    expect((await call('GET', '/api/workspace/documents/00000000-0000-4000-8000-000000000000/content')).status).toBe(404)
  })

  it('records opened and un-ticked documents', async () => {
    const [d] = (await (await call('GET', `/api/workspace/messages/${messageId}/documents`)).json()) as { id: string }[]
    expect((await call('PUT', `/api/workspace/documents/${d!.id}/opened`, { opened: false })).status).toBe(200)
    expect((await call('PUT', `/api/workspace/documents/${d!.id}/opened`, { opened: 'yes' })).status).toBe(400)
    expect((await call('PUT', '/api/workspace/documents/00000000-0000-4000-8000-000000000000/opened', { opened: true })).status).toBe(404)
    expect((await call('GET', '/api/workspace/messages/00000000-0000-4000-8000-000000000000/documents')).status).toBe(404)
  })

  it('sanitises stored MIME types and file names', () => {
    expect(safeMime('application/PDF')).toBe('application/pdf')
    expect(safeMime('text/html; charset=x\r\nSet-Cookie: a')).toBe('application/octet-stream')
    expect(safeMime(null)).toBe('application/octet-stream')
    expect(contentDisposition('a\r\nb.pdf')).toMatch(/^inline; filename="a__b.pdf"/)
    expect(contentDisposition('')).toMatch(/filename="attachment"/)
  })
})
