import { PROVIDERS, providerOf } from './llm/catalog'
import type { LlmUsage } from './llm/types'

/**
 * What a model call cost. Prices in USD per million tokens, from each provider's pricing page
 * (Anthropic checked 2026-10-11; OpenAI, Google and xAI 2026-10-31), at standard (not batch or
 * priority) rates. Kept in micro-dollars (1e-6 USD) so sums stay exact.
 *
 * Some prices change on a date (Google's introductory Gemini rates end), so a price can have a
 * schedule. Some double for long prompts: past the threshold, the whole request pays the long rate.
 * A model with no price here counts at its provider's "best" default, with a warning, so an unknown
 * model is never metered as free.
 */

type Rates = { input: number; write5m: number; write1h: number; read: number; output: number }
type Price = Rates & {
  /** From this many prompt tokens (input, cached and written), the whole request pays `long` */
  long?: { over: number; rates: Rates }
  /** A different price from this date (UTC, YYYY-MM-DD) */
  from?: { date: string; price: Price }
}

/** For providers that cache automatically: writes cost the same as input */
const flat = (input: number, read: number, output: number, long?: [over: number, input: number, read: number, output: number]): Price => ({
  input, write5m: input, write1h: input, read, output,
  ...(long ? { long: { over: long[0], rates: { input: long[1], write5m: long[1], write1h: long[1], read: long[2], output: long[3] } } } : {}),
})
const later = (date: string, now: Price, then: Price): Price => ({ ...now, from: { date, price: then } })

const PRICES: Record<string, Price> = {
  // Anthropic: explicit cache writes (5-minute and 1-hour) priced apart
  'claude-opus-5-5': { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 },
  'claude-sonnet-5-5': { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, write5m: 2.5, write1h: 4, read: 0.2, output: 10 },
  'claude-haiku-4-5': { input: 1, write5m: 1.25, write1h: 2, read: 0.1, output: 5 },
  'claude-opus-5': { input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25 },
  // Claude Haiku 5.5 is priced by prompt length: over 100,000 tokens pays the higher tier throughout
  'claude-haiku-5-5': {
    input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5,
    long: { over: 100_000, rates: { input: 0.5, write5m: 0.625, write1h: 1, read: 0.05, output: 2.5 } },
  },

  // OpenAI: GPT-6 and 5.x double past 272K prompt tokens
  'gpt-6-astra': flat(10, 1, 50, [272_000, 20, 2, 75]),
  'gpt-6.1-sol': flat(2, 0.1, 10, [272_000, 4, 0.2, 15]),
  'gpt-6.1-terra': flat(1, 0.05, 5, [272_000, 2, 0.1, 7.5]),
  'gpt-6-luna': flat(0.1, 0.01, 0.5, [272_000, 0.2, 0.02, 0.75]),
  'gpt-6-sol': flat(2, 0.2, 10, [272_000, 4, 0.4, 15]),
  'gpt-5.6-sol': flat(4, 0.4, 20, [272_000, 8, 0.8, 30]),
  'gpt-5.6-terra': flat(2, 0.2, 12, [272_000, 4, 0.4, 18]),
  'gpt-5.6-luna': flat(0.2, 0.02, 1.2, [272_000, 0.4, 0.04, 1.8]),
  'gpt-5.5': flat(5, 0.5, 30, [272_000, 10, 1, 45]),
  'gpt-5.4': flat(2.5, 0.25, 15, [272_000, 5, 0.5, 22.5]),
  'gpt-5.4-mini': flat(0.75, 0.075, 4.5),
  'gpt-5.4-nano': flat(0.2, 0.02, 1.25),
  'gpt-5.2': flat(1.75, 0.175, 14),
  'gpt-5.1': flat(1.25, 0.125, 10),
  'gpt-5': flat(1.25, 0.125, 10),
  'gpt-5-mini': flat(0.25, 0.025, 2),
  'gpt-5-nano': flat(0.05, 0.005, 0.4),
  'gpt-4.1': flat(2, 0.5, 8),
  'gpt-4.1-mini': flat(0.4, 0.1, 1.6),
  'gpt-4.1-nano': flat(0.1, 0.025, 0.4),
  'gpt-4o': flat(2.5, 1.25, 10),
  'gpt-4o-mini': flat(0.15, 0.075, 0.6),
  'o3': flat(2, 0.5, 8),
  'o4-mini': flat(1.1, 0.275, 4.4),

  // Google: introductory rates on the newest models end on a date; output includes thinking
  'gemini-4-argon': later('2026-12-01', flat(2, 0.1, 10), flat(4, 0.2, 20)),
  'gemini-3.8-flash': later('2027-01-01', flat(0.75, 0.075, 3.75), flat(1.5, 0.15, 7.5)),
  'gemini-3.6-flash': later('2027-01-01', flat(0.75, 0.075, 3.75), flat(1.5, 0.15, 7.5)),
  'gemini-3.5-flash-lite': flat(0.3, 0.03, 2.5),
  'gemini-3.1-flash-lite': flat(0.25, 0.025, 1.5),
  'gemini-3.1-pro-preview': flat(2, 0.2, 12, [200_000, 4, 0.4, 18]),
  'gemini-3-flash-preview': flat(0.5, 0.05, 3),
  'gemini-2.5-pro': flat(1.25, 0.125, 10, [200_000, 2.5, 0.25, 15]),
  'gemini-2.5-flash': flat(0.3, 0.03, 2.5),
  'gemini-2.5-flash-lite': flat(0.1, 0.01, 0.4),

  // xAI: from 200K prompt tokens the whole request pays double
  'grok-4.7': flat(2, 0.5, 6, [200_000, 4, 1, 12]),
  'grok-4.6': flat(2, 0.5, 6, [200_000, 4, 1, 12]),
  'grok-4.5': flat(2, 0.3, 6, [200_000, 4, 0.6, 12]),
  'grok-4.3': flat(1.25, 0.2, 2.5, [200_000, 2.5, 0.4, 5]),
  'grok-4.20-0309-reasoning': flat(1.25, 0.2, 2.5, [200_000, 2.5, 0.4, 5]),
  'grok-4.20-0309-non-reasoning': flat(1.25, 0.2, 2.5, [200_000, 2.5, 0.4, 5]),
  'grok-build-0.1': flat(1, 0.2, 2, [200_000, 2, 0.4, 4]),
}

