import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { CommitmentStatus, CreateCommitment, UpdateCommitment } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

export function commitmentRoutes(deps: Deps) {
  return new Hono<AppEnv>()
    /**
     * Open work by default; ?status=done for the Completed list. Up to 1000, newest completions first,
     * so the task list's filter can search every day rather than only the period on screen.
     */
    .get('/', zValidator('query', z.object({ status: CommitmentStatus.optional() })), async (c) => {
      const status = c.req.valid('query').status
      return c.json(await deps.graphFor(c.get('user').id).listCommitments({ ...(status ? { status: [status] } : {}), limit: 1000 }))
    })
    .post('/', zValidator('json', CreateCommitment), async (c) => {
      const created = await deps.graphFor(c.get('user').id).createCommitment(c.req.valid('json'), { by: 'user' })
      return c.json(created, 201)
    })
    /** Deletes a task however it arrived; a meeting takes its prep and follow-ups with it. */
    .delete('/:id', async (c) => {
      const user = c.get('user')
      const deleted = await deps.graphFor(user.id).deleteTask(c.req.param('id'))
      if (!deleted) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'task.deleted', c.req.param('id'), { count: deleted.length })
      return c.json({ deleted })
    })
    .get('/:id/subtasks', async (c) => c.json({ count: await deps.graphFor(c.get('user').id).subtaskCount(c.req.param('id')) }))
    .patch('/:id', zValidator('json', UpdateCommitment), async (c) => {
      const updated = await deps.graphFor(c.get('user').id).updateCommitment(c.req.param('id'), c.req.valid('json'))
      return updated ? c.json(updated) : c.json({ error: 'not found' }, 404)
    })
}
