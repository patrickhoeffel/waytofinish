import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { Triage } from '@weftotum/graph'
import { CreateTag, SetImportance, SetMessageTags, SetTier, UpdateTag, type TriageRunResult } from '@weftotum/schema'
import { TriageClassifier, defaultTriageModel } from '@weftotum/agents'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/** Sender tiers, tags (folders) and message importance. Every user change is audited and sticks. */
export function triageRoutes(deps: Deps) {
  const t = (userId: string) => new Triage(deps.db, userId)
  return new Hono<AppEnv>()
    .get('/senders', async (c) => c.json(await t(c.get('user').id).listSenders()))
    .patch('/senders/:id', zValidator('json', SetTier), async (c) => {
      const user = c.get('user')
      const tri = t(user.id)
      if (!(await tri.sender(c.req.param('id')))) return c.json({ error: 'not found' }, 404)
      const { tier } = c.req.valid('json')
      await tri.setSenderTier(c.req.param('id'), tier, 'user', 'Set by you')
      await deps.audit(user.id, 'user', 'triage.sender.tier', c.req.param('id'), { tier })
      return c.json({ ok: true as const })
    })
    .get('/tags', async (c) => {
      const tri = t(c.get('user').id)
      await tri.ensureDefaultTags()
      return c.json(await tri.listTags())
    })
    .post('/tags', zValidator('json', CreateTag), async (c) => {
      const body = c.req.valid('json')
      const tag = await t(c.get('user').id).createTag(body.name, body.color ?? null, body.description ?? null)
      await deps.audit(c.get('user').id, 'user', 'triage.tag.created', tag.id, { name: tag.name })
      return c.json(tag, 201)
    })
    .patch('/tags/:id', zValidator('json', UpdateTag), async (c) => {
      const ok = await t(c.get('user').id).updateTag(c.req.param('id'), c.req.valid('json'))
      if (!ok) return c.json({ error: 'not found' }, 404)
      await deps.audit(c.get('user').id, 'user', 'triage.tag.updated', c.req.param('id'), { ...c.req.valid('json') })
      return c.json({ ok: true as const })
    })
    .delete('/tags/:id', async (c) => {
      const r = await t(c.get('user').id).deleteTag(c.req.param('id'))
      if (r === 'missing') return c.json({ error: 'not found' }, 404)
      if (r === 'builtin') return c.json({ error: 'built-in tags can be renamed but not deleted' }, 409)
      await deps.audit(c.get('user').id, 'user', 'triage.tag.deleted', c.req.param('id'))
      return c.json({ ok: true as const })
    })
    .put('/messages/:id/tags', zValidator('json', SetMessageTags), async (c) => {
      const ok = await t(c.get('user').id).setMessageTags(c.req.param('id'), c.req.valid('json').tagIds, 'user')
      if (!ok) return c.json({ error: 'not found' }, 404)
      await deps.audit(c.get('user').id, 'user', 'triage.message.tags', c.req.param('id'), { count: c.req.valid('json').tagIds.length })
      return c.json({ ok: true as const })
    })
    .patch('/messages/:id', zValidator('json', SetImportance), async (c) => {
      const { importance } = c.req.valid('json')
      const ok = await t(c.get('user').id).setMessageImportance(c.req.param('id'), importance, 'user', 'Set by you')
      if (!ok) return c.json({ error: 'not found' }, 404)
      await deps.audit(c.get('user').id, 'user', 'triage.message.importance', c.req.param('id'), { importance })
      return c.json({ ok: true as const })
    })
    /** Classifies what has not been classified yet: rules and history, then the model if configured. */
    .post('/run', async (c) => {
      const user = c.get('user')
      const classifier = deps.triage ?? new TriageClassifier({ model: defaultTriageModel() })
      const result: TriageRunResult = await classifier.run(deps.db, user.id, { limit: 200 })
      await deps.audit(user.id, 'user', 'triage.run', undefined, { ...result, errors: result.errors.length })
      return c.json(result)
    })
    /**
     * Re-tags your most recent mail, e.g. after adding or changing a tag description. Tags you set by
     * hand are kept. Costs about one low-effort model call per 20 messages.
     */
    .post('/retag', async (c) => {
      const user = c.get('user')
      const reopened = await t(user.id).reopenRecentForTagging(200)
      const classifier = deps.triage ?? new TriageClassifier({ model: defaultTriageModel() })
      const result: TriageRunResult = await classifier.run(deps.db, user.id, { limit: 200 })
      await deps.audit(user.id, 'user', 'triage.retag', undefined, { reopened, ...result, errors: result.errors.length })
      return c.json(result)
    })
}
