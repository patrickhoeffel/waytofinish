import OpenAI from 'openai'
import type { ChatCompletionChunk, ChatCompletionCreateParamsNonStreaming, ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions'
import type { ReasoningEffort } from 'openai/resources/shared'
import { z } from 'zod'
import type { Effort } from '../models'
import { PROVIDERS } from './catalog'
import type { CallSettings, ChatMessage, ChatRequest, ChatResult, LlmProvider, LlmUsage, ProviderId, Stop, StructuredRequest, StructuredResult, SystemPrompt, TextRequest, TextResult, ToolCall } from './types'

/** The SDK surface used here; tests pass a stub */
export type OpenAIClient = { chat: { completions: Pick<OpenAI['chat']['completions'], 'create'> }; models?: Pick<OpenAI['models'], 'list'> }

type CompatUsage = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null } | null | undefined

/**
 * Usage from a Chat Completions response. Cached tokens are part of prompt_tokens there, so they are
 * taken out of input. Gemini counts thinking outside completion_tokens (it shows only in the total),
 * so whatever the total holds beyond prompt and completion is billed as output, as Google bills it.
 */
export function compatUsage(u: CompatUsage): LlmUsage | null {
  if (!u) return null
  const prompt = u.prompt_tokens ?? 0
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0
  const completion = u.completion_tokens ?? 0
  const hidden = Math.max(0, (u.total_tokens ?? 0) - prompt - completion)
  return { input: Math.max(0, prompt - cached), cacheRead: cached, cacheWrite5m: 0, cacheWrite1h: 0, output: completion + hidden }
}

const stopOf = (finish: string | null | undefined, refused: boolean): Stop =>
  refused || finish === 'content_filter' ? 'refusal' : finish === 'length' ? 'max_tokens' : finish === 'tool_calls' ? 'tool_use' : 'end'

/**
 * JSON Schema from a zod schema, in the strict form structured outputs require: every property
 * listed as required (the agents' schemas use nullable, never optional), no additional properties,
 * and none of zod's safe-integer bounds, which some providers reject.
 */
export function strictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node)) {
      if (k === '$schema') continue
      if ((k === 'minimum' || k === 'maximum') && typeof v === 'number' && Math.abs(v) >= Number.MAX_SAFE_INTEGER) continue
      o[k] = walk(v)
    }
    if (o.type === 'object' && o.properties && typeof o.properties === 'object') {
      o.required = Object.keys(o.properties)
      o.additionalProperties = false
    }
    return o
  }
  return walk(z.toJSONSchema(schema)) as Record<string, unknown>
}

/**
 * Any provider that speaks OpenAI's Chat Completions API: OpenAI itself, and Google and xAI through
 * their OpenAI-compatible endpoints. Subclasses say where the endpoint is and how each model takes
 * reasoning effort. Caching is automatic on all three (a stable prefix is reused), so the frozen
 * system prompt goes first and the tools never change between calls.
 */
export abstract class OpenAICompatibleProvider implements LlmProvider {
  abstract readonly id: Exclude<ProviderId, 'anthropic'>
  protected readonly client: OpenAIClient

  constructor(o: { apiKey?: string; client?: OpenAIClient; baseURL?: string }) {
    this.client = o.client ?? new OpenAI({ apiKey: o.apiKey, baseURL: o.baseURL, maxRetries: 2 })
  }

  /** The reasoning_effort to send for this model, or undefined to send none */
  protected abstract reasoningEffort(model: string, effort: Effort | undefined, off: boolean): ReasoningEffort | undefined
  /** The name of the output-limit parameter */
  protected maxTokensParam: 'max_completion_tokens' | 'max_tokens' = 'max_completion_tokens'

  private base(r: CallSettings): Record<string, unknown> {
    const effort = this.reasoningEffort(r.model, r.effort, r.thinking === 'off')
    return { model: r.model, [this.maxTokensParam]: r.maxTokens, ...(effort ? { reasoning_effort: effort } : {}) }
  }

