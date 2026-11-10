import { effortFor, modelFor, type AiRole, type Effort } from '../models'
import { aiContext, aiDbFor, assertAiBudget, assertOwnKeyBudget, AiUnavailable, recordUsage, type AiContext } from '../usage'
import { AnthropicProvider, createAnthropicClient, type AnthropicClient } from './anthropic'
import { PROVIDERS, ROLE_TIER, providerOf } from './catalog'
import { LlmKeyStore } from './keys'
import { GeminiProvider, OpenAIProvider, XaiProvider } from './openai-compatible'
import type { ChatRequest, ChatResult, LlmProvider, LlmUsage, ProviderId, StructuredRequest, StructuredResult, TextRequest, TextResult } from './types'

type Env = Record<string, string | undefined>

/** A provider for a key: the app's (from the environment) or a user's own */
export function providerFor(id: ProviderId, apiKey: string, env: Env = process.env): LlmProvider {
  switch (id) {
    case 'anthropic': return new AnthropicProvider(createAnthropicClient(env, apiKey))
    case 'openai': return new OpenAIProvider({ apiKey })
    case 'gemini': return new GeminiProvider({ apiKey })
    case 'xai': return new XaiProvider({ apiKey })
  }
}

/** Who pays for a call and with what: a provider, a model, and whether it is the user's own key */
export type Route = { provider: LlmProvider; providerId: ProviderId; model: string; byok: boolean }

export type LlmOptions = {
  /** The app's Anthropic client (tests pass a stub); otherwise one is built from ANTHROPIC_API_KEY */
  anthropic?: AnthropicClient | undefined
  /** The app's providers, in place of ones built from the environment (tests) */
  providers?: Partial<Record<ProviderId, LlmProvider>> | undefined
  env?: Env | undefined
  /** Builds the provider for a user's own key (tests stand one in) */
  ownProvider?: ((id: ProviderId, apiKey: string) => LlmProvider) | undefined
}

/** What an agent passes: everything but the model, effort and metering, which the wrapper fills in */
type Ask<R> = Omit<R, 'model' | 'meter' | 'effort'> & {
  /** Pin a model: always the app's key (the comparison job, tests) */
  model?: string | undefined
  effort?: Effort | undefined
}

/**
 * The one door to the models. Agents say what they want (structured data, text, a chat turn) and
 * for which role; this picks the route and meters it:
 *
 *  - Route: the user's own key when they chose one in Settings › AI (the model for the role's tier,
 *    theirs or the provider's default); otherwise the app's key for the role's model (MODEL_<ROLE>,
 *    which may name any provider's model as long as the app has that provider's key).
 *  - Limits: the app's daily allowances for the app's key; the user's own cap for their key.
 *  - Metering: every call is recorded in ai_usage with its provider, tokens and cost.
 *
 * The route is looked up on every call, so a key added or switched in Settings applies at once.
 */
export class Llm {
  private readonly app = new Map<ProviderId, LlmProvider | null>()
  constructor(private readonly o: LlmOptions = {}) {}

  private env(): Env { return this.o.env ?? process.env }

  /** The app's provider for this id, or null when the app has no key for it */
  appProvider(id: ProviderId): LlmProvider | null {
    if (this.app.has(id)) return this.app.get(id)!
    const env = this.env()
    let p: LlmProvider | null = this.o.providers?.[id] ?? null
    if (!p && id === 'anthropic' && this.o.anthropic) p = new AnthropicProvider(this.o.anthropic)
    if (!p && id === 'anthropic' && (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)) p = new AnthropicProvider(createAnthropicClient(env))
    if (!p && id !== 'anthropic' && env[PROVIDERS[id].envKey]) p = providerFor(id, env[PROVIDERS[id].envKey]!, env)
    this.app.set(id, p)
    return p
  }

