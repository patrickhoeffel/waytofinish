import { gte, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { limitsFromEnv, microsToUsd, startOfUtcDay } from '@weftotum/agents'
import { aiUsage, users, type AdminUsageUser, type AdminUsageView } from '@weftotum/schema'

const DAY = 86_400_000
const dayKey = (d: Date) => d.toISOString().slice(0, 10)

/**
 * The cost meter: spend per UTC day, per user (today, 7 and 30 days), and per agent, model and
 * provider over the period. Calls on users' own keys are theirs to pay: they are kept out of the
 * totals and shown apart, per user (ownKeyD30Usd). Labels come from the caller (masked contacts), never full identifiers.
 */
export async function usageReport(db: Db, o: { days: number; label: (u: typeof users.$inferSelect) => string; now?: Date }): Promise<AdminUsageView> {
  const now = o.now ?? new Date()
  const today = startOfUtcDay(now)
  const window = Math.max(o.days, 30)
  const since = new Date(today.getTime() - (window - 1) * DAY)
  const day = sql<string>`to_char(${aiUsage.at} at time zone 'UTC', 'YYYY-MM-DD')`
  const rows = await db
    .select({ userId: aiUsage.userId, agent: aiUsage.agent, model: aiUsage.model, provider: aiUsage.provider, byok: aiUsage.byok, day, micros: sql<string>`sum(${aiUsage.costMicros})`, calls: sql<string>`count(*)` })
    .from(aiUsage)
    .where(gte(aiUsage.at, since))
    .groupBy(aiUsage.userId, aiUsage.agent, aiUsage.model, aiUsage.provider, aiUsage.byok, day)
  const people = await db.select().from(users)
  const limits = limitsFromEnv()

  const todayKey = dayKey(today)
  const d7From = dayKey(new Date(today.getTime() - 6 * DAY))
  const periodFrom = dayKey(new Date(today.getTime() - (o.days - 1) * DAY))
  type Acc = { today: number; d7: number; d30: number; own30: number; calls: number; agent: Map<string, [number, number]>; model: Map<string, [number, number]>; provider: Map<string, [number, number]> }
  const acc = new Map<string | null, Acc>()
  const daily = new Map<string, [number, number]>()
  const totals = { today: 0, d7: 0, d30: 0, calls: 0 }
  const bump = (m: Map<string, [number, number]>, k: string, micros: number, calls: number) => { const v = m.get(k) ?? [0, 0]; v[0] += micros; v[1] += calls; m.set(k, v) }
  for (const r of rows) {
    const micros = Number(r.micros), calls = Number(r.calls)
    const a = acc.get(r.userId) ?? { today: 0, d7: 0, d30: 0, own30: 0, calls: 0, agent: new Map(), model: new Map(), provider: new Map() }
    acc.set(r.userId, a)
    if (r.byok) { a.own30 += micros; continue }
    a.d30 += micros; totals.d30 += micros
    if (r.day >= d7From) { a.d7 += micros; totals.d7 += micros }
    if (r.day === todayKey) { a.today += micros; totals.today += micros }
    if (r.day >= periodFrom) {
      a.calls += calls; totals.calls += calls
      bump(a.agent, r.agent, micros, calls); bump(a.model, r.model, micros, calls); bump(a.provider, r.provider, micros, calls)
      bump(daily, r.day, micros, calls)
    }
  }
  const slices = (m: Map<string, [number, number]>) => [...m].map(([name, [micros, calls]]) => ({ name, usd: microsToUsd(micros), calls })).sort((x, y) => y.usd - x.usd)

  const list: AdminUsageUser[] = people.map((u) => {
    const a = acc.get(u.id)
    const override = u.aiDailyLimitMicros ?? null
    const limit = override !== null ? override : u.role === 'superuser' ? limits.superuserMicros : limits.userMicros
    return {
      id: u.id, label: o.label(u), role: u.role,
      todayUsd: microsToUsd(a?.today ?? 0), d7Usd: microsToUsd(a?.d7 ?? 0), d30Usd: microsToUsd(a?.d30 ?? 0), calls: a?.calls ?? 0,
      limitUsd: limit === null ? null : microsToUsd(limit), limitOverrideUsd: override === null ? null : microsToUsd(override),
      byAgent: a ? slices(a.agent) : [], byModel: a ? slices(a.model) : [], byProvider: a ? slices(a.provider) : [],
      ownKeyD30Usd: microsToUsd(a?.own30 ?? 0),
    }
  }).sort((x, y) => y.d30Usd - x.d30Usd || x.label.localeCompare(y.label))

  const series = Array.from({ length: o.days }, (_, i) => {
    const key = dayKey(new Date(today.getTime() - (o.days - 1 - i) * DAY))
    const v = daily.get(key) ?? [0, 0]
    return { date: key, usd: microsToUsd(v[0]), calls: v[1] }
  })
  const none = acc.get(null)
  return {
    days: o.days,
    totals: { todayUsd: microsToUsd(totals.today), d7Usd: microsToUsd(totals.d7), d30Usd: microsToUsd(totals.d30), calls: totals.calls },
    daily: series,
    users: list,
    unattributedUsd: microsToUsd(none ? [...none.agent.values()].reduce((s, [m]) => s + m, 0) : 0),
    defaults: {
      userUsd: limits.userMicros === null ? null : microsToUsd(limits.userMicros),
      superuserUsd: limits.superuserMicros === null ? null : microsToUsd(limits.superuserMicros),
      totalUsd: limits.totalMicros === null ? null : microsToUsd(limits.totalMicros),
    },
  }
}
