import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { CommitmentStatus, CreateCommitment, UpdateCommitment } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

export function commitmentRoutes(deps: Deps) {
  return new Hono<AppEnv>()
    /** Open work by default; ?status=done for the Completed list. */
    .get('/', zValidator('query', z.object({ status: CommitmentStatus.optional() })), async (c) => {
      const status = c.req.valid('query').status
      return c.json(await deps.graphFor(c.get('user').id).listCommitments(status ? { status: [status] } : {}))
    })
    .post('/', zValidator('json', CreateCommitment), async (c) => {
      const created = await deps.graphFor(c.get('user').id).createCommitment(c.req.valid('json'), { by: 'user' })
      return c.json(created, 201)
    })
    .patch('/:id', zValidator('json', UpdateCommitment), async (c) => {
      const updated = await deps.graphFor(c.get('user').id).updateCommitment(c.req.param('id'), c.req.valid('json'))
      return updated ? c.json(updated) : c.json({ error: 'not found' }, 404)
    })
}
