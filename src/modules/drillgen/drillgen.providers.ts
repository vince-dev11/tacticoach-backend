// DRILLGEN-2 · one interface, three providers (owner, 1 Dec 2026: bake-off
// Claude Haiku 5.5 / GPT-6 Luna / Gemini 3.8 Flash). Switching is a setting:
// DRILLGEN_PROVIDER + DRILLGEN_MODEL. Keys stay on the server.
//
// Each adapter does the same four things:
//   1. sends SYSTEM as the cacheable prefix (Claude: an explicit cache_control
//      block; OpenAI and Gemini cache a repeated prefix by themselves);
//   2. forces the JSON schema with the provider's constrained decoding;
//   3. keeps reasoning ("thinking") off or at its lowest — it is billed as
//      output and this task does not need it;
//   4. returns the parsed JSON and the token counts (fresh in, cached in, out)
//      for the cost log.
// Request shapes from the providers' docs (read 1 Dec 2026); re-check them
// when a provider changes its API version.

import { env } from '../../config/env.js'

export type ProviderName = 'anthropic' | 'openai' | 'gemini'
export type Turn = { role: 'user' | 'assistant'; text: string }

export interface Usage {
  /** Input tokens billed at the full rate (not read from or written to the cache). */
  input: number
  /** Input tokens read from the cache. */
  cached: number
  /** Claude only: tokens written to the cache (billed a little above input). */
  cacheWrite: number
  /** Output tokens, including any thinking. */
  output: number
}

export interface ProviderResult {
  json: unknown
  usage: Usage
  model: string
  ms: number
}

export class DrillgenProviderError extends Error {
  constructor(message: string, public readonly retryable = true) {
    super(message)
    this.name = 'DrillgenProviderError'
  }
}

export interface CallOptions {
  provider: ProviderName
  model: string
  system: string
  turns: Turn[]
  schema: unknown
  /** Hard cap on output tokens (runaway protection). */
  maxOutput?: number
  timeoutMs?: number
  /** For tests. */
  fetchImpl?: typeof fetch
}

// 2,500 cut one German answer off in the 2 Dec bake-off (de-5); 4,000 leaves room for long-word languages.
// FOOTBALL-V2 (14 Dec 2026): up to 6 beats; a 10-player wing attack ran past 4,000 and was cut off three times.
// Only the tokens written are paid for, so the cap costs nothing on short drills.
// AI-CUTOFF (23 Dec 2026, live review): a 12-player build-up on a half pitch
// still ran past 6,000 — 8,000, and one shorter retry (drillgen.service.ts).
const DEFAULT_MAX_OUTPUT = 8000
const DEFAULT_TIMEOUT_MS = 70_000

/** The answer was cut off at the output cap (all three providers say it the same way). */
export const CUT_OFF = 'the answer was cut off (max tokens)'
export const isCutOff = (e: unknown): boolean => e instanceof DrillgenProviderError && e.message === CUT_OFF

export function providerKey(p: ProviderName): string | undefined {
  if (p === 'anthropic') return env.ANTHROPIC_API_KEY
  if (p === 'openai') return env.OPENAI_API_KEY
  return env.GEMINI_API_KEY
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // Some models wrap JSON in a fence even under a schema; take the outermost object.
    const a = text.indexOf('{')
    const b = text.lastIndexOf('}')
    if (a >= 0 && b > a) {
      try { return JSON.parse(text.slice(a, b + 1)) } catch { /* fall through */ }
    }
    throw new DrillgenProviderError('the model returned text that is not JSON', true)
  }
}

async function post(f: typeof fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<unknown> {
  let res: Response
  try {
    res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    throw new DrillgenProviderError(`request failed: ${(err as Error).message}`, true)
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    // Never echo headers or the key; the body is the provider's error message.
    throw new DrillgenProviderError(`provider answered ${res.status}: ${text.slice(0, 300)}`, res.status === 429 || res.status >= 500)
  }
  return res.json()
}

// ── Claude (Anthropic Messages API) ─────────────────────────────────────────
async function callAnthropic(o: CallOptions, key: string, f: typeof fetch) {
  const data = (await post(f, 'https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, {
    model: o.model,
    max_tokens: o.maxOutput ?? DEFAULT_MAX_OUTPUT,
    // No `temperature`: Claude 5.5 models refuse it ("deprecated for this model",
    // found on the first real call, 2 Dec 2026). The schema keeps the answer steady.
    system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }],
    messages: o.turns.map((t) => ({ role: t.role, content: t.text })),
    output_config: { format: { type: 'json_schema', schema: o.schema } },
  }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS)) as {
    content?: { type: string; text?: string }[]
    stop_reason?: string
    usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
  }
  if (data.stop_reason === 'max_tokens') throw new DrillgenProviderError(CUT_OFF, true)
  if (data.stop_reason === 'refusal') throw new DrillgenProviderError('the model refused this request', false)
  const text = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
  const u = data.usage ?? {}
  return {
    json: parseJson(text),
    usage: { input: u.input_tokens ?? 0, cached: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 },
  }
}

