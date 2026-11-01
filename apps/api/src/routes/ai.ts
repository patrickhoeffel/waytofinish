import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, eq, gte, sql } from 'drizzle-orm'
import {
  AI_ROLES, Llm, LlmKeyStore, PROVIDERS, PROVIDER_IDS, canStoreLlmKeys, checkKey, keyMismatch, microsToUsd, modelFor, nextUtcMidnight,
  ownKeyAllowance, providerOf, startOfUtcDay, usdToMicros, userAllowance, type ProviderId,
} from '@weftotum/agents'
import { aiUsage, LlmProviderId, LlmTierModels, SaveLlmKey, UpdateAiSettings, users, type AiSettingsView, type LlmKeyCheck } from '@weftotum/schema'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/**
 * Settings › AI: use the app's AI, or your own key from Anthropic, OpenAI, Google or xAI.
 * Keys are checked with the provider before they are kept (a model listing, no tokens spent),
 * sealed at rest, and never sent back: only their last four characters. The key a user pastes only
 * ever goes to that provider's own API.
 */
export function aiRoutes(deps: Deps) {
  const check = deps.checkLlmKey ?? ((id: ProviderId, key: string) => checkKey(id, key))
  const appLlm = deps.llm ?? new Llm()
  const providerParam = (raw: string) => { const p = LlmProviderId.safeParse(raw); return p.success ? p.data : null }

  async function view(userId: string): Promise<AiSettingsView> {
    const store = new LlmKeyStore(deps.db, userId)
    const [keys, active, app, own] = await Promise.all([store.list(), store.active(), userAllowance(deps.db, userId), ownKeyAllowance(deps.db, userId)])
    const since = new Date(startOfUtcDay().getTime() - 29 * 86_400_000)
    const [o30] = await deps.db.select({ s: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)` }).from(aiUsage)
      .where(and(eq(aiUsage.userId, userId), eq(aiUsage.byok, true), gte(aiUsage.at, since)))
    // The app's AI is set up when it has a key for every agent's model
    const available = AI_ROLES.every((r) => { const id = providerOf(modelFor(r)); return !!id && !!appLlm.appProvider(id) })
    return {
      active,
      canStoreKeys: canStoreLlmKeys(),
      app: { available, todayUsd: microsToUsd(app.spentMicros), limitUsd: app.limitMicros === null ? null : microsToUsd(app.limitMicros) },
      own: { todayUsd: microsToUsd(own.spentMicros), d30Usd: microsToUsd(Number(o30?.s ?? 0)), limitUsd: own.limitMicros === null ? null : microsToUsd(own.limitMicros) },
      providers: PROVIDER_IDS.map((id) => {
        const p = PROVIDERS[id]
        const k = keys.find((x) => x.provider === id)
        return { id, label: p.label, keysUrl: p.keysUrl, defaults: p.defaults, key: k ? { last4: k.last4, models: k.models, checkedAt: k.checkedAt, lastError: k.lastError } : null }
      }),
      resetsAt: nextUtcMidnight().toISOString(),
    }
  }

  return new Hono<AppEnv>()
    .get('/', async (c) => c.json(await view(c.get('user').id)))

    /** Which key the agents use, and the daily cap on your own key */
    .patch('/', zValidator('json', UpdateAiSettings), async (c) => {
      const user = c.get('user')
      const body = c.req.valid('json')
      if (body.active !== undefined && !(await new LlmKeyStore(deps.db, user.id).use(body.active))) return c.json({ error: 'Add a key for that provider first' }, 400)
      if (body.dailyLimitUsd !== undefined) await deps.db.update(users).set({ llmDailyLimitMicros: body.dailyLimitUsd === null ? null : usdToMicros(body.dailyLimitUsd) }).where(eq(users.id, user.id))
      await deps.audit(user.id, 'user', 'ai.settings.updated', undefined, body)
      return c.json(await view(user.id))
    })

    /** Saves a key after the provider accepts it. A new key keeps the models chosen for the old one. */
    .put('/keys/:provider', zValidator('json', SaveLlmKey), async (c) => {
      const user = c.get('user')
      const id = providerParam(c.req.param('provider'))
      if (!id) return c.json({ error: 'unknown provider' }, 404)
      if (!canStoreLlmKeys()) return c.json({ error: 'This server can’t keep keys: it needs CREDENTIAL_MASTER_KEY.' }, 503)
      const { key, models } = c.req.valid('json')
      const other = keyMismatch(id, key)
      if (other) return c.json({ error: `That key looks like it’s from ${PROVIDERS[other].label}, not ${PROVIDERS[id].label}.` }, 400)
      const result = await check(id, key)
      if (!result.ok) return c.json({ error: result.error }, 400)
      const store = new LlmKeyStore(deps.db, user.id)
      await store.save(id, key, models)
      // The first key saved is the one used; later keys wait until chosen
      if (!(await store.active())) await store.use(id)
      await deps.audit(user.id, 'user', 'ai.key.saved', id)
      return c.json({ ...(await view(user.id)), models: result.models })
    })

    /** Checks the saved key again; returns the models it can use (for choosing models) */
    .post('/keys/:provider/check', async (c) => {
      const user = c.get('user')
      const id = providerParam(c.req.param('provider'))
      if (!id) return c.json({ error: 'unknown provider' }, 404)
      const store = new LlmKeyStore(deps.db, user.id)
      const opened = await store.open(id)
      if (!opened) return c.json({ ok: false, error: 'No key saved for this provider, or it can’t be opened. Add it again.' } satisfies LlmKeyCheck)
      const result = await check(id, opened.key)
      await store.markChecked(id, result.ok ? null : result.error)
      return c.json(result)
    })

    .patch('/keys/:provider', zValidator('json', LlmTierModels), async (c) => {
      const user = c.get('user')
      const id = providerParam(c.req.param('provider'))
      if (!id) return c.json({ error: 'unknown provider' }, 404)
      const models = c.req.valid('json')
      const foreign = Object.values(models).find((m) => m && providerOf(m) !== id)
      if (foreign) return c.json({ error: `${foreign} isn’t a ${PROVIDERS[id].label} model` }, 400)
      if (!(await new LlmKeyStore(deps.db, user.id).setModels(id, models))) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'ai.key.models', id, models)
      return c.json(await view(user.id))
    })

    /** Deletes the key; if it was in use, the agents go back to the app's AI */
    .delete('/keys/:provider', async (c) => {
      const user = c.get('user')
      const id = providerParam(c.req.param('provider'))
      if (!id) return c.json({ error: 'unknown provider' }, 404)
      if (!(await new LlmKeyStore(deps.db, user.id).remove(id))) return c.json({ error: 'not found' }, 404)
      await deps.audit(user.id, 'user', 'ai.key.removed', id)
      return c.json(await view(user.id))
    })
}
