import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import type { BetaMessage, BetaMessageParam, BetaTextBlockParam, BetaTool, BetaToolUseBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages'
import { fallbackOptions, thinkingOff, type Effort } from '../models'
import { tokensOf, type UsageLike } from '../pricing'
import type { CallSettings, ChatMessage, ChatRequest, ChatResult, LlmProvider, LlmUsage, Stop, StructuredRequest, StructuredResult, SystemPrompt, TextRequest, TextResult, ToolCall } from './types'

/** The SDK surface used here; tests pass a stub with just beta.messages */
export type AnthropicClient = Pick<Anthropic, 'beta'> & Partial<Pick<Anthropic, 'models'>>

/**
 * Keys scoped to a user rather than a workspace must name the workspace on every request. The SDK
 * only reads ANTHROPIC_WORKSPACE_ID for profile and federation credentials, so it is sent here.
 */
export function createAnthropicClient(env: Record<string, string | undefined> = process.env, apiKey?: string): Anthropic {
  const workspace = apiKey ? undefined : env.ANTHROPIC_WORKSPACE_ID
  return new Anthropic({ ...(apiKey ? { apiKey } : {}), ...(workspace ? { defaultHeaders: { 'anthropic-workspace-id': workspace } } : {}) })
}

export function anthropicUsage(u: UsageLike | null | undefined): LlmUsage | null {
  if (!u) return null
  const t = tokensOf(u)
  return { input: t.input, cacheRead: t.read, cacheWrite5m: t.write5m, cacheWrite1h: t.write1h, output: t.output }
}

const stopOf = (r: string | null | undefined): Stop =>
  r === 'refusal' ? 'refusal' : r === 'max_tokens' ? 'max_tokens' : r === 'tool_use' ? 'tool_use' : 'end'

/**
 * Claude, through the Messages API: structured outputs, prompt caching on the frozen system prompt
 * and the tools, effort, and server-side fallback where the model takes it.
 */
export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const
  constructor(private readonly client: AnthropicClient) {}

  private base(r: CallSettings) {
    return {
      model: r.model,
      max_tokens: r.maxTokens,
      ...fallbackOptions(r.model),
      ...(r.thinking === 'off' ? thinkingOff(r.model) : {}),
    }
  }

  /** Claude Haiku 4.5 has no effort parameter */
  private effort(model: string, effort: Effort | undefined): { effort?: Effort } {
    return effort && model !== 'claude-haiku-4-5' ? { effort } : {}
  }

  /** The frozen part carries the cache breakpoint; the per-call context follows it, uncached */
  private system(s: SystemPrompt): string | BetaTextBlockParam[] {
    if (s.cache === false && !s.context) return s.frozen
    return [
      { type: 'text', text: s.frozen, ...(s.cache === false ? {} : { cache_control: { type: 'ephemeral' as const } }) },
      ...(s.context ? [{ type: 'text' as const, text: s.context }] : []),
    ]
  }

  private opts(signal?: AbortSignal) { return signal ? { signal } : undefined }

  async structured<T>(r: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const res = await this.client.beta.messages.parse({
      ...this.base(r),
      output_config: { ...this.effort(r.model, r.effort), format: betaZodOutputFormat(r.schema as never) },
      system: this.system(r.system),
      messages: [{ role: 'user', content: r.user }],
    }, this.opts(r.signal))
    const usage = anthropicUsage(res.usage)
    if (usage) await r.meter(usage)
    return { stop: stopOf(res.stop_reason), data: (res.parsed_output as T | null | undefined) ?? null, detail: res.stop_details?.category ?? undefined }
  }

  async text(r: TextRequest): Promise<TextResult> {
    const res = await this.client.beta.messages.create({
      ...this.base(r),
      output_config: { ...this.effort(r.model, r.effort) },
      system: this.system(r.system),
      messages: [{ role: 'user', content: r.user }],
    }, this.opts(r.signal))
    const usage = anthropicUsage(res.usage)
    if (usage) await r.meter(usage)
    return { stop: stopOf(res.stop_reason), text: res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''), detail: res.stop_details?.category ?? undefined }
  }

  async chat(r: ChatRequest): Promise<ChatResult> {
    // The last tool carries the cache breakpoint, so tools and the frozen system prompt are cached
    const tools: BetaTool[] = r.tools.map((t, i) => ({
      name: t.name, description: t.description, input_schema: t.parameters as BetaTool['input_schema'],
      ...(i === r.tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
    }))
    const stream = this.client.beta.messages.stream({
      ...this.base(r),
      output_config: { ...this.effort(r.model, r.effort) },
      system: this.system(r.system),
      tools,
      messages: r.messages.map(toAnthropic),
    }, this.opts(r.signal))
    stream.on('text', (delta) => r.onText(delta))
    let message: BetaMessage
    try {
      message = await stream.finalMessage()
    } catch (err) {
      // Stopped or failed part-way: meter what had arrived
      const partial = anthropicUsage(stream.currentMessage?.usage)
      if (partial) await r.meter(partial)
      throw err
    }
    const usage = anthropicUsage(message.usage)
    if (usage) await r.meter(usage)
    const calls: ToolCall[] = message.content.filter((b): b is BetaToolUseBlock => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }))
    const text = message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('')
    return {
      stop: stopOf(message.stop_reason),
      text,
      calls,
      // The assistant turn goes back unchanged (thinking blocks included)
      assistant: { role: 'assistant', text, calls, native: { provider: 'anthropic', value: message.content } },
      detail: message.stop_details?.category ?? undefined,
    }
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    if (!this.client.models) return []
    const ids: string[] = []
    for await (const m of this.client.models.list({ limit: 100 }, this.opts(signal))) ids.push(m.id)
    return ids
  }
}

function toAnthropic(m: ChatMessage): BetaMessageParam {
  if (m.role === 'user') return { role: 'user', content: m.text }
  if (m.role === 'tool') {
    return { role: 'user', content: m.results.map((x) => ({ type: 'tool_result' as const, tool_use_id: x.id, content: x.content, ...(x.isError ? { is_error: true } : {}) })) }
  }
  if (m.native?.provider === 'anthropic') return { role: 'assistant', content: m.native.value as BetaMessage['content'] }
  // Earlier turns of the conversation are plain text
  if (!m.calls.length) return { role: 'assistant', content: m.text }
  // A turn from another provider (the user switched keys mid-chat): rebuilt from text and calls
  return {
    role: 'assistant',
    content: [
      ...(m.text ? [{ type: 'text' as const, text: m.text }] : []),
      ...m.calls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.input })),
    ],
  }
}
