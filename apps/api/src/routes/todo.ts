import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { HandleTodo } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

const ITEM_ID = /^(thread|task|meeting):[0-9a-f-]{36}$/i

/**
 * The to-do list. GET returns the groups (Now, Today, Later, Waiting) and how close the inbox is to
 * finished, under a Taskboard lens (?board=all|unsorted|<id>) and optionally one source (?source=).
 * handle disposes of an item (read, no reply needed, done) and undo puts it back. Audited.
 */
export function todoRoutes(deps: Deps) {
  return new Hono<AppEnv>()
    .get('/', async (c) => {
      const graph = deps.graphFor(c.get('user').id)
      const board = c.req.query('board') ?? 'all'
      if (board !== 'all' && board !== 'unsorted' && !(await graph.taskboards.get(board).catch(() => null))) return c.json({ error: 'not found' }, 404)
      const source = c.req.query('source') || undefined
      return c.json(await graph.todo.view(undefined, { board, ...(source ? { source } : {}) }))
    })
    .post('/items/:id/handle', zValidator('json', HandleTodo), async (c) => {
      const user = c.get('user')
      const id = c.req.param('id')
      if (!ITEM_ID.test(id)) return c.json({ error: 'not found' }, 404)
      const { as } = c.req.valid('json')
      if (!(await deps.graphFor(user.id).todo.handle(id, as))) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'todo.handled', id, { as })
      return c.json({ ok: true as const })
    })
    .post('/items/:id/undo', async (c) => {
      const user = c.get('user')
      const id = c.req.param('id')
      if (!ITEM_ID.test(id)) return c.json({ error: 'not found' }, 404)
      if (!(await deps.graphFor(user.id).todo.undo(id))) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'todo.undone', id)
      return c.json({ ok: true as const })
    })
}
