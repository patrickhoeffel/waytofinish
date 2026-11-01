import type { z } from 'zod'
import type { Effort } from '../models'

/**
 * The provider-neutral shape of every model call the agents make. An LlmProvider turns these into
 * one vendor's API (Anthropic Messages, OpenAI Chat Completions and the providers that speak it) and
 * back. Agents never see a vendor SDK: they call the Llm wrapper (llm.ts), which picks the provider,
 * the model and whose key pays, and meters the call.
 */

export type ProviderId = 'anthropic' | 'openai' | 'gemini' | 'xai'
export const PROVIDER_IDS: readonly ProviderId[] = ['anthropic', 'openai', 'gemini', 'xai']

/** Tokens of one call, split the way prices are: uncached input, cache reads and writes, output (thinking included) */
export type LlmUsage = { input: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number; output: number }
export const NO_USAGE: LlmUsage = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 }

/** Why a model stopped: finished, wants tools, ran out of tokens, or declined */
export type Stop = 'end' | 'tool_use' | 'max_tokens' | 'refusal'

/**
 * The system prompt in two parts. `frozen` is identical on every call, so providers that cache a
 * prompt prefix (explicitly or automatically) reuse it; `context` is the per-call part after it.
 */
export type SystemPrompt = { frozen: string; context?: string | undefined; cache?: boolean | undefined }

export type CallSettings = {
  model: string
  maxTokens: number
  /** How hard the model should think; providers map it onto their own control, or drop it */
  effort?: Effort | undefined
  /** Turn thinking off where the model allows (tiny yes/no calls) */
  thinking?: 'off' | undefined
  signal?: AbortSignal | undefined
  /** Called once with what the call used, also when it fails part-way (whatever arrived) */
  meter: (usage: LlmUsage) => void | Promise<void>
}

export type StructuredRequest<T> = CallSettings & {
  system: SystemPrompt
  user: string
  schema: z.ZodType<T>
  /** A short identifier for the schema (some APIs require one) */
  schemaName: string
}
export type StructuredResult<T> = { stop: Stop; data: T | null; detail?: string | undefined }

export type TextRequest = CallSettings & { system: SystemPrompt; user: string }
export type TextResult = { stop: Stop; text: string; detail?: string | undefined }

/** A tool the model may call. Parameters are JSON Schema. */
export type ToolDef = { name: string; description: string; parameters: Record<string, unknown> }
export type ToolCall = { id: string; name: string; input: unknown }
export type ToolResult = { id: string; content: string; isError?: boolean | undefined }

/**
 * One turn of a tool-using conversation. An assistant turn keeps `native`, the provider's own form
 * of it, so it goes back exactly as received (Claude's thinking blocks, Gemini's thought signatures).
 */
export type ChatMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls: ToolCall[]; native?: { provider: ProviderId; value: unknown } | undefined }
  | { role: 'tool'; results: ToolResult[] }

export type ChatRequest = CallSettings & {
  system: SystemPrompt
  tools: ToolDef[]
  messages: ChatMessage[]
  /** Streamed text, as it arrives */
  onText: (delta: string) => void
}
export type ChatResult = { stop: Stop; text: string; calls: ToolCall[]; assistant: Extract<ChatMessage, { role: 'assistant' }>; detail?: string | undefined }

/** One vendor's API. Each method makes exactly one model call. */
export interface LlmProvider {
  readonly id: ProviderId
  structured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>>
  text(req: TextRequest): Promise<TextResult>
  /** One model turn, streamed; the caller runs the tool loop */
  chat(req: ChatRequest): Promise<ChatResult>
  /** The model ids this key can use (also how a key is checked) */
  listModels(signal?: AbortSignal): Promise<string[]>
}

/** The user stopped the call (a closed chat, a Stop button) */
export function isAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.name === 'AbortError' || err.name === 'APIUserAbortError' || err.constructor?.name === 'APIUserAbortError'
}
