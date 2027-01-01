// Model abstraction for the Agent Engine.
//
// The engine talks to models only through ModelClient, in a provider-neutral
// message format. The model supplies intelligence; Colvy owns the engine,
// memory, actions, permissions and history. Adding another provider (or a
// locally hosted model) means adding one class here.

import Anthropic from '@anthropic-ai/sdk'
import { after } from 'next/server'
import { modelFor, modelForNow, trackAi, type AiJob } from '@/lib/ai-models'
import { guardTools } from './tool-schema'

export type NeutralBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: any }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean }

export type NeutralMessage = { role: 'user' | 'assistant'; content: NeutralBlock[] }

export type ToolSpec = { name: string; description: string; input_schema: any }

export type ModelRequest = {
  tier: 'fast' | 'smart'
  system: string
  /** Changes every call (time, live facts); sent after the cached system prompt. */
  systemLive?: string
  messages: NeutralMessage[]
  tools?: ToolSpec[]
  maxTokens?: number
  companyId?: string | null       // whose run this is, for the AI usage numbers
  job?: AiJob                     // bill and pick the model as this job instead of the tier's
}

export type ModelResponse = {
  text: string
  toolCalls: { id: string; name: string; input: any }[]
  content: NeutralBlock[]              // the assistant turn, to append to history
  stop: 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'
  usage: { in: number; out: number }
  model: string
  /** Streamed replies: where the time went, for the log. */
  timing?: { startedMs: number | null; textMs: number | null; thought: boolean; cachedIn: number }
}

export interface ModelClient {
  readonly provider: string
  generate(req: ModelRequest): Promise<ModelResponse>
  /** Like generate, but hands over the reply's text as it's written (the phone agent speaks it straight away). */
  generateStream?(req: ModelRequest, onText: (text: string) => void): Promise<ModelResponse>
  /** Have the system prompt and tools read ahead of the first request, so that one starts sooner. Never throws. */
  warm?(req: ModelRequest): Promise<void>
}

// Recording what a call used is a database write: nobody waits for it.
function inBackground(work: Promise<unknown>) {
  const p = work.catch(() => {})
  try { after(() => p) } catch { /* outside a request (tests, scripts): it simply runs */ }
}

// ── Anthropic ────────────────────────────────────────────────────────────────

function toAnthropic(messages: NeutralMessage[]): any[] {
  return messages.map(m => ({
    role: m.role,
    content: m.content.map(b => {
      if (b.type === 'text') return { type: 'text', text: b.text }
      if (b.type === 'tool_call') return { type: 'tool_use', id: b.id, name: b.name, input: b.input ?? {} }
      return { type: 'tool_result', tool_use_id: b.id, content: b.content, ...(b.isError ? { is_error: true } : {}) }
    }),
  }))
}

export class AnthropicModel implements ModelClient {
  readonly provider = 'anthropic'
  private client = new Anthropic()

  async generate(req: ModelRequest): Promise<ModelResponse> {
    // Picked per job on Platform admin → AI models (lib/ai-models.ts).
    const job: AiJob = req.job || (req.tier === 'smart' ? 'agent_smart' : 'agent_fast')
    const model = await modelFor(job)
    const response: any = await (this.client as any).beta.messages.create({
      ...this.params(req, model),
      // If a safety classifier declines, the API retries on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    })
    await trackAi(job, req.companyId, response)
    return this.parse(response, model)
  }

  async generateStream(req: ModelRequest, onText: (text: string) => void): Promise<ModelResponse> {
    const job: AiJob = req.job || (req.tier === 'smart' ? 'agent_smart' : 'agent_fast')
    const t0 = Date.now()
    const model = await modelForNow(job)
    const stream: any = (this.client as any).messages.stream(this.params(req, model))
    let startedMs: number | null = null, textMs: number | null = null
    stream.on('streamEvent', () => { startedMs ??= Date.now() - t0 })
    stream.on('text', (delta: string) => { if (delta) { textMs ??= Date.now() - t0; onText(delta) } })
    const response: any = await stream.finalMessage()
    inBackground(trackAi(job, req.companyId, response))
    return {
      ...this.parse(response, model),
      timing: {
        startedMs, textMs, cachedIn: Number(response.usage?.cache_read_input_tokens || 0),
        thought: (response.content || []).some((b: any) => b.type === 'thinking' || b.type === 'redacted_thinking'),
      },
    }
  }

  async warm(req: ModelRequest): Promise<void> {
    const job: AiJob = req.job || (req.tier === 'smart' ? 'agent_smart' : 'agent_fast')
    try {
      // max_tokens 0: the prompt is read and kept (up to its cache_control
      // mark), and nothing is written back.
      const response: any = await (this.client as any).messages.create(
        { ...this.params({ ...req, systemLive: undefined, messages: [{ role: 'user', content: [{ type: 'text', text: 'warmup' }] }] }, await modelForNow(job)), max_tokens: 0 },
        { maxRetries: 0, timeout: 10_000 },
      )
      await trackAi(job, req.companyId, response)
    } catch (e: any) { console.warn('[ai] could not read the prompt ahead', e?.status || '', String(e?.message || e).slice(0, 200)) }
  }

  private params(req: ModelRequest, model: string) {
    return {
      model,
      max_tokens: req.maxTokens || 8000,
      // Agent steps are short decisions; low effort keeps a customer waiting less.
      output_config: { effort: 'low' },
      // The role prompt + tools are identical every step of a run — cache them.
      // A live part that changes each turn goes after the cached block, so it
      // doesn't stop the stable part being reused.
      system: [
        { type: 'text', text: req.system, cache_control: { type: 'ephemeral' } },
        ...(req.systemLive ? [{ type: 'text', text: req.systemLive }] : []),
      ],
      // Last check on every schema (engine, phone agent, learning…): one the
      // provider would refuse fails the whole request. Outside tools (x_…) that
      // can't be repaired are left out; Colvy's own are repaired.
      ...(req.tools?.length ? { tools: guardTools(req.tools, { isOutside: n => n.startsWith('x_') }).tools } : {}),
      messages: toAnthropic(req.messages),
    }
  }

  private parse(response: any, model: string): ModelResponse {
    const content: NeutralBlock[] = []
    const toolCalls: ModelResponse['toolCalls'] = []
    for (const b of response.content || []) {
      if (b.type === 'text' && b.text) content.push({ type: 'text', text: b.text })
      if (b.type === 'tool_use') {
        content.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input })
        toolCalls.push({ id: b.id, name: b.name, input: b.input })
      }
    }
    const stopMap: Record<string, ModelResponse['stop']> = { end_turn: 'end', tool_use: 'tool_use', max_tokens: 'max_tokens', refusal: 'refusal' }
    return {
      text: content.filter(b => b.type === 'text').map(b => (b as any).text).join('').trim(),
      toolCalls,
      content,
      stop: stopMap[response.stop_reason] || 'other',
      usage: { in: Number(response.usage?.input_tokens || 0), out: Number(response.usage?.output_tokens || 0) },
      model: response.model || model,
    }
  }
}

/** The configured model client. One place to switch providers. */
export function getModelClient(): ModelClient {
  return new AnthropicModel()
}
