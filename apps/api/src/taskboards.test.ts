import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Db } from '@weftotum/db'
import { Graph } from '@weftotum/graph'
import { MemoryVault } from '@weftotum/mcp'
import { FocusView, TaskboardView, users } from '@weftotum/schema'
import { createApp } from './app'
import { LocalVerifier } from './auth/verifier'

describe('/api/taskboards', () => {
  let db: Db
  let close: () => Promise<void>
  let app: ReturnType<typeof createApp>
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(new Request(`http://test${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }))
  const json = async <T,>(r: Response | Promise<Response>) => (await (await r).json()) as T
  const rules = (include: Record<string, string[]> = {}, exclude: Record<string, string[]> = {}) => ({
    include: { sourceIds: [], tagIds: [], projectIds: [], personIds: [], ...include },
    exclude: { sourceIds: [], tagIds: [], projectIds: [], personIds: [], ...exclude },
  })

  beforeAll(async () => {
    ;({ db, close } = await createDb({ mode: 'pglite', dataDir: 'memory://' }))
    app = createApp({ db, vault: new MemoryVault(), verifier: new LocalVerifier() })
  })
  afterAll(() => close())

  it('creates, lists, updates and deletes boards; settings are kept per board', async () => {
    const work = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'Work' })))
    expect(work).toMatchObject({ name: 'Work', position: 0, colorToken: 'group-0', settings: { importance: 0, urgency: 0, grouping: 'system' } })
    const pta = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'PTA', colorToken: 'group-4' })))
    expect(pta.position).toBe(1)
    const r = await call('PATCH', `/api/taskboards/${work.id}`, { settings: { urgency: 0.4 }, name: 'Delectable' })
    expect(await r.json()).toMatchObject({ name: 'Delectable', settings: { importance: 0, urgency: 0.4, grouping: 'system' } })
    expect((await json<TaskboardView[]>(call('GET', '/api/taskboards'))).map((b) => b.name)).toEqual(['Delectable', 'PTA'])
    expect((await call('PATCH', `/api/taskboards/${work.id}`, { colorToken: 'red' })).status).toBe(400)
    expect((await call('DELETE', `/api/taskboards/${pta.id}`)).status).toBe(200)
    expect((await call('DELETE', `/api/taskboards/${pta.id}`)).status).toBe(404)
    expect((await call('DELETE', `/api/taskboards/${work.id}`)).status).toBe(200)
  })

  it('a board is a lens: its items, Unsorted for the rest, and items on several boards', async () => {
    const me = await json<{ id: string }>(call('GET', '/api/me'))
    const g = new Graph(db, me.id)
    const school = await g.projects.create({ name: 'School' })
    const house = await g.projects.create({ name: 'House' })
    const a = await g.createCommitment({ title: 'Sign the field-trip form', priority: 0 }, { by: 'user' })
    const b = await g.createCommitment({ title: 'Fix the gutter', priority: 0 }, { by: 'user' })
    const c = await g.createCommitment({ title: 'Loose end', priority: 0 }, { by: 'user' })
    await g.projects.setTaskProject(a.id, school.id)
    await g.projects.setTaskProject(b.id, house.id)
    const pta = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'PTA', rules: rules({ projectIds: [school.id] }) })))
    const home = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'Home', rules: rules({ projectIds: [house.id, school.id] }) })))

    const view = (board: string) => json(call('GET', `/api/focus?board=${board}`)).then((v) => FocusView.parse(v))
    const titles = (v: FocusView) => v.items.map((i) => i.title).sort()
    expect(titles(await view(pta.id))).toEqual(['Sign the field-trip form'])
    expect(titles(await view(home.id))).toEqual(['Fix the gutter', 'Sign the field-trip form'])
    expect(titles(await view('unsorted'))).toEqual(['Loose end'])
    const all = await view('all')
    expect(titles(all)).toEqual(['Fix the gutter', 'Loose end', 'Sign the field-trip form'])
    // The item knows every board it is on (for the "also on" badge), and the switcher gets counts
    expect(all.items.find((i) => i.title === 'Sign the field-trip form')!.boards.sort()).toEqual([home.id, pta.id].sort())
    expect(all.boards.map((x) => [x.name, x.count])).toEqual([['PTA', 1], ['Home', 2]])
    expect(all.counts).toEqual({ all: 3, unsorted: 1 })

    // An exclude rule drops what an include would keep
    await call('PATCH', `/api/taskboards/${home.id}`, { rules: rules({ projectIds: [house.id, school.id] }, { projectIds: [school.id] }) })
    expect(titles(await view(home.id))).toEqual(['Fix the gutter'])

    // The editor's live count
    expect(await json(call('POST', '/api/taskboards/preview', { rules: rules({ projectIds: [house.id, school.id] }) }))).toEqual({ count: 2 })
    expect(await json(call('POST', '/api/taskboards/preview', { rules: rules() }))).toEqual({ count: 0 })
  })

  it('a task typed on a board joins it through its first project, else its first tag, else Unsorted', async () => {
    const me = await json<{ id: string }>(call('GET', '/api/me'))
    const g = new Graph(db, me.id)
    const proj = await g.projects.create({ name: 'Garden' })
    const tags = await json<{ id: string; name: string }[]>(call('GET', '/api/triage/tags'))
    const personal = tags.find((t) => t.name === 'Personal')!
    const byProject = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'Garden', rules: rules({ projectIds: [proj.id], tagIds: [personal.id] }) })))
    const byTag = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'Personal', rules: rules({ tagIds: [personal.id] }) })))
    const bySource = TaskboardView.parse(await json(call('POST', '/api/taskboards', { name: 'Typed', rules: rules({ sourceIds: ['conn:none'] }) })))
    expect(await json(call('POST', `/api/taskboards/${byProject.id}/tasks`, { title: 'Plant tulips' }))).toMatchObject({ joinedBy: 'project' })
    expect(await json(call('POST', `/api/taskboards/${byTag.id}/tasks`, { title: 'Call Mom' }))).toMatchObject({ joinedBy: 'tag' })
    expect(await json(call('POST', `/api/taskboards/${bySource.id}/tasks`, { title: 'Stray' }))).toMatchObject({ joinedBy: null })
    const onTag = FocusView.parse(await json(call('GET', `/api/focus?board=${byTag.id}`)))
    expect(onTag.items.map((i) => i.title)).toContain('Call Mom')
    const unsorted = FocusView.parse(await json(call('GET', '/api/focus?board=unsorted')))
    expect(unsorted.items.map((i) => i.title)).toContain('Stray')
  })

  it('boards are yours only', async () => {
    const [other] = await db.insert(users).values({ authUid: 'someone', email: 'someone@example.test' }).returning()
    const theirs = await new Graph(db, other!.id).taskboards.create({ name: 'Secret' })
    expect((await json<TaskboardView[]>(call('GET', '/api/taskboards'))).some((b) => b.name === 'Secret')).toBe(false)
    expect((await call('PATCH', `/api/taskboards/${theirs.id}`, { name: 'Mine now' })).status).toBe(404)
    expect((await call('DELETE', `/api/taskboards/${theirs.id}`)).status).toBe(404)
    expect((await call('GET', `/api/focus?board=${theirs.id}`)).status).toBe(404)
    expect((await call('GET', '/api/focus?board=not-a-board')).status).toBe(404)
    expect((await call('POST', `/api/taskboards/${theirs.id}/tasks`, { title: 'x' })).status).toBe(404)
  })
})