  /** The user's own key, when they chose one; null to use the app's */
  private async ownRoute(role: AiRole, ctx: AiContext | undefined): Promise<Route | null> {
    const db = aiDbFor(ctx)
    if (!db || !ctx?.userId) return null
    const store = new LlmKeyStore(db, ctx.userId)
    const id = await store.active()
    if (!id) return null
    const opened = await store.open(id)
    if (!opened) throw new AiUnavailable(`Your ${PROVIDERS[id].label} key can't be used. Add it again in Settings › AI, or switch back to the app's AI.`)
    const tier = ROLE_TIER[role]
    return { provider: this.o.ownProvider?.(id, opened.key) ?? providerFor(id, opened.key, this.env()), providerId: id, model: opened.models[tier] ?? PROVIDERS[id].defaults[tier], byok: true }
  }

  async route(role: AiRole, pinned?: string, ctx: AiContext | undefined = aiContext()): Promise<Route> {
    if (!pinned) {
      const own = await this.ownRoute(role, ctx)
      if (own) return own
    }
    const model = pinned ?? modelFor(role, this.env())
    const id = providerOf(model) ?? 'anthropic'
    const provider = this.appProvider(id)
    if (!provider) throw new AiUnavailable()
    return { provider, providerId: id, model, byok: false }
  }

  /** Refuses (AiBudgetExceeded, AiUnavailable) when this role can't make a call for the current user now */
  async assertReady(role: AiRole, pinned?: string): Promise<Route> {
    const ctx = aiContext()
    const r = await this.route(role, pinned, ctx)
    if (r.byok) await assertOwnKeyBudget(ctx)
    else await assertAiBudget(ctx)
    return r
  }

  private async prepare(role: AiRole, ask: { model?: string | undefined; effort?: Effort | undefined }) {
    const r = await this.assertReady(role, ask.model)
    const ctx: AiContext = { ...aiContext(), agent: aiContext()?.agent ?? role }
    const meter = (u: LlmUsage) => recordUsage(r.model, u, { provider: r.providerId, byok: r.byok }, ctx)
    return { r, settings: { model: r.model, effort: ask.effort ?? effortFor(role), meter } }
  }

  async structured<T>(role: AiRole, ask: Ask<StructuredRequest<T>>): Promise<StructuredResult<T>> {
    const { r, settings } = await this.prepare(role, ask)
    return r.provider.structured({ ...ask, ...settings })
  }

  async text(role: AiRole, ask: Ask<TextRequest>): Promise<TextResult> {
    const { r, settings } = await this.prepare(role, ask)
    return r.provider.text({ ...ask, ...settings })
  }

  async chat(role: AiRole, ask: Ask<ChatRequest>): Promise<ChatResult> {
    const { r, settings } = await this.prepare(role, ask)
    return r.provider.chat({ ...ask, ...settings })
  }
}

/** Models a key lists that don't write text (speech, images, embeddings, live audio) */
const NOT_TEXT = /(audio|realtime|tts|transcribe|image|embedding|search|live|veo|imagen)/

/** Checks a key by listing the provider's models with it (no tokens spent). Returns the model ids. */
export async function checkKey(id: ProviderId, apiKey: string, o: { timeoutMs?: number; provider?: LlmProvider } = {}): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  const signal = AbortSignal.timeout(o.timeoutMs ?? 15_000)
  try {
    const models = await (o.provider ?? providerFor(id, apiKey)).listModels(signal)
    return { ok: true, models: models.filter((m) => providerOf(m) === id && !NOT_TEXT.test(m)).sort() }
  } catch (err) {
    const status = (err as { status?: number }).status
    // The provider's own words, without the SDK's status prefix: "Incorrect API key provided…"
    const said = err instanceof Error ? err.message.replace(/^\d{3}\s*/, '').replace(/^"(.*)"$/s, '$1').trim().slice(0, 160) : ''
    // xAI answers a wrong key with 400 rather than 401
    const error = status === 400 || status === 401 || status === 403 ? `${PROVIDERS[id].label} didn't accept this key${said ? `: ${said}` : '.'}`
      : status === 429 ? `${PROVIDERS[id].label} says this key is over its rate or spending limit.`
      : signal.aborted ? `${PROVIDERS[id].label} didn't answer in time. Try again.`
      : `${PROVIDERS[id].label} couldn't be reached with this key${err instanceof Error ? `: ${err.message.slice(0, 160)}` : ''}.`
    return { ok: false, error }
  }
}
