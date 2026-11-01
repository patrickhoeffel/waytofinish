/**
 * Which Claude model each agent uses. Cheap, fast models for high-volume background work; stronger
 * ones where the output is read closely or reasoning matters. Every role can be overridden with an
 * environment variable (MODEL_<ROLE>), e.g. MODEL_EXTRACTION=claude-sonnet-5-5.
 *
 *   role        default            effort  why
 *   triage      claude-haiku-5-5   low     classification of every new message, in batches; volume
 *   moderation  claude-haiku-5-5   low     yes/no safety check on each chat message and reply
 *   extraction  claude-sonnet-5-5  medium  structured extraction from every message triage keeps (Haiku 5.5 missed
 *                                          real commitments in a side-by-side on the owner's mail; Sonnet matched Opus)
 *   prep        claude-sonnet-5-5  medium  one call per upcoming meeting; needs judgment
 *   followups   claude-sonnet-5-5  medium  meeting notes are long and dense; the user reads the result
 *   draft       claude-opus-5-5    medium  replies sent in the user's name; quality is the point
 *   chat        claude-opus-5-5    medium  the assistant itself; multi-step tool use
 */

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type AiRole = 'triage' | 'moderation' | 'extraction' | 'prep' | 'followups' | 'draft' | 'chat'

export const ROLE_DEFAULTS: Record<AiRole, { model: string; effort: Effort }> = {
  triage: { model: 'claude-haiku-5-5', effort: 'low' },
  moderation: { model: 'claude-haiku-5-5', effort: 'low' },
  extraction: { model: 'claude-sonnet-5-5', effort: 'medium' },
  prep: { model: 'claude-sonnet-5-5', effort: 'medium' },
  followups: { model: 'claude-sonnet-5-5', effort: 'medium' },
  draft: { model: 'claude-opus-5-5', effort: 'medium' },
  chat: { model: 'claude-opus-5-5', effort: 'medium' },
}

export const AI_ROLES = Object.keys(ROLE_DEFAULTS) as AiRole[]

const ENV: Record<AiRole, string> = {
  triage: 'MODEL_TRIAGE', moderation: 'MODEL_MODERATION', extraction: 'MODEL_EXTRACTION', prep: 'MODEL_PREP',
  followups: 'MODEL_FOLLOWUPS', draft: 'MODEL_DRAFT', chat: 'MODEL_CHAT',
}

/** The model for a role: MODEL_<ROLE>, else (extraction only) the legacy WEFTOTUM_EXTRACTION_MODEL, else the default */
export function modelFor(role: AiRole, env: Record<string, string | undefined> = process.env): string {
  const set = env[ENV[role]]?.trim() || (role === 'extraction' ? env.WEFTOTUM_EXTRACTION_MODEL?.trim() : undefined)
  return set || ROLE_DEFAULTS[role].model
}

export const effortFor = (role: AiRole): Effort => ROLE_DEFAULTS[role].effort

/** The effort setting for a role on a model, or nothing for models without the effort parameter (Haiku 4.5) */
export function effortOf(model: string, role: AiRole): { effort?: Effort } {
  return model === 'claude-haiku-4-5' ? {} : { effort: effortFor(role) }
}

/**
 * Turns thinking off where the model allows it, for tiny yes/no calls (moderation) where thinking
 * would only add latency and eat the output budget. Opus 5.5 cannot turn it off; Sonnet 5.5 takes
 * between_tools instead; both are left at their defaults.
 */
export function thinkingOff(model: string): { thinking?: { type: 'disabled' } } {
  return model === 'claude-haiku-5-5' || model === 'claude-haiku-4-5' ? { thinking: { type: 'disabled' } } : {}
}

/**
 * Server-side fallback (retrying some safety declines on another model) is a beta only some models
 * accept; Claude Haiku 5.5 does not. Spread the result into a request.
 */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5'])
export function fallbackOptions(model: string): { betas?: string[]; fallbacks?: 'default' } {
  return FALLBACK_MODELS.has(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}
}
