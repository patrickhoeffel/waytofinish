import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, gte, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { aiUsage, users } from '@weftotum/schema'
import type { LlmUsage, ProviderId } from './llm/types'
import { costOf, microsToUsd, usdToMicros } from './pricing'

/**
 * AI metering and daily limits.
 *
 * Every model call goes through the Llm wrapper (llm/llm.ts). Before a call it checks the current
 * user's spend today (UTC) against their allowance; after it, it records a row in ai_usage with the
 * provider, tokens and cost. Calls on the user's own key are recorded too (byok), but count only
 * against the cap the user set on that key, never against the app's allowances. Who the call is for comes from an AsyncLocalStorage context set at each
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
/** The database a call in this context records in */
export const aiDbFor = (ctx: AiContext | undefined): Db | null => ctx?.db ?? defaultDb

export const AI_LIMIT_MESSAGE = "You've used today's AI allowance. It resets at midnight UTC."

export const OWN_KEY_LIMIT_MESSAGE = "You've reached the daily limit you set on your own AI key. It resets at midnight UTC."
export const NO_AI_MESSAGE = 'AI is not set up. Add your own AI key in Settings › AI.'

/** AI work stopped for a reason that retrying now won't fix: background work defers, requests say why */
export class AiStopped extends Error {}

/** A call was refused because the user (or everyone together) has used today's allowance */
export class AiBudgetExceeded extends AiStopped {
  readonly code = 'ai_limit' as const
  constructor(readonly scope: 'user' | 'global' | 'own_key', readonly limitUsd: number, readonly spentUsd: number, readonly resetsAt: string) {
    super(scope === 'user' ? AI_LIMIT_MESSAGE : scope === 'own_key' ? OWN_KEY_LIMIT_MESSAGE : "The app has reached today's AI allowance for everyone. It resets at midnight UTC.")
    this.name = 'AiBudgetExceeded'
  }
}

/** No key to call with: the app has none for the model, and the user hasn't added one (or it can't be opened) */
export class AiUnavailable extends AiStopped {
  readonly code = 'ai_unavailable' as const
  constructor(message = NO_AI_MESSAGE) {
    super(message)
    this.name = 'AiUnavailable'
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
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.byok, false), gte(aiUsage.at, startOfUtcDay(now))))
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
    const [s] = await db.select({ spent: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)` }).from(aiUsage).where(and(eq(aiUsage.byok, false), gte(aiUsage.at, startOfUtcDay(now))))
    const spent = Number(s?.spent ?? 0)
    if (spent >= limits.totalMicros) throw new AiBudgetExceeded('global', microsToUsd(limits.totalMicros), microsToUsd(spent), resets)
  }
}

/** Spend on the user's own key today (UTC), and the cap they set on it */
export async function ownKeyAllowance(db: Db, userId: string, now = new Date()): Promise<{ limitMicros: number | null; spentMicros: number }> {
  const [u] = await db.select({ limit: users.llmDailyLimitMicros }).from(users).where(eq(users.id, userId)).limit(1)
  const [s] = await db.select({ spent: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)` }).from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.byok, true), gte(aiUsage.at, startOfUtcDay(now))))
  return { limitMicros: u?.limit ?? null, spentMicros: Number(s?.spent ?? 0) }
}

/** Throws AiBudgetExceeded when the user has reached the cap they set on their own key */
export async function assertOwnKeyBudget(ctx: AiContext | undefined = aiContext(), now = new Date()): Promise<void> {
  const db = ctx?.db ?? defaultDb
  if (!db || !ctx?.userId) return
  const a = await ownKeyAllowance(db, ctx.userId, now)
  if (a.limitMicros !== null && a.spentMicros >= a.limitMicros) throw new AiBudgetExceeded('own_key', microsToUsd(a.limitMicros), microsToUsd(a.spentMicros), nextUtcMidnight(now).toISOString())
}

/** Records one call. Never throws: a metering failure must not cost the user their answer. */
export async function recordUsage(model: string, usage: LlmUsage | null | undefined, how: { provider: ProviderId; byok: boolean }, ctx: AiContext | undefined = aiContext()): Promise<void> {
  try {
    const db = ctx?.db ?? defaultDb
    if (!db || !usage) return
    await db.insert(aiUsage).values({
      userId: ctx?.userId ?? null,
      agent: ctx?.agent ?? 'unknown',
      model,
      provider: how.provider,
      byok: how.byok,
      inputTokens: usage.input,
      cacheWriteTokens: usage.cacheWrite5m + usage.cacheWrite1h,
      cacheReadTokens: usage.cacheRead,
      outputTokens: usage.output,
      costMicros: costOf(model, usage),
    })
  } catch (err) {
    console.error('ai usage not recorded:', err instanceof Error ? err.message : err)
  }
}