  private system(s: SystemPrompt): ChatCompletionMessageParam {
    return { role: 'system', content: s.context ? `${s.frozen}\n\n${s.context}` : s.frozen }
  }

  private opts(signal?: AbortSignal) { return signal ? { signal } : undefined }

  async structured<T>(r: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const res = await this.client.chat.completions.create({
      ...this.base(r),
      messages: [this.system(r.system), { role: 'user', content: r.user }],
      response_format: { type: 'json_schema', json_schema: { name: r.schemaName, strict: true, schema: strictJsonSchema(r.schema) } },
    } as ChatCompletionCreateParamsNonStreaming, this.opts(r.signal))
    const usage = compatUsage(res.usage)
    if (usage) await r.meter(usage)
    const choice = res.choices[0]
    const stop = stopOf(choice?.finish_reason, !!choice?.message.refusal)
    if (stop !== 'end') return { stop, data: null, detail: choice?.message.refusal ?? undefined }
    let data: T | null = null
    try {
      const parsed = r.schema.safeParse(JSON.parse(choice?.message.content ?? ''))
      if (parsed.success) data = parsed.data
    } catch { /* not JSON: unparseable */ }
    return { stop, data }
  }

  async text(r: TextRequest): Promise<TextResult> {
    const res = await this.client.chat.completions.create({
      ...this.base(r),
      messages: [this.system(r.system), { role: 'user', content: r.user }],
    } as ChatCompletionCreateParamsNonStreaming, this.opts(r.signal))
    const usage = compatUsage(res.usage)
    if (usage) await r.meter(usage)
    const choice = res.choices[0]
    return { stop: stopOf(choice?.finish_reason, !!choice?.message.refusal), text: choice?.message.content ?? '', detail: choice?.message.refusal ?? undefined }
  }

  async chat(r: ChatRequest): Promise<ChatResult> {
    const tools: ChatCompletionTool[] = r.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
    const stream = (await this.client.chat.completions.create({
      ...this.base(r),
      messages: [this.system(r.system), ...r.messages.flatMap((m) => this.toCompat(m))],
      ...(tools.length ? { tools } : {}),
      stream: true,
      stream_options: { include_usage: true },
    } as never, this.opts(r.signal))) as unknown as AsyncIterable<ChatCompletionChunk>

    let text = '', refusal = '', finish: string | null = null
    let usage: LlmUsage | null = null
    // Tool calls arrive in pieces, by index. Fields beyond the standard ones (Gemini's
    // extra_content, which carries its thought signature) are kept, to be sent back as received.
    const raw: Record<string, unknown>[] = []
    try {
      for await (const chunk of stream) {
        if (chunk.usage) usage = compatUsage(chunk.usage)
        const choice = chunk.choices?.[0]
        if (!choice) continue
        const d = choice.delta as Record<string, unknown> & typeof choice.delta
        if (d.content) { text += d.content; r.onText(d.content) }
        if (d.refusal) refusal += d.refusal
        for (const tc of d.tool_calls ?? []) {
          const cur = (raw[tc.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } }) as { id: string; function: { name: string; arguments: string } } & Record<string, unknown>
          if (tc.id) cur.id = tc.id
          if (tc.function?.name && !cur.function.name) cur.function.name = tc.function.name
          if (tc.function?.arguments) cur.function.arguments += tc.function.arguments
          for (const [k, v] of Object.entries(tc)) if (!['index', 'id', 'type', 'function'].includes(k) && v != null) cur[k] = v
        }
        if (choice.finish_reason) finish = choice.finish_reason
      }
    } catch (err) {
      if (usage) await r.meter(usage)
      throw err
    }
    if (usage) await r.meter(usage)

