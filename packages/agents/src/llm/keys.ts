import { and, eq } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { openString, sealString } from '@weftotum/mcp'
import { llmKeys, users } from '@weftotum/schema'
import { TIERS, type Tier } from './catalog'
import type { ProviderId } from './types'

/** CREDENTIAL_MASTER_KEY, which seals users' own AI keys; set once at startup by the API and the jobs */
let master: Buffer | null = null
export function setLlmKeyMaster(key: Buffer | null) { master = key }
export const canStoreLlmKeys = () => master !== null

export type TierModels = Partial<Record<Tier, string>>
export type StoredKeyView = { provider: ProviderId; last4: string; models: TierModels; checkedAt: string | null; lastError: string | null }

const cleanModels = (m: unknown): TierModels => {
  const o = (m ?? {}) as Record<string, unknown>
  return Object.fromEntries(TIERS.flatMap((t) => (typeof o[t] === 'string' && (o[t] as string).trim() ? [[t, (o[t] as string).trim()]] : [])))
}

/**
 * A user's own AI keys, one per provider, sealed at rest. The key itself leaves this class only
 * to make a call (open()); everything shown to the user is the last four characters.
 */
export class LlmKeyStore {
  constructor(private readonly db: Db, private readonly userId: string) {}

  async list(): Promise<StoredKeyView[]> {
    const rows = await this.db.select().from(llmKeys).where(eq(llmKeys.userId, this.userId))
    return rows.map((r) => ({ provider: r.provider, last4: r.last4, models: cleanModels(r.models), checkedAt: r.checkedAt?.toISOString() ?? null, lastError: r.lastError }))
  }

  /** The key and the chosen models, or null when there is none (or it can't be opened with this master key) */
  async open(provider: ProviderId): Promise<{ key: string; models: TierModels } | null> {
    if (!master) return null
    const [r] = await this.db.select().from(llmKeys).where(and(eq(llmKeys.userId, this.userId), eq(llmKeys.provider, provider))).limit(1)
    if (!r) return null
    const key = openString(master, r.keySealed)
    return key ? { key, models: cleanModels(r.models) } : null
  }

  /** Saves (or replaces) the key for a provider; a new key keeps the models chosen for the old one */
  async save(provider: ProviderId, key: string, models?: TierModels): Promise<void> {
    if (!master) throw new Error('Own AI keys need CREDENTIAL_MASTER_KEY on the server')
    const k = key.trim()
    const values = { keySealed: sealString(master, k), last4: k.slice(-4), checkedAt: new Date(), lastError: null, updatedAt: new Date(), ...(models ? { models: cleanModels(models) } : {}) }
    await this.db.insert(llmKeys).values({ userId: this.userId, provider, ...values })
      .onConflictDoUpdate({ target: [llmKeys.userId, llmKeys.provider], set: values })
  }

  async setModels(provider: ProviderId, models: TierModels): Promise<boolean> {
    const r = await this.db.update(llmKeys).set({ models: cleanModels(models), updatedAt: new Date() })
      .where(and(eq(llmKeys.userId, this.userId), eq(llmKeys.provider, provider))).returning()
    return r.length > 0
  }

  async markChecked(provider: ProviderId, error: string | null): Promise<void> {
    await this.db.update(llmKeys).set({ checkedAt: new Date(), lastError: error?.slice(0, 300) ?? null })
      .where(and(eq(llmKeys.userId, this.userId), eq(llmKeys.provider, provider)))
  }

  /** Deletes the key; if the agents were using it, they go back to the app's AI */
  async remove(provider: ProviderId): Promise<boolean> {
    const r = await this.db.delete(llmKeys).where(and(eq(llmKeys.userId, this.userId), eq(llmKeys.provider, provider))).returning()
    await this.db.update(users).set({ llmProvider: null }).where(and(eq(users.id, this.userId), eq(users.llmProvider, provider)))
    return r.length > 0
  }

  /** Which key the agents use: a provider with a saved key, or null for the app's AI */
  async use(provider: ProviderId | null): Promise<boolean> {
    if (provider && !(await this.list()).some((k) => k.provider === provider)) return false
    await this.db.update(users).set({ llmProvider: provider }).where(eq(users.id, this.userId))
    return true
  }

  async active(): Promise<ProviderId | null> {
    const [u] = await this.db.select({ p: users.llmProvider }).from(users).where(eq(users.id, this.userId)).limit(1)
    return u?.p ?? null
  }
}
