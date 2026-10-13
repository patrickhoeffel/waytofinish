import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { CreateTaskboard, TaskboardRules, UpdateTaskboard } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** Taskboards: named lenses over the graph. Every change is audited; every query is yours only. */
export function taskboardRoutes(deps: Deps) {
  const boards = (userId: string) => deps.graphFor(userId).taskboards
  return new Hono<AppEnv>()
    .get('/', async (c) => c.json(await boards(c.get('user').id).list()))
    .get('/options', async (c) => c.json(await boards(c.get('user').id).options()))
    /** The editor's live count: how many items (in a lane) these rules would show */
    .post('/preview', zValidator('json', z.object({ rules: TaskboardRules })), async (c) => {
      const view = await deps.graphFor(c.get('user').id).focusView(undefined, { previewRules: c.req.valid('json').rules })
      return c.json({ count: view.items.filter((i) => i.lane !== 'skip').length })
    })
    .post('/', zValidator('json', CreateTaskboard), async (c) => {
      const user = c.get('user')
      const board = await boards(user.id).create(c.req.valid('json'))
      await deps.audit(user.id, 'user', 'taskboard.created', board.id, { name: board.name })
      return c.json(board, 201)
    })
    .patch('/:id', zValidator('json', UpdateTaskboard), async (c) => {
      const user = c.get('user')
      const board = await boards(user.id).update(c.req.param('id'), c.req.valid('json'))
      if (!board) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'taskboard.updated', board.id, { fields: Object.keys(c.req.valid('json')) })
      return c.json(board)
    })
    .delete('/:id', async (c) => {
      const user = c.get('user')
      if (!(await boards(user.id).remove(c.req.param('id')))) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'taskboard.deleted', c.req.param('id'))
      return c.json({ ok: true as const })
    })
    /** A task typed on a board: it joins the board through the board's first project or tag */
    .post('/:id/tasks', zValidator('json', z.object({ title: z.string().trim().min(1).max(500), dueAt: z.iso.datetime().optional() })), async (c) => {
      const user = c.get('user')
      const r = await boards(user.id).addTask(c.req.param('id'), c.req.valid('json'))
      if (!r) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'taskboard.task.added', r.taskId, { board: c.req.param('id'), joinedBy: r.joinedBy })
      return c.json(r, 201)
    })
}