    const toolCalls = raw.filter(Boolean).map((c, i) => ({ ...c, id: (c.id as string) || `call_${i}` })) as ({ id: string; function: { name: string; arguments: string } } & Record<string, unknown>)[]
    const calls: ToolCall[] = toolCalls.map((c) => ({ id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) }))
    const stop = stopOf(finish, !!refusal)
    const native = { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }
    return {
      stop: stop === 'end' && calls.length ? 'tool_use' : stop,
      text,
      calls,
      assistant: { role: 'assistant', text, calls, native: { provider: this.id, value: native } },
      detail: refusal || undefined,
    }
  }

  private toCompat(m: ChatMessage): ChatCompletionMessageParam[] {
    if (m.role === 'user') return [{ role: 'user', content: m.text }]
    if (m.role === 'tool') return m.results.map((x) => ({ role: 'tool' as const, tool_call_id: x.id, content: x.isError ? `Error: ${x.content}` : x.content }))
    if (m.native?.provider === this.id) return [m.native.value as ChatCompletionMessageParam]
    // A turn from another provider: rebuilt from text and calls
    return [{
      role: 'assistant',
      content: m.text || null,
      ...(m.calls.length ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) } : {}),
    }]
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    if (!this.client.models) return []
    const ids: string[] = []
    for await (const m of this.client.models.list(this.opts(signal))) ids.push(m.id.replace(/^models\//, ''))
    return ids
  }
}

function parseArgs(s: string): unknown {
  if (!s.trim()) return {}
  try { return JSON.parse(s) } catch { return undefined }
}

/** The effort ladder down to what a model takes */
const cap = (effort: Effort, top: 'high' | 'xhigh'): ReasoningEffort =>
  top === 'high' && (effort === 'xhigh' || effort === 'max') ? 'high' : top === 'xhigh' && effort === 'max' ? 'xhigh' : effort

export class OpenAIProvider extends OpenAICompatibleProvider {
  readonly id = 'openai' as const
  constructor(o: { apiKey?: string; client?: OpenAIClient } = {}) { super({ ...o, baseURL: PROVIDERS.openai.baseURL! }) }

  /** GPT-6 takes low…max (Terra and Luna also "none"); GPT-5 and the o-series up to high; GPT-4 none */
  protected reasoningEffort(model: string, effort: Effort | undefined, off: boolean): ReasoningEffort | undefined {
    if (/^gpt-6/.test(model)) return off ? (/terra|luna/.test(model) ? 'none' : 'low') : effort
    if (/^(gpt-5|o\d)/.test(model) && !/-pro\b/.test(model)) return off ? 'low' : effort && cap(effort, 'high')
    return undefined
  }
}

export class GeminiProvider extends OpenAICompatibleProvider {
  readonly id = 'gemini' as const
  protected override maxTokensParam = 'max_tokens' as const
  constructor(o: { apiKey?: string; client?: OpenAIClient } = {}) { super({ ...o, baseURL: PROVIDERS.gemini.baseURL! }) }

  /** low, medium, high; thinking can only be turned off on the 2.5 models */
  protected reasoningEffort(model: string, effort: Effort | undefined, off: boolean): ReasoningEffort | undefined {
    if (off) return /^gemini-2\.5/.test(model) && !/pro/.test(model) ? 'none' : 'low'
    return effort && cap(effort, 'high')
  }
}

export class XaiProvider extends OpenAICompatibleProvider {
  readonly id = 'xai' as const
  constructor(o: { apiKey?: string; client?: OpenAIClient } = {}) { super({ ...o, baseURL: PROVIDERS.xai.baseURL! }) }

  /** Grok 4.6 and 4.7 take low…xhigh, 4.5 up to high; reasoning can't be turned off; others take none */
  protected reasoningEffort(model: string, effort: Effort | undefined, off: boolean): ReasoningEffort | undefined {
    const top = /^grok-4\.[67]/.test(model) ? 'xhigh' : /^grok-4\.5/.test(model) ? 'high' : null
    if (!top) return undefined
    return off ? 'low' : effort && cap(effort, top)
  }
}
