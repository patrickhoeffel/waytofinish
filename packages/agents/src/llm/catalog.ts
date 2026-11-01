import type { AiRole } from '../models'
import type { ProviderId } from './types'

/**
 * The providers a key can come from, and the model each one uses for each kind of work.
 *
 * Agents ask for a tier rather than a model, so a user's own key works whichever provider it is
 * from: fast for high-volume classification, standard for extraction and prep, best for what the
 * user reads closely (reply drafts, chat). A user can choose other models for their key.
 * Model ids and defaults checked against each provider's model and pricing pages on 2026-10-31.
 */

export type Tier = 'fast' | 'standard' | 'best'
export const TIERS: readonly Tier[] = ['fast', 'standard', 'best']

export const ROLE_TIER: Record<AiRole, Tier> = {
  triage: 'fast',
  moderation: 'fast',
  extraction: 'standard',
  prep: 'standard',
  followups: 'standard',
  draft: 'best',
  chat: 'best',
}

export type ProviderInfo = {
  id: ProviderId
  label: string
  /** The environment variable holding the app's own key for this provider */
  envKey: string
  /** OpenAI-compatible endpoint, for the providers that speak it */
  baseURL?: string
  /** Where a user makes a key */
  keysUrl: string
  /** How keys from this provider start, to catch a key pasted under the wrong provider */
  keyPrefix: RegExp | null
  defaults: Record<Tier, string>
  /** Does a model id belong to this provider? */
  owns: (model: string) => boolean
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    envKey: 'ANTHROPIC_API_KEY',
    keysUrl: 'https://console.anthropic.com/settings/keys',
    keyPrefix: /^sk-ant-/,
    defaults: { fast: 'claude-haiku-5-5', standard: 'claude-sonnet-5-5', best: 'claude-opus-5-5' },
    owns: (m) => m.startsWith('claude-'),
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (GPT)',
    envKey: 'OPENAI_API_KEY',
    baseURL: 'https://api.openai.com/v1',
    keysUrl: 'https://platform.openai.com/api-keys',
    keyPrefix: /^sk-/,
    defaults: { fast: 'gpt-6-luna', standard: 'gpt-6.1-sol', best: 'gpt-6-astra' },
    owns: (m) => /^(gpt-|o\d|chatgpt-|chat-latest)/.test(m),
  },
  gemini: {
    id: 'gemini',
    label: 'Google (Gemini)',
    envKey: 'GEMINI_API_KEY',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    keysUrl: 'https://aistudio.google.com/apikey',
    keyPrefix: /^AIza/,
    defaults: { fast: 'gemini-3.5-flash-lite', standard: 'gemini-3.8-flash', best: 'gemini-4-argon' },
    owns: (m) => m.startsWith('gemini-'),
  },
  xai: {
    id: 'xai',
    label: 'xAI (Grok)',
    envKey: 'XAI_API_KEY',
    baseURL: 'https://api.x.ai/v1',
    keysUrl: 'https://console.x.ai',
    keyPrefix: /^xai-/,
    // Structured outputs are documented for grok-4.7, so every tier uses it (fast at low effort)
    defaults: { fast: 'grok-4.7', standard: 'grok-4.7', best: 'grok-4.7' },
    owns: (m) => m.startsWith('grok-'),
  },
}

/** The provider a model id belongs to, or null for an id no provider claims */
export function providerOf(model: string): ProviderId | null {
  for (const p of Object.values(PROVIDERS)) if (p.owns(model)) return p.id
  return null
}

/**
 * The provider a key looks like it is from, when that is not the one chosen ("sk-ant-…" under
 * OpenAI, say). Anthropic is checked first: its keys also start with OpenAI's "sk-".
 */
export function keyMismatch(provider: ProviderId, key: string): ProviderId | null {
  const owner = Object.values(PROVIDERS).find((p) => p.keyPrefix?.test(key.trim()))?.id ?? null
  return owner && owner !== provider ? owner : null
}
