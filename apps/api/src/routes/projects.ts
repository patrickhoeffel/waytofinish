import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { ProjectConflict } from '@weftotum/graph'
import { CreateProject, MergeProject, UpdateProject } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** Projects you define (and ones agents started). Every change is audited. */
export function projectRoutes(deps: Deps) {
  const p = (userId: string) => deps.graphFor(userId).projects
  const conflict = (err: unknown) => (err instanceof ProjectConflict ? err.message : null)
  return new Hono<AppEnv>()
    .get('/', async (c) => c.json(await p(c.get('user').id).list()))
    .post('/', zValidator('json', CreateProject), async (c) => {
      const user = c.get('user')
      try {
        const created = await p(user.id).create(c.req.valid('json'))
        await deps.audit(user.id, 'user', 'project.created', created.id, { name: created.name })
        return c.json(created, 201)
      } catch (err) {
        const msg = conflict(err)
        if (msg) return c.json({ error: msg }, 409)
        throw err
      }
    })
    .patch('/:id', zValidator('json', UpdateProject), async (c) => {
      const user = c.get('user')
      try {
        const updated = await p(user.id).update(c.req.param('id'), c.req.valid('json'))
        if (!updated) return c.json({ error: 'not found' }, 404)
        await deps.audit(user.id, 'user', 'project.updated', updated.id, { ...c.req.valid('json') })
        return c.json(updated)
      } catch (err) {
        const msg = conflict(err)
        if (msg) return c.json({ error: msg }, 409)
        throw err
      }
    })
    .delete('/:id', async (c) => {
      const user = c.get('user')
      if (!(await p(user.id).remove(c.req.param('id')))) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'project.deleted', c.req.param('id'))
      return c.json({ ok: true as const })
    })
    /** Moves this project's tasks into another project and deletes this one */
    .post('/:id/merge', zValidator('json', MergeProject), async (c) => {
      const user = c.get('user')
      const into = c.req.valid('json').into
      const merged = await p(user.id).merge(c.req.param('id'), into)
      if (!merged) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'project.merged', c.req.param('id'), { into })
      return c.json(merged)
    })
}