/** Claude Haiku 5.5's long-prompt threshold */
export const HAIKU_LONG_PROMPT = 100_000

/** Anthropic's usage block (the other providers' usage is converted in their adapters) */
export type UsageLike = {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null
}

export type Tokens = { input: number; write5m: number; write1h: number; read: number; output: number }

export function tokensOf(u: UsageLike): Tokens {
  const n = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)
  const split = u.cache_creation
  const hasSplit = !!split && (split.ephemeral_5m_input_tokens != null || split.ephemeral_1h_input_tokens != null)
  // Without the breakdown, cache writes count as 5-minute writes (the agents' cache_control default)
  const write5m = hasSplit ? n(split!.ephemeral_5m_input_tokens) : n(u.cache_creation_input_tokens)
  const write1h = hasSplit ? n(split!.ephemeral_1h_input_tokens) : 0
  return { input: n(u.input_tokens), write5m, write1h, read: n(u.cache_read_input_tokens), output: n(u.output_tokens) }
}

/** Dated snapshots ("gpt-5.4-2026-03-05") and "-latest" aliases are priced as their model */
function priceEntry(model: string): Price | undefined {
  return PRICES[model] ?? PRICES[model.replace(/-(\d{4}-\d{2}-\d{2}|latest)$/, '')]
}

/** Is there a price for this model? (Unknown models are charged at their provider's best default.) */
export const hasPrice = (model: string) => !!priceEntry(model)

const warned = new Set<string>()
export function ratesFor(model: string, promptTokens: number, at = new Date()): Rates {
  let p = priceEntry(model)
  if (!p) {
    const fallback = PROVIDERS[providerOf(model) ?? 'anthropic'].defaults.best
    if (!warned.has(model)) {
      warned.add(model)
      console.warn(`pricing: no price for ${model}; counting it at ${fallback} rates`)
    }
    p = PRICES[fallback]!
  }
  const day = at.toISOString().slice(0, 10)
  while (p.from && day >= p.from.date) p = p.from.price
  return p.long && promptTokens > p.long.over ? p.long.rates : p
}

/** Cost of one call in micro-dollars (integer). $X per million tokens is X micro-dollars per token. */
export function costOf(model: string, u: LlmUsage, at = new Date()): number {
  const r = ratesFor(model, u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h, at)
  return Math.round(u.input * r.input + u.cacheWrite5m * r.write5m + u.cacheWrite1h * r.write1h + u.cacheRead * r.read + u.output * r.output)
}

/** Cost of a Claude call from its usage block */
export function costMicros(model: string, usage: UsageLike, at = new Date()): number {
  const t = tokensOf(usage)
  return costOf(model, { input: t.input, cacheRead: t.read, cacheWrite5m: t.write5m, cacheWrite1h: t.write1h, output: t.output }, at)
}

export const microsToUsd = (m: number) => Math.round(m) / 1_000_000
export const usdToMicros = (usd: number) => Math.round(usd * 1_000_000)
