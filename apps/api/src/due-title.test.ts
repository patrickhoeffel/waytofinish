import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { MemoryVault } from '@weftotum/mcp'
import { CommitmentView } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('"due by" in a task title', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))
  const task = async (r: Response | Promise<Response>) => CommitmentView.parse(await (await r).json())
  const local = (iso: string | null) => iso && new Date(iso).toLocaleString('sv-SE', { timeZone: 'America/Denver' }).slice(0, 16)

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier() })
    await call('PATCH', '/api/me', { timezone: 'America/Denver' })
  })
  afterAll(() => close())

  it('becomes the due date, in your time zone, and leaves the title', async () => {
    const t = await task(call('POST', '/api/commitments', { title: 'Send Sue the deck due by 2030-03-14 3pm', priority: 0 }))
    expect(t.title).toBe('Send Sue the deck')
    expect(local(t.dueAt)).toBe('2030-03-14 15:00')
  })

  it('wins over a due date sent alongside, and works on rename', async () => {
    const t = await task(call('POST', '/api/commitments', { title: 'Renew passport (due 2030-03-20)', dueAt: '2030-01-01T00:00:00.000Z', priority: 0 }))
    expect([t.title, local(t.dueAt)]).toEqual(['Renew passport', '2030-03-20 17:00'])
    const r = await task(call('PATCH', `/api/commitments/${t.id}`, { title: 'Renew passport, due 2030-04-02 9am' }))
    expect([r.title, local(r.dueAt)]).toEqual(['Renew passport', '2030-04-02 09:00'])
  })

  it('is read on a board and on a message task too, and leaves other titles alone', async () => {
    const board = await (await call('POST', '/api/taskboards', { name: 'Work' })).json() as { id: string }
    const added = await (await call('POST', `/api/taskboards/${board.id}/tasks`, { title: 'Due 2030-05-01: file the report' })).json() as { taskId: string }
    const list = await (await call('GET', '/api/commitments')).json() as CommitmentView[]
    const filed = list.find((x) => x.id === added.taskId)!
    expect([filed.title, local(filed.dueAt)]).toEqual(['File the report', '2030-05-01 17:00'])
    const plain = await task(call('POST', '/api/commitments', { title: 'Review the due diligence memo', priority: 0 }))
    expect([plain.title, plain.dueAt]).toEqual(['Review the due diligence memo', null])
  })
})
