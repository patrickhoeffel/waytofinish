/**
 * What a Claude API call cost, from its usage block. Prices in USD per million tokens, from
 * Anthropic's pricing page (checked 2026-10-11). Kept in micro-dollars (1e-6 USD) so sums stay exact.
 */

type Rates = { input: number; write5m: number; write1h: number; read: number; output: number }

const PRICES: Record<string, Rates> = {
  'claude-opus-5-5': { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 },
  'claude-sonnet-5-5': { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, write5m: 2.5, write1h: 4, read: 0.2, output: 10 },
  'claude-haiku-4-5': { input: 1, write5m: 1.25, write1h: 2, read: 0.1, output: 5 },
  'claude-opus-5': { input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25 },
}
/** Claude Haiku 5.5 is priced by prompt length: a prompt over 100,000 tokens pays the higher tier throughout */
const HAIKU_5_5 = {
  short: { input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5 },
  long: { input: 0.5, write5m: 0.625, write1h: 1, read: 0.05, output: 2.5 },
}
export const HAIKU_LONG_PROMPT = 100_000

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

const warned = new Set<string>()
export function ratesFor(model: string, promptTokens: number): Rates {
  if (model === 'claude-haiku-5-5') return promptTokens > HAIKU_LONG_PROMPT ? HAIKU_5_5.long : HAIKU_5_5.short
  const r = PRICES[model]
  if (r) return r
  if (!warned.has(model)) {
    warned.add(model)
    console.warn(`pricing: no price for ${model}; counting it at Claude Opus 5.5 rates`)
  }
  return PRICES['claude-opus-5-5']!
}

/** Cost of one call in micro-dollars (integer). $X per million tokens is X micro-dollars per token. */
export function costMicros(model: string, usage: UsageLike): number {
  const t = tokensOf(usage)
  const r = ratesFor(model, t.input + t.read + t.write5m + t.write1h)
  return Math.round(t.input * r.input + t.write5m * r.write5m + t.write1h * r.write1h + t.read * r.read + t.output * r.output)
}

export const microsToUsd = (m: number) => Math.round(m) / 1_000_000
export const usdToMicros = (usd: number) => Math.round(usd * 1_000_000)
