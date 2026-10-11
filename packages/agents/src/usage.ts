import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, gte, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { aiUsage, users } from '@weftotum/schema'
import { costMicros, microsToUsd, tokensOf, usdToMicros, type UsageLike } from './pricing'

/**
 * AI metering and daily limits.
 *
 * Every Claude call goes through a metered client (see metered()). Before a call it checks the
 * current user's spend today (UTC) against their allowance; after it, it records a row in ai_usage
 * with the tokens and cost. Who the call is for comes from an AsyncLocalStorage context set at each
 * entry point (an API request, a sync of one user's connection, a scheduled job): runWithAi().
 * Agents label their own calls with withAgent(), so one request can hold calls from several agents
 * (chat and its moderation checks are separate).
 *
 * Limits are checked before each call and recorded after it, so calls already in flight can carry a
 * user slightly over their allowance. That small overshoot is accepted; the next call is refused.
 * Recording never breaks a call: a failed insert is logged and the reply is returned as usual.
 */

export type AiContext = { db?: Db | undefined; userId?: string | null | undefined; agent?: string | undefined }

const store = new AsyncLocalStorage<AiContext>()
let defaultDb: Db | null = null

/** The database to record unattributed calls in (set once at startup by the API, jobs and worker) */
export function setAiDb(db: Db | null) { defaultDb = db }

/** Runs fn with these fields added to the current AI context (db, the user it is for, the agent) */
export function runWithAi<T>(ctx: AiContext, fn: () => T): T {
  return store.run({ ...store.getStore(), ...Object.fromEntries(Object.entries(ctx).filter(([, v]) => v !== undefined)) }, fn)
}
/** Labels the calls made inside fn with this agent name */
export const withAgent = <T>(agent: string, fn: () => T): T => runWithAi({ agent }, fn)
export const aiContext = (): AiContext | undefined => store.getStore()

export const AI_LIMIT_MESSAGE = "You've used today's AI allowance. It resets at midnight UTC."

/** A call was refused because the user (or everyone together) has used today's allowance */
export class AiBudgetExceeded extends Error {
  readonly code = 'ai_limit' as const
  constructor(readonly scope: 'user' | 'global', readonly limitUsd: number, readonly spentUsd: number, readonly resetsAt: string) {
    super(scope === 'user' ? AI_LIMIT_MESSAGE : "The app has reached today's AI allowance for everyone. It resets at midnight UTC.")
    this.name = 'AiBudgetExceeded'
  }
}

export const startOfUtcDay = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
export const nextUtcMidnight = (now = new Date()) => new Date(startOfUtcDay(now).getTime() + 86_400_000)

export type AiLimits = { userMicros: number | null; superuserMicros: number | null; totalMicros: number | null }

const usd = (v: string | undefined, fallback: number | null): number | null => {
  if (v === undefined || v.trim() === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? usdToMicros(n) : fallback
}
/**
 * AI_DAILY_LIMIT_USD (default 1.00) for users, AI_DAILY_LIMIT_SUPERUSER_USD (default: no limit) for
 * superusers, and AI_DAILY_LIMIT_TOTAL_USD (default: none) across everyone. A per-user override in
 * users.ai_daily_limit_micros beats the role default; 0 turns AI off for that user.
 */
export function limitsFromEnv(env: Record<string, string | undefined> = process.env): AiLimits {
  return {
    userMicros: usd(env.AI_DAILY_LIMIT_USD, usdToMicros(1)),
    superuserMicros: usd(env.AI_DAILY_LIMIT_SUPERUSER_USD, null),
    totalMicros: usd(env.AI_DAILY_LIMIT_TOTAL_USD, null),
  }
}

export type Allowance = { role: 'user' | 'superuser'; overrideMicros: number | null; limitMicros: number | null; spentMicros: number }

/** A user's allowance and spend today (UTC) */
export async function userAllowance(db: Db, userId: string, now = new Date(), limits = limitsFromEnv()): Promise<Allowance> {
  const [u] = await db.select({ role: users.role, override: users.aiDailyLimitMicros }).from(users).where(eq(users.id, userId)).limit(1)
  const [s] = await db.select({ spent: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)` }).from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), gte(aiUsage.at, startOfUtcDay(now))))
  const role = u?.role ?? 'user'
  const override = u?.override ?? null
  const limitMicros = override !== null ? override : role === 'superuser' ? limits.superuserMicros : limits.userMicros
  return { role, overrideMicros: override, limitMicros, spentMicros: Number(s?.spent ?? 0) }
}

/** Throws AiBudgetExceeded when the current user (or everyone, under a total cap) is at the limit */
export async function assertAiBudget(ctx: AiContext | undefined = aiContext(), now = new Date(), limits = limitsFromEnv()): Promise<void> {
  const db = ctx?.db ?? defaultDb
  if (!db) return
  const resets = nextUtcMidnight(now).toISOString()
  if (ctx?.userId) {
    const a = await userAllowance(db, ctx.userId, now, limits)
    if (a.limitMicros !== null && a.spentMicros >= a.limitMicros) throw new AiBudgetExceeded('user', microsToUsd(a.limitMicros), microsToUsd(a.spentMicros), resets)
  }
  if (limits.totalMicros !== null) {
    const [s] = await db.select({ spent: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)` }).from(aiUsage).where(gte(aiUsage.at, startOfUtcDay(now)))
    const spent = Number(s?.spent ?? 0)
    if (spent >= limits.totalMicros) throw new AiBudgetExceeded('global', microsToUsd(limits.totalMicros), microsToUsd(spent), resets)
  }
}