// ── OpenAI (Chat Completions, strict json_schema) ───────────────────────────
async function callOpenAi(o: CallOptions, key: string, f: typeof fetch) {
  const effort = env.DRILLGEN_OPENAI_REASONING // e.g. 'minimal' or 'low' on reasoning models; unset = not sent
  const data = (await post(f, 'https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${key}` }, {
    model: o.model,
    max_completion_tokens: o.maxOutput ?? DEFAULT_MAX_OUTPUT,
    messages: [{ role: 'system', content: o.system }, ...o.turns.map((t) => ({ role: t.role, content: t.text }))],
    response_format: { type: 'json_schema', json_schema: { name: 'drill', strict: true, schema: o.schema } },
    ...(effort ? { reasoning_effort: effort } : {}),
  }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS)) as {
    choices?: { message?: { content?: string; refusal?: string | null }; finish_reason?: string }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
  }
  const choice = data.choices?.[0]
  if (choice?.message?.refusal) throw new DrillgenProviderError('the model refused this request', false)
  if (choice?.finish_reason === 'length') throw new DrillgenProviderError(CUT_OFF, true)
  const u = data.usage ?? {}
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0
  return {
    json: parseJson(choice?.message?.content ?? ''),
    usage: { input: Math.max(0, (u.prompt_tokens ?? 0) - cached), cached, cacheWrite: 0, output: u.completion_tokens ?? 0 },
  }
}

// ── Gemini (generateContent, responseJsonSchema) ────────────────────────────
/** Lowest thinking per model generation: 2.5 takes a budget, 3.x a level. */
export function geminiThinking(model: string): Record<string, unknown> | undefined {
  if (/gemini-2\.5/.test(model)) return { thinkingBudget: 0 }
  if (/gemini-3/.test(model)) return { thinkingLevel: 'low' }
  return undefined
}

async function callGemini(o: CallOptions, key: string, f: typeof fetch) {
  const thinking = geminiThinking(o.model)
  const data = (await post(f, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:generateContent`, { 'x-goog-api-key': key }, {
    systemInstruction: { parts: [{ text: o.system }] },
    contents: o.turns.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })),
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: o.schema,
      temperature: 0.3,
      maxOutputTokens: o.maxOutput ?? DEFAULT_MAX_OUTPUT,
      ...(thinking ? { thinkingConfig: thinking } : {}),
    },
  }, o.timeoutMs ?? DEFAULT_TIMEOUT_MS)) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[]
    usageMetadata?: { promptTokenCount?: number; cachedContentTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }
  }
  const cand = data.candidates?.[0]
  if (cand?.finishReason === 'MAX_TOKENS') throw new DrillgenProviderError(CUT_OFF, true)
  // REVIEW-2026-12-03 (R7): a blocked answer is a refusal, not "not JSON".
  if (cand?.finishReason && ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(cand.finishReason)) {
    throw new DrillgenProviderError(`the model refused this request (${cand.finishReason})`, false)
  }
  const text = (cand?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('')
  const u = data.usageMetadata ?? {}
  const cached = u.cachedContentTokenCount ?? 0
  return {
    json: parseJson(text),
    usage: { input: Math.max(0, (u.promptTokenCount ?? 0) - cached), cached, cacheWrite: 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) },
  }
}

export async function callModel(o: CallOptions): Promise<ProviderResult> {
  const key = providerKey(o.provider)
  if (!key) throw new DrillgenProviderError(`${o.provider} is not configured`, false)
  const f = o.fetchImpl ?? fetch
  const t0 = Date.now()
  const r = o.provider === 'anthropic' ? await callAnthropic(o, key, f) : o.provider === 'openai' ? await callOpenAi(o, key, f) : await callGemini(o, key, f)
  return { ...r, model: o.model, ms: Date.now() - t0 }
}