/** Records one call. Never throws: a metering failure must not cost the user their answer. */
export async function recordUsage(model: string, usage: UsageLike | null | undefined, ctx: AiContext | undefined = aiContext()): Promise<void> {
  try {
    const db = ctx?.db ?? defaultDb
    if (!db || !usage) return
    const t = tokensOf(usage)
    await db.insert(aiUsage).values({
      userId: ctx?.userId ?? null,
      agent: ctx?.agent ?? 'unknown',
      model,
      inputTokens: t.input,
      cacheWriteTokens: t.write5m + t.write1h,
      cacheReadTokens: t.read,
      outputTokens: t.output,
      costMicros: costMicros(model, usage),
    })
  } catch (err) {
    console.error('ai usage not recorded:', err instanceof Error ? err.message : err)
  }
}

const METERED = Symbol.for('weftotum.metered')
type Msgs = { create?: (...a: any[]) => any; parse?: (...a: any[]) => any; stream?: (...a: any[]) => any }

/**
 * Wraps a client (the real SDK client or a test stub) so its beta.messages create, parse and stream
 * check the budget and record usage. Everything else passes through unchanged.
 */
export function metered<C extends { beta: { messages: unknown } }>(client: C): C {
  if ((client as Record<symbol, unknown>)[METERED]) return client
  const msgs = client.beta.messages as Msgs
  const m = Object.create(msgs as object) as Msgs
  for (const name of ['create', 'parse'] as const) {
    const orig = msgs[name]
    if (typeof orig !== 'function') continue
    m[name] = async (params: { model: string; stream?: boolean }, opts?: unknown) => {
      const ctx = aiContext()
      await assertAiBudget(ctx)
      const res = await orig.call(msgs, params, opts)
      if (!params.stream) await recordUsage(params.model, (res as { usage?: UsageLike } | undefined)?.usage, ctx)
      return res
    }
  }
  if (typeof msgs.stream === 'function') {
    const orig = msgs.stream
    // Streams start synchronously, so the budget is checked by the caller first (assertAiBudget);
    // usage is recorded once, when the final message arrives or, if aborted, from what arrived
    m.stream = (params: { model: string }, opts?: unknown) => {
      const ctx = aiContext()
      const s = orig.call(msgs, params, opts) as { finalMessage?: () => Promise<{ usage?: UsageLike }>; currentMessage?: { usage?: UsageLike } }
      if (s && typeof s.finalMessage === 'function') {
        const final = s.finalMessage.bind(s)
        let p: Promise<{ usage?: UsageLike }> | null = null
        s.finalMessage = () => (p ??= final().then(
          async (msg) => { await recordUsage(params.model, msg?.usage, ctx); return msg },
          async (err) => { await recordUsage(params.model, s.currentMessage?.usage, ctx); throw err },
        ))
      }
      return s
    }
  }
  const beta = Object.create(client.beta as object) as Record<string, unknown>
  Object.defineProperty(beta, 'messages', { value: m })
  const wrapped = Object.create(client as object) as Record<string | symbol, unknown>
  Object.defineProperty(wrapped, 'beta', { value: beta })
  Object.defineProperty(wrapped, METERED, { value: true })
  return wrapped as unknown as C
}
