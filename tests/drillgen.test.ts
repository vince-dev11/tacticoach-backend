// DRILLGEN-2 (1 Dec 2026): the AI drill generator's server side. The model
// is never called for real here: fetch is stubbed per provider.
// Design: docs/ai/AI_Drill_Generator_Review_2026-12-01.md
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { dbMock } from './setup.js'
import { getApp, accessToken, authHeaders } from './helpers.js'
import { env } from '../src/config/env.js'
import { callModel, geminiThinking } from '../src/modules/drillgen/drillgen.providers.js'
import { costMicroUsd, priceFor } from '../src/modules/drillgen/drillgen.pricing.js'
import { DRILL_RESPONSE_SCHEMA, DrillResponse, toDrillSpec } from '../src/modules/drillgen/drillgen.schema.js'
import { PROMPT_VERSION, SYSTEM, repairMessage, userMessage } from '../src/modules/drillgen/drillgen.prompt.js'
import { MOMENTS, PROBLEMS, PROBLEM_IDS } from '../src/modules/drillgen/drillgen.library.js'
import { redactNames, summarise, spentToday, UNPRICED_CALL_MICRO } from '../src/modules/drillgen/drillgen.service.js'
import { resetRepairMemory } from '../src/modules/drillgen/drillgen.routes.js'
import type { Entitlements } from '../src/lib/entitlements.js'
import { aiCredits, allowanceFor, planHasAi, AI_TRIAL_CREDITS, FAILED_REFUND_CAP } from '../src/lib/ai-credits.js'

// AI-CREDITS: the route asks the coach's plan; tests choose it.
const getEntitlements = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/entitlements.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/entitlements.js')>()),
  getEntitlements,
}))
const on = (slug: string | null, editorAccess = true): Entitlements => ({
  editorAccess, playerAccess: false, plan: slug ? { id: 1, name: slug, slug } : null,
  viaClub: false, viaCollaboration: false, isClubOwner: false,
  subscriptionStatus: slug === 'free' ? 'free_trial' : 'active', expiresAt: null, trialEndsAt: null,
})

const mutableEnv = env as unknown as Record<string, string | number | undefined>

/** A complete, valid model answer (the 4v2 rondo). */
const ANSWER = {
  status: 'ready',
  questions: [],
  assumed: ['12 x 12 m square'],
  drill: {
    family: 'rondo', home: 4, away: 2, neutral: 0, gk: 0, len: 12, wid: 12, goals: 'none', ball: 'home:1',
    beats: [
      { note: 'Pass away from the pressure', acts: [
        { do: 'pass', by: 'home:1', to: 'home:2', type: 'auto', kind: 'none', start: 'beat' },
        { do: 'press', by: 'away:2', to: 'home:2', type: 'auto', kind: 'none', start: 'beat' },
      ] },
    ],
  },
  sheet: { title: '4v2 rondo', objective: 'Keep the ball under pressure', organisation: '12 x 12 m, 4 outside, 2 inside', coachingPoints: ['Open your body before the ball arrives', 'Pass away from the presser'], progression: 'Two touches', regression: 'Make the square bigger' },
}

const okResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response

function anthropicBody(answer: unknown = ANSWER) {
  return { content: [{ type: 'text', text: JSON.stringify(answer) }], stop_reason: 'end_turn', usage: { input_tokens: 400, output_tokens: 700, cache_read_input_tokens: 3600, cache_creation_input_tokens: 0 } }
}

describe('DRILLGEN-2 · providers: schema forced, prompt cached, thinking off, tokens counted', () => {
  beforeEach(() => {
    mutableEnv.ANTHROPIC_API_KEY = 'test-anthropic'
    mutableEnv.OPENAI_API_KEY = 'test-openai'
    mutableEnv.GEMINI_API_KEY = 'test-gemini'
  })
  afterEach(() => {
    mutableEnv.ANTHROPIC_API_KEY = undefined
    mutableEnv.OPENAI_API_KEY = undefined
    mutableEnv.GEMINI_API_KEY = undefined
  })
  const call = (provider: 'anthropic' | 'openai' | 'gemini', model: string, body: unknown) => {
    const f = vi.fn(async () => okResponse(body))
    return { f, run: () => callModel({ provider, model, system: SYSTEM, turns: [{ role: 'user', text: 'hi' }], schema: DRILL_RESPONSE_SCHEMA, fetchImpl: f as unknown as typeof fetch }) }
  }
  const sent = (f: ReturnType<typeof vi.fn>) => {
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    return { url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) }
  }

  it('Claude: system prompt marked for caching, JSON schema in output_config, usage read', async () => {
    const { f, run } = call('anthropic', 'claude-haiku-5-5', anthropicBody())
    const r = await run()
    const s = sent(f)
    expect(s.url).toBe('https://api.anthropic.com/v1/messages')
    expect(s.headers['x-api-key']).toBe('test-anthropic')
    expect(s.body.system[0]).toMatchObject({ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } })
    expect(s.body.output_config.format).toEqual({ type: 'json_schema', schema: DRILL_RESPONSE_SCHEMA })
    expect(s.body.thinking).toBeUndefined()
    // Claude 5.5 refuses `temperature` (first real call, 2 Dec 2026).
    expect(s.body.temperature).toBeUndefined()
    expect(r.usage).toEqual({ input: 400, cached: 3600, cacheWrite: 0, output: 700 })
    expect(DrillResponse.parse(r.json).drill.family).toBe('rondo')
  })

  it('OpenAI: strict json_schema; cached tokens are not billed twice', async () => {
    const { f, run } = call('openai', 'gpt-6-luna', { choices: [{ message: { content: JSON.stringify(ANSWER) }, finish_reason: 'stop' }], usage: { prompt_tokens: 4000, completion_tokens: 650, prompt_tokens_details: { cached_tokens: 3584 } } })
    const r = await run()
    const s = sent(f)
    expect(s.headers.authorization).toBe('Bearer test-openai')
    expect(s.body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'drill', strict: true, schema: DRILL_RESPONSE_SCHEMA } })
    expect(s.body.messages[0]).toEqual({ role: 'system', content: SYSTEM })
    expect(r.usage).toEqual({ input: 416, cached: 3584, cacheWrite: 0, output: 650 })
  })

  it('Gemini: key in a header (never the URL), JSON schema, lowest thinking, thoughts counted and dropped', async () => {
    const body = { candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: JSON.stringify(ANSWER) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 4000, cachedContentTokenCount: 3000, candidatesTokenCount: 600, thoughtsTokenCount: 50 } }
    const { f, run } = call('gemini', 'gemini-3.8-flash', body)
    const r = await run()
    const s = sent(f)
    expect(s.url).not.toContain('test-gemini')
    expect(s.headers['x-goog-api-key']).toBe('test-gemini')
    expect(s.body.generationConfig.responseJsonSchema).toEqual(DRILL_RESPONSE_SCHEMA)
    expect(s.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' })
    expect(r.usage).toEqual({ input: 1000, cached: 3000, cacheWrite: 0, output: 650 })
    expect(DrillResponse.parse(r.json).status).toBe('ready')
    expect(geminiThinking('gemini-2.5-flash')).toEqual({ thinkingBudget: 0 })
  })

  it('a cut-off answer, a refusal or a provider error is an error, not a drill', async () => {
    await expect(call('anthropic', 'claude-haiku-5-5', { ...anthropicBody(), stop_reason: 'max_tokens' }).run()).rejects.toThrow(/cut off/)
    await expect(call('anthropic', 'claude-haiku-5-5', { ...anthropicBody(), stop_reason: 'refusal' }).run()).rejects.toThrow(/refused/)
    const f = vi.fn(async () => ({ ok: false, status: 529, text: async () => 'overloaded' }) as unknown as Response)
    await expect(callModel({ provider: 'anthropic', model: 'claude-haiku-5-5', system: SYSTEM, turns: [], schema: {}, fetchImpl: f as unknown as typeof fetch })).rejects.toThrow(/529/)
  })

  it('no key, no call', async () => {
    mutableEnv.OPENAI_API_KEY = undefined
    const f = vi.fn()
    await expect(callModel({ provider: 'openai', model: 'gpt-6-luna', system: SYSTEM, turns: [], schema: {}, fetchImpl: f as unknown as typeof fetch })).rejects.toThrow(/not configured/)
    expect(f).not.toHaveBeenCalled()
  })
})

describe('DRILLGEN-2 · cost', () => {
  const drill = { input: 1500, cached: 4000, cacheWrite: 0, output: 1000 }
  it('a drill on Haiku 5.5 costs well under a tenth of a cent', () => {
    // 1500 × 0.10 + 4000 × 0.01 + 1000 × 0.50 = 690 micro-dollars
    expect(costMicroUsd('claude-haiku-5-5', drill)).toBe(690)
  })
  it('Gemini 3.8 Flash doubles on 1 January 2027', () => {
    expect(priceFor('gemini-3.8-flash', new Date('2026-12-31T23:00:00Z'))!.output).toBe(3.75)
    expect(priceFor('gemini-3.8-flash', new Date('2027-01-01T00:00:00Z'))!.output).toBe(7.5)
  })
  it('an unknown model is never guessed', () => {
    expect(costMicroUsd('some-new-model', drill)).toBeNull()
  })
})

describe('DRILLGEN-2 · the answer format', () => {
  it('flat and strict: every object lists all its fields as required, no extra keys, no unions', () => {
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return
      const n = node as Record<string, unknown>
      if (n.type === 'object') {
        expect(n.additionalProperties).toBe(false)
        expect([...(n.required as string[])].sort()).toEqual(Object.keys(n.properties as object).sort())
      }
      expect(Array.isArray(n.type)).toBe(false)
      expect(n.anyOf).toBeUndefined()
      for (const v of Object.values(n)) walk(v)
    }
    walk(DRILL_RESPONSE_SCHEMA)
  })

  it('reads the flat answer into the engine’s spec: press targets, unused fields dropped, enums in any case', () => {
    const answer = structuredClone(ANSWER)
    answer.drill.family = 'Rondo'
    ;(answer.drill.beats[0].acts[0] as { type: string }).type = 'Feet'
    const spec = toDrillSpec(DrillResponse.parse(answer).drill)
    expect(spec.family).toBe('rondo')
    expect(spec.phases[0].acts).toEqual([
      { do: 'pass', by: 'home:1', to: 'home:2', type: 'feet' },
      { do: 'press', by: 'away:2', on: 'home:2' },
    ])
    expect(spec.phases[0].note).toBe('Pass away from the pressure')
  })

  it('the long side comes first whatever order the model used', () => {
    const d = { ...ANSWER.drill, len: 20, wid: 30 }
    expect(toDrillSpec(DrillResponse.parse({ ...ANSWER, drill: d }).drill).area).toEqual({ len: 30, wid: 20 })
  })
})

describe('DRILLGEN-2 · the prompt', () => {
  it('the cached part has nothing per request, day or coach in it, and a version', () => {
    expect(SYSTEM).not.toMatch(/\$\{|\d{4}-\d{2}-\d{2}T/)
    expect(PROMPT_VERSION).toMatch(/^dg-\d{4}-\d{2}-\d{2}/)
    expect(SYSTEM).toMatch(/never write coordinates/i)
    expect(SYSTEM).toMatch(/Never infer the playing format from age/)
  })

  it('the request names the coach’s language and tonight’s numbers', () => {
    const m = userMessage({ prompt: "4'e 2 rondo", lang: 'tr', ctx: { country: 'TR', format: '8v8', age: 'u13', outfield: 12, gk: 1 } })
    expect(m).toContain('Turkish')
    expect(m).toContain('12 outfield players')
    expect(m).toContain('1 goalkeeper')
    expect(m).toContain("Request: 4'e 2 rondo")
  })

  it('DRILLGEN-4 · the form’s taps reach the AI: practice type, space and minutes', () => {
    const m = userMessage({ prompt: 'Press after losing the ball', lang: 'en', ctx: { topic: 'pressing', space: 'medium', minutes: 15, outfield: 12, gk: 1 } })
    expect(m).toContain('Practice type: pressing')
    expect(m).toContain('Space: medium, about 20-30 m')
    expect(m).toContain('Time for this practice: 15 minutes')
  })

  it('a repair lists the engine’s findings and asks for only those to be fixed', () => {
    const m = repairMessage({ previous: ANSWER, issues: [{ code: 'TRIGGER', msg: 'away:1 presses home:3 with no trigger', phase: 2 }] })
    expect(m).toContain('- TRIGGER (beat 2): away:1 presses home:3 with no trigger')
    expect(m).toMatch(/only these problems fixed/)
  })
})

describe('DRILLGEN-6 · coach-facing words and creativity (prompt dg-2026-12-02b)', () => {
  it('the coach never reads player refs or home/away; US coaches read yards; drills stay in metres', () => {
    expect(PROMPT_VERSION).toBe('dg-2026-12-23b')
    expect(SYSTEM).toMatch(/never player refs \("home:1"\) or the words home\/away\/neutral/)
    expect(SYSTEM).toMatch(/yards for US English, metres otherwise\); the drill fields always stay in metres/)
    expect(SYSTEM).toMatch(/gender-neutral/)
    expect(userMessage({ prompt: 'a rondo', lang: 'en-US', ctx: {} })).toMatch(/yards/)
  })
  it('asks for one clever rule that serves the objective, simple to set up, looking like the game', () => {
    expect(SYSTEM).toMatch(/one clever rule or twist that brings out the objective/)
    expect(SYSTEM).toMatch(/each changes ONE real constraint/)
  })
  it('DRILLGEN-7 · the Brazilian coach’s review: show sideways for the ball, and no offside runs a beat early', () => {
    expect(SYSTEM).toMatch(/moves sideways or diagonally into the passer's view/)
    expect(SYSTEM).toMatch(/run in behind goes in the SAME beat as the pass into space/)
  })
  it('creativity never replaces asking: with the squad size unknown and no numbers, it must ask (de-5, fr-5 drew in the 2 Dec run)', () => {
    expect(SYSTEM).toMatch(/status MUST be "ask": never guess the squad size/)
    // …but any number in the request is enough (en-3, en-us-1, pt-5 asked needlessly on 3 Dec).
    expect(SYSTEM).toMatch(/Any number counts: a format/)
  })
  it('the answer has room for long-word languages (one German answer was cut off at 2,500 tokens)', async () => {
    mutableEnv.ANTHROPIC_API_KEY = 'test-anthropic'
    const f = vi.fn(async () => okResponse(anthropicBody()))
    await callModel({ provider: 'anthropic', model: 'claude-haiku-5-5', system: SYSTEM, turns: [{ role: 'user', text: 'hi' }], schema: DRILL_RESPONSE_SCHEMA, fetchImpl: f as unknown as typeof fetch })
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).max_tokens).toBe(8000)
    mutableEnv.ANTHROPIC_API_KEY = undefined
  })
})

describe('DRILLGEN-7 step 3 · the video shows the idea (purpose, marks, focus, one question)', () => {
  it('the schema asks for them, and they reach the engine trimmed; an old-style answer without them still reads', () => {
    const drill = (DRILL_RESPONSE_SCHEMA as { properties: { drill: { properties: Record<string, unknown>; required: string[] } } }).properties.drill
    expect(drill.required).toEqual(expect.arrayContaining(['purpose', 'marks']))
    const withTeach = { ...ANSWER, drill: { ...ANSWER.drill, purpose: ' Pass away from the pressure ', marks: ['halfway', 'halfway'], beats: ANSWER.drill.beats.map((b) => ({ ...b, focus: 'home:2', question: 'Where is the free player?' })) } }
    const spec = toDrillSpec(DrillResponse.parse(withTeach).drill)
    expect(spec.purpose).toBe('Pass away from the pressure')
    expect(spec.marks).toEqual(['halfway'])
    expect(spec.phases[0]).toMatchObject({ focus: 'home:2', question: 'Where is the free player?' })
    const old = toDrillSpec(DrillResponse.parse(ANSWER).drill)
    expect(old.purpose).toBeUndefined()
    expect(old.marks).toBeUndefined()
  })
  it('the prompt tells the story: purpose, focus, ONE question, marks', () => {
    expect(SYSTEM).toMatch(/"purpose" \(drill, max 70 characters/)
    expect(SYSTEM).toMatch(/"question" \(ONE beat only/)
    expect(SYSTEM).toMatch(/"marks" \(drill\)/)
  })
})

describe('REVIEW-2026-12-03 · the second-opinion review (Gemini, 3 Dec)', () => {
  beforeEach(() => {
    dbMock.user.findUnique.mockResolvedValue({ accountType: 'coach', role: 'owner', email: 'o@test.dev' } as never)
  })
  const outcome = async (payload: Record<string, unknown>) => {
    const app = await getApp()
    return app.inject({ method: 'POST', url: '/api/drillgen/outcome', headers: authHeaders(await accessToken()), payload })
  }

  it('R1 · "failed" gives a credit back only for the caller’s undecided first answer that was repaired', async () => {
    const at = new Date('2026-12-03T10:00:00Z')
    dbMock.aiGeneration.findMany.mockResolvedValue([{ id: 5, createdAt: at }] as never)
    dbMock.aiGeneration.count.mockResolvedValueOnce(0 as never) // no repair after it
    dbMock.aiGeneration.updateMany.mockResolvedValue({ count: 1 } as never)
    expect((await outcome({ ids: [5], outcome: 'failed' })).json()).toEqual({ updated: 0 })
    const where = (dbMock.aiGeneration.findMany.mock.calls.at(-1)![0] as { where: Record<string, unknown> }).where
    expect(where).toMatchObject({ id: { in: [5] }, userId: 1, repair: false, status: 'ready', outcome: null })
    dbMock.aiGeneration.count.mockResolvedValueOnce(1 as never) // repaired within the window
    expect((await outcome({ ids: [5], outcome: 'failed' })).json()).toEqual({ updated: 1 })
  })

  it('R3 · a kept drill with a repair counts once in the usage numbers', () => {
    const row = (over: Record<string, unknown>) => ({ createdAt: new Date(), model: 'm', status: 'ready', repair: false, outcome: null, costMicroUsd: 1, tokensIn: 0, tokensCached: 0, tokensCacheWrite: 0, tokensOut: 0, ms: 1, ...over }) as never
    const [u] = summarise([row({ outcome: 'kept' }), row({ repair: true, outcome: 'kept' })], () => 'all')
    expect(u).toMatchObject({ drills: 1, repairs: 1, kept: 1 })
  })

  it('R5 · short names are matched only as written, so "de", "al", "in" stay words; answers and kit are cleaned too', () => {
    expect(redactNames('Rondo de 5 con Al y Jo', ['Al', 'Jo', 'De'])).toBe('Rondo de 5 con a player y a player')
    expect(redactNames('give it to MARCUS', ['Marcus'])).toBe('give it to a player')
  })

  it('R6 · a call with no known price still counts against the daily cap', async () => {
    dbMock.aiGeneration.aggregate.mockResolvedValue({ _sum: { costMicroUsd: 1000 } } as never)
    dbMock.aiGeneration.count.mockResolvedValue(2 as never)
    expect(await spentToday()).toBe(1000 + 2 * UNPRICED_CALL_MICRO)
  })

  it('R7 · a Gemini answer blocked for safety is a refusal, not "not JSON"', async () => {
    mutableEnv.GEMINI_API_KEY = 'test-gemini'
    const f = vi.fn(async () => okResponse({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }))
    await expect(callModel({ provider: 'gemini', model: 'gemini-3.8-flash', system: SYSTEM, turns: [{ role: 'user', text: 'hi' }], schema: DRILL_RESPONSE_SCHEMA, fetchImpl: f as unknown as typeof fetch })).rejects.toThrow(/refused this request \(SAFETY\)/)
    mutableEnv.GEMINI_API_KEY = undefined
  })
})

describe('DRILLGEN-2 · names never leave the server', () => {
  it('replaces squad names as whole words, in any case and any alphabet', () => {
    const out = redactNames('Ali and Şükrü press, ayşe covers; Alison stays', ['Ali', 'Şükrü', 'Ayşe'])
    expect(out).toBe('a player and a player press, a player covers; Alison stays')
  })
})

describe('DRILLGEN-2 · the route', () => {
  // AI-SWITCH: aiDrills = the owner switched AI drills on for this user in Admin.
  const caller = (accountType: 'coach' | 'player' | 'parent' = 'coach', role: 'user' | 'owner' = 'owner', email = 'coach@test.dev', aiDrills = true) =>
    dbMock.user.findUnique.mockResolvedValue({ accountType, role, email, aiDrills } as never)
  const post = async (payload: Record<string, unknown>) => {
    const app = await getApp()
    return app.inject({ method: 'POST', url: '/api/drillgen/generate', headers: authHeaders(await accessToken()), payload })
  }
  const body = { prompt: '4v2 rondo, 12x12', lang: 'en', ctx: { outfield: 6, gk: 0 } }

  beforeEach(() => {
    mutableEnv.DRILLGEN_PROVIDER = 'anthropic'
    mutableEnv.DRILLGEN_MODEL = 'claude-haiku-5-5'
    mutableEnv.ANTHROPIC_API_KEY = 'test-anthropic'
    caller('coach', 'owner')
    dbMock.aiGeneration.aggregate.mockResolvedValue({ _sum: { costMicroUsd: 0 } } as never)
    dbMock.aiGeneration.create.mockResolvedValue({} as never)
    dbMock.aiGeneration.count.mockResolvedValue(0 as never)
    dbMock.squadPlayer.findMany.mockResolvedValue([] as never)
    getEntitlements.mockResolvedValue(on('pro'))
    resetRepairMemory()
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(anthropicBody())))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    mutableEnv.ANTHROPIC_API_KEY = undefined
  })

  it('AI-SWITCH: no test-coach list — a coach the owner has not switched on is refused even if DRILLGEN_TESTERS names them', async () => {
    getEntitlements.mockResolvedValue(on('pro'))
    caller('coach', 'user', 'tester@club.com', false)
    mutableEnv.DRILLGEN_TESTERS = 'tester@club.com'
    const res = await post(body)
    expect(res.statusCode).toBe(403)
    expect(res.json().code).toBe('ai_not_enabled')
    mutableEnv.DRILLGEN_TESTERS = undefined
  })

  it('tokens and cost are the owner’s only: a coach gets the drill and the generation id, nothing else', async () => {
    dbMock.aiGeneration.create.mockResolvedValue({ id: 77 } as never)
    const owner = (await post(body)).json()
    expect(owner.meta).toMatchObject({ generationId: 77, costMicroUsd: 426, model: 'claude-haiku-5-5' })
    caller('coach', 'user', 'coach@club.com')
    const coach = (await post(body)).json()
    expect(coach.status).toBe('ready')
    expect(coach.meta).toEqual({ generationId: 77 })
  })

  it('/access tells the board whether to show the AI button', async () => {
    const app = await getApp()
    const get = async () => (await app.inject({ method: 'GET', url: '/api/drillgen/access', headers: authHeaders(await accessToken()) })).json()
    expect(await get()).toEqual({ enabled: true, allowed: true, owner: true, credits: { cost: 1, allowance: null, used: 0, left: null, period: 'unlimited', resetsAt: null } })
    caller('coach', 'user')
    getEntitlements.mockResolvedValue(on(null, false))
    expect(await get()).toEqual({ enabled: true, allowed: false, owner: false })
  })

  it('AI-SWITCH (owner, 19 Dec 2026): only users the owner switched on get AI — on any plan; everyone else sees nothing, paid or not', async () => {
    const app = await getApp()
    const get = async () => (await app.inject({ method: 'GET', url: '/api/drillgen/access', headers: authHeaders(await accessToken()) })).json()
    // Not switched on: nothing, even on Pro — no button, no locked button
    for (const plan of ['free', 'basic', 'pro', 'club-10']) {
      caller('coach', 'user', 'coach@test.dev', false)
      getEntitlements.mockResolvedValue(on(plan))
      expect(await get()).toEqual({ enabled: true, allowed: false, owner: false })
      expect((await post(body)).statusCode).toBe(403)
    }
    // Switched on: Basic, Pro and Club use their plan's credits
    for (const [plan, n] of [['basic', 20], ['pro', 100], ['club-10', 75]] as const) {
      caller('coach', 'user', 'coach@test.dev', true)
      getEntitlements.mockResolvedValue(on(plan))
      expect(await get()).toMatchObject({ allowed: true, credits: { allowance: n } })
      expect((await post(body)).statusCode).toBe(200)
    }
    // Switched on while on the free trial: Pro's 100 a month
    getEntitlements.mockResolvedValue(on('free'))
    expect(await get()).toMatchObject({ allowed: true, credits: { allowance: 100, period: 'month' } })
    // Switched on but no access any more (trial ended, plan lapsed): nothing
    getEntitlements.mockResolvedValue(on(null, false))
    expect((await get()).allowed).toBe(false)
  })

  it('Keep / Discard is recorded on the caller’s own generations only', async () => {
    dbMock.aiGeneration.updateMany.mockResolvedValue({ count: 2 } as never)
    const app = await getApp()
    const res = await app.inject({ method: 'POST', url: '/api/drillgen/outcome', headers: authHeaders(await accessToken()), payload: { ids: [5, 6], outcome: 'kept' } })
    expect(res.json()).toEqual({ updated: 2 })
    expect(dbMock.aiGeneration.updateMany.mock.calls[0][0]).toEqual({ where: { id: { in: [5, 6] }, userId: 1 }, data: { outcome: 'kept' } })
    dbMock.aiGeneration.findMany.mockResolvedValue([] as never)
    const failed = await app.inject({ method: 'POST', url: '/api/drillgen/outcome', headers: authHeaders(await accessToken()), payload: { ids: [5], outcome: 'failed' } })
    expect(failed.statusCode).toBe(200)
    const bad = await app.inject({ method: 'POST', url: '/api/drillgen/outcome', headers: authHeaders(await accessToken()), payload: { ids: [5], outcome: 'maybe' } })
    expect(bad.statusCode).toBe(422)
  })

  it('/usage is for the owner only', async () => {
    dbMock.aiGeneration.findMany.mockResolvedValue([] as never)
    const app = await getApp()
    const get = async () => app.inject({ method: 'GET', url: '/api/drillgen/usage?days=7', headers: authHeaders(await accessToken()) })
    expect((await get()).statusCode).toBe(200)
    caller('coach', 'user')
    expect((await get()).statusCode).toBe(403)
  })

  it('AI-LIVE (19 Dec 2026): no DRILLGEN_ENABLED / DRILLGEN_OPEN needed for a switched-on coach', async () => {
    mutableEnv.DRILLGEN_OPEN = undefined
    caller('coach', 'user')
    getEntitlements.mockResolvedValue(on('basic'))
    expect((await post(body)).statusCode).toBe(200)
  })

  it('AI-CUTOFF (23 Dec 2026): an answer cut off at the cap is asked again once, shorter, instead of failing', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(okResponse({ ...anthropicBody(), stop_reason: 'max_tokens' }))
      .mockResolvedValueOnce(okResponse(anthropicBody()))
    vi.stubGlobal('fetch', f)
    const res = await post(body)
    expect(res.statusCode).toBe(200)
    expect(res.json().status).toBe('ready')
    expect(f).toHaveBeenCalledTimes(2)
    const second = JSON.parse(String((f.mock.calls[1] as unknown as [string, RequestInit])[1].body))
    expect(JSON.stringify(second.messages)).toContain('too long and was cut off')
    // cut off twice: the coach gets the usual "try again", not a crash
    f.mockReset().mockResolvedValue(okResponse({ ...anthropicBody(), stop_reason: 'max_tokens' }))
    expect((await post(body)).statusCode).toBe(503)
  })

  it('REPAIR-LEN (24 Dec 2026): a repair issue message up to 500 characters is accepted (was 200 → 422)', async () => {
    dbMock.aiGeneration.findFirst.mockResolvedValue({ id: 41 } as never)
    const long = 'x'.repeat(480)
    const res = await post({ ...body, repair: { generationId: 41, previous: {}, issues: [{ code: 'SUCCESS_FIRST', msg: long }] } })
    expect(res.statusCode).toBe(200)
    expect((await post({ ...body, repair: { generationId: 41, previous: {}, issues: [{ code: 'X', msg: 'x'.repeat(501) }] } })).statusCode).toBe(422)
  })

  it('players and parents never reach it (the root guard)', async () => {
    caller('player', 'user')
    expect((await post(body)).json().code).toBe('PLAYER_ACCOUNT')
    caller('parent', 'user')
    expect((await post(body)).json().code).toBe('PARENT_ACCOUNT')
  })

  it('a ready drill comes back as the engine’s spec, with the words and the cost; the log keeps no prompt', async () => {
    const res = await post(body)
    expect(res.statusCode).toBe(200)
    const out = res.json()
    expect(out.status).toBe('ready')
    expect(out.spec.family).toBe('rondo')
    expect(out.sheet.coachingPoints).toHaveLength(2)
    expect(out.meta.costMicroUsd).toBe(426) // 400 × 0.10 + 3600 × 0.01 + 700 × 0.50
    const logged = dbMock.aiGeneration.create.mock.calls[0][0].data as Record<string, unknown>
    expect(logged).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-5-5', status: 'ready', lang: 'en', tokensOut: 700 })
    expect(JSON.stringify(logged)).not.toContain('rondo, 12x12')
  })

  it('SEC-2026-12-03 S1 · a repair is free only for the caller’s own recent first answer, and only once', async () => {
    const repair = (generationId: number) => post({ ...body, repair: { generationId, previous: ANSWER, issues: [{ code: 'PASS_LANE', msg: 'x' }] } })
    // Not theirs, too old, already a repair, or not a drill: the lookup finds nothing.
    dbMock.aiGeneration.findFirst.mockResolvedValue(null as never)
    const refused = await repair(99)
    expect(refused.statusCode).toBe(409)
    expect(refused.json().code).toBe('repair_refused')
    const where = (dbMock.aiGeneration.findFirst.mock.calls.at(-1)![0] as { where: Record<string, unknown> }).where
    expect(where).toMatchObject({ id: 99, userId: 1, repair: false, status: 'ready' })
    // Its own recent first answer: one repair, then no more.
    dbMock.aiGeneration.findFirst.mockResolvedValue({ id: 12 } as never)
    expect((await repair(12)).statusCode).toBe(200)
    expect((await repair(12)).statusCode).toBe(409)
    // No generation named at all: a 422, not a free drill.
    expect((await post({ ...body, repair: { previous: ANSWER, issues: [{ code: 'X', msg: 'x' }] } })).statusCode).toBe(422)
  })

  it('a squad name typed into the prompt is not sent to the provider', async () => {
    dbMock.squadPlayer.findMany.mockResolvedValue([{ name: 'Jamie Vardy' }] as never)
    await post({ ...body, prompt: 'Rondo where Jamie presses first' })
    const sentBody = String(((globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body)
    expect(sentBody).not.toContain('Jamie')
    expect(sentBody).toContain('Rondo where a player presses first')
  })

  it('questions come back when something must be asked', async () => {
    const ask = { ...ANSWER, status: 'ask', questions: [{ field: 'count', text: 'How many players tonight?', options: ['8', '10', '12'] }] }
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(anthropicBody(ask))))
    const out = (await post({ ...body, prompt: 'Something on pressing' })).json()
    expect(out.status).toBe('ask')
    expect(out.questions[0].field).toBe('count')
  })

  it('a repair sends the previous answer and the findings back in the same conversation', async () => {
    dbMock.aiGeneration.findFirst.mockResolvedValue({ id: 31 } as never)
    await post({ ...body, repair: { generationId: 31, previous: ANSWER, issues: [{ code: 'TRIGGER', msg: 'no trigger', phase: 1 }] } })
    const sentBody = JSON.parse(String(((globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body))
    expect(sentBody.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(sentBody.messages[2].content).toContain('TRIGGER')
    expect(dbMock.aiGeneration.create.mock.calls[0][0].data).toMatchObject({ repair: true })
  })

  it('busy once the day’s spend cap is reached; a provider failure is a 503, not a crash', async () => {
    dbMock.aiGeneration.aggregate.mockResolvedValue({ _sum: { costMicroUsd: 5_000_000 } } as never)
    expect((await post(body)).json().code).toBe('ai_busy')
    dbMock.aiGeneration.aggregate.mockResolvedValue({ _sum: { costMicroUsd: 0 } } as never)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, text: async () => 'boom' }) as unknown as Response))
    const res = await post(body)
    expect(res.statusCode).toBe(503)
    expect(res.json().code).toBe('ai_unavailable')
    // The owner sees the provider's reason; a coach does not.
    expect(res.json().detail).toMatch(/provider answered 500: boom/)
    caller('coach', 'user', 'coach@club.com')
    expect((await post(body)).json().detail).toBeUndefined()
  })

  it('an unreadable answer is reported, not drawn', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(anthropicBody({ status: 'ready' }))))
    expect((await post(body)).json().status).toBe('invalid')
  })

  it('DRILLGEN-5 · no description is fine once a practice type is chosen; the AI is told to design a typical one', async () => {
    const res = await post({ ...body, prompt: '', ctx: { ...body.ctx, topic: 'rondo' } })
    expect(res.statusCode).toBe(200)
    const sent = String(((globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit).body)
    expect(sent).toContain('no description: design a good, typical practice of this type')
    expect(sent).toContain('Practice type: rondo')
    // …but with neither a description nor a type, there is nothing to go on.
    expect((await post({ ...body, prompt: '' })).statusCode).toBe(422)
  })

  it('a too-short prompt is a 422 with a clear message', async () => {
    const res = await post({ ...body, prompt: 'x' })
    expect(res.statusCode).toBe(422)
  })
})

describe('AI-CREDITS · what each plan includes and where a coach stands', () => {
  beforeEach(() => {
    dbMock.aiGeneration.count.mockResolvedValue(0 as never)
  })

  it('AI-ACCESS-2: no AI on the trial; Basic 20, Pro 100, Club 75 a coach, a month; nothing without access; the owner is not counted', () => {
    expect(AI_TRIAL_CREDITS).toBe(0)
    expect(allowanceFor(on('free')).allowance).toBe(0)
    expect(allowanceFor(on('basic'))).toEqual({ allowance: 20, period: 'month' })
    expect(planHasAi(on('free'))).toBe(false)
    expect(planHasAi(on('basic'))).toBe(true)
    expect(planHasAi(on('pro'))).toBe(true)
    expect(planHasAi(on('club-10'))).toBe(true)
    expect(planHasAi(on('owner'))).toBe(true)
    expect(planHasAi(on('pro', false))).toBe(false)
    expect(allowanceFor(on('pro'))).toEqual({ allowance: 100, period: 'month' })
    for (const club of ['club-5', 'club-10', 'club-20']) expect(allowanceFor(on(club))).toEqual({ allowance: 75, period: 'month' })
    expect(allowanceFor(on('pro', false))).toEqual({ allowance: 0, period: 'none' })
    expect(allowanceFor(on(null))).toEqual({ allowance: 0, period: 'none' })
    expect(allowanceFor(on('owner'))).toEqual({ allowance: null, period: 'unlimited' })
  })

  it('a month counts drills shown since the 1st (UTC), not repairs or questions; resets on the next 1st', async () => {
    getEntitlements.mockResolvedValue(on('pro'))
    dbMock.aiGeneration.count.mockResolvedValueOnce(4 as never).mockResolvedValueOnce(0 as never)
    const c = await aiCredits(1, { owner: false }, new Date('2026-12-15T10:00:00Z'))
    expect(c).toEqual({ cost: 1, allowance: 100, used: 4, left: 96, period: 'month', resetsAt: '2027-01-01T00:00:00.000Z' })
    const where = (dbMock.aiGeneration.count.mock.calls[0][0] as { where: Record<string, unknown> }).where
    expect(where).toEqual({ userId: 1, status: 'ready', repair: false, createdAt: { gte: new Date('2026-12-01T00:00:00Z') } })
  })

  it('a drill the checks refused after its repair is given back, but only up to the cap', async () => {
    getEntitlements.mockResolvedValue(on('pro'))
    dbMock.aiGeneration.count.mockResolvedValueOnce(40 as never).mockResolvedValueOnce(30 as never)
    const c = await aiCredits(1, { owner: false })
    expect(c.used).toBe(40 - FAILED_REFUND_CAP)
  })

  it('the trial has no AI credits; the plan alone decides (no test-coach top-up, AI-LIVE)', async () => {
    getEntitlements.mockResolvedValue(on('free'))
    expect((await aiCredits(1, { owner: false })).allowance).toBe(0)
  })

  it('out of credits: 402 with a clear message and the numbers; a repair still goes through; the owner is never stopped', async () => {
    mutableEnv.DRILLGEN_PROVIDER = 'anthropic'
    mutableEnv.DRILLGEN_MODEL = 'claude-haiku-5-5'
    mutableEnv.ANTHROPIC_API_KEY = 'test-anthropic'
    dbMock.aiGeneration.aggregate.mockResolvedValue({ _sum: { costMicroUsd: 0 } } as never)
    dbMock.aiGeneration.create.mockResolvedValue({} as never)
    dbMock.squadPlayer.findMany.mockResolvedValue([] as never)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(anthropicBody())))
    dbMock.user.findUnique.mockResolvedValue({ accountType: 'coach', role: 'user', email: 'c@test.dev', aiDrills: true } as never)
    getEntitlements.mockResolvedValue(on('pro'))
    dbMock.aiGeneration.count.mockImplementation((async (a: { where: { outcome?: string } }) => (a.where.outcome ? 0 : 100)) as never)
    const app = await getApp()
    const send = async (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/drillgen/generate', headers: authHeaders(await accessToken()), payload })
    const out = await send({ prompt: '4v2 rondo', lang: 'en', ctx: {} })
    expect(out.statusCode).toBe(402)
    expect(out.json()).toMatchObject({ code: 'ai_credits_out', credits: { allowance: 100, used: 100, left: 0 } })
    expect(out.json().message).toMatch(/renew on the 1st/)
    dbMock.aiGeneration.findFirst.mockResolvedValue({ id: 41 } as never)
    const repair = await send({ prompt: '4v2 rondo', lang: 'en', ctx: {}, repair: { generationId: 41, previous: {}, issues: [{ code: 'PASS_LANE', msg: 'x' }] } })
    expect(repair.statusCode).toBe(200)
    dbMock.user.findUnique.mockResolvedValue({ accountType: 'coach', role: 'owner', email: 'o@test.dev' } as never)
    expect((await send({ prompt: '4v2 rondo', lang: 'en', ctx: {} })).statusCode).toBe(200)
    vi.unstubAllGlobals()
    mutableEnv.ANTHROPIC_API_KEY = undefined
  })

  it('a ready drill comes back with the coach’s credits after it', async () => {
    mutableEnv.ANTHROPIC_API_KEY = 'test-anthropic'
    mutableEnv.DRILLGEN_PROVIDER = 'anthropic'
    mutableEnv.DRILLGEN_MODEL = 'claude-haiku-5-5'
    dbMock.aiGeneration.aggregate.mockResolvedValue({ _sum: { costMicroUsd: 0 } } as never)
    dbMock.aiGeneration.create.mockResolvedValue({ id: 9 } as never)
    dbMock.squadPlayer.findMany.mockResolvedValue([] as never)
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(anthropicBody())))
    dbMock.user.findUnique.mockResolvedValue({ accountType: 'coach', role: 'user', email: 'c@test.dev', aiDrills: true } as never)
    getEntitlements.mockResolvedValue(on('pro'))
    dbMock.aiGeneration.count.mockImplementation((async (a: { where: { outcome?: string } }) => (a.where.outcome ? 0 : 3)) as never)
    const app = await getApp()
    const res = await app.inject({ method: 'POST', url: '/api/drillgen/generate', headers: authHeaders(await accessToken()), payload: { prompt: '4v2 rondo', lang: 'en', ctx: {} } })
    expect(res.json().credits).toMatchObject({ allowance: 100, used: 3, left: 97, period: 'month' })
    vi.unstubAllGlobals()
    mutableEnv.ANTHROPIC_API_KEY = undefined
  })
})

describe('DRILLGEN-2 · the owner’s usage numbers', () => {
  const row = (over: Record<string, unknown>) => ({ createdAt: new Date('2026-12-01T10:00:00Z'), model: 'claude-haiku-5-5', status: 'ready', repair: false, outcome: null, costMicroUsd: 400, tokensIn: 500, tokensCached: 3500, tokensCacheWrite: 0, tokensOut: 700, ms: 1000, ...over })
  it('counts drills, repairs, asks, failures, kept and discarded, and adds up tokens and cost', () => {
    const [u] = summarise([
      row({ outcome: 'kept' }),
      row({ repair: true, costMicroUsd: 300, ms: 3000 }),
      row({ outcome: 'discarded' }),
      row({ status: 'ask', costMicroUsd: 100 }),
      row({ status: 'error', costMicroUsd: null, tokensIn: 0, tokensCached: 0, tokensOut: 0, ms: 0 }),
    ] as never, () => 'all')
    expect(u).toMatchObject({ calls: 5, drills: 2, repairs: 1, asks: 1, failed: 1, kept: 1, discarded: 1, costMicroUsd: 1200, tokensOut: 2800 })
    expect(u.avgMs).toBe(1200)
  })
})

describe('DRILLGEN-8 · winning the ball (the Brazilian coach: the press never won it)', () => {
  it('tackle and intercept are read into the engine’s acts', () => {
    const answer = structuredClone(ANSWER)
    answer.drill.beats.push({ note: 'Win it back', acts: [
      { do: 'Tackle', by: 'away:2', to: 'home:2', type: 'auto', kind: 'none', start: 'beat' },
    ] } as never)
    answer.drill.beats.push({ note: 'Cut it out', acts: [
      { do: 'pass', by: 'home:1', to: 'home:3', type: 'auto', kind: 'none', start: 'beat' },
      { do: 'intercept', by: 'away:1', to: '', type: 'auto', kind: 'none', start: 'beat' },
    ] } as never)
    const spec = toDrillSpec(DrillResponse.parse(answer).drill)
    expect(spec.phases[1].acts).toEqual([{ do: 'tackle', by: 'away:2', on: 'home:2' }])
    expect(spec.phases[2].acts[1]).toEqual({ do: 'intercept', by: 'away:1' })
  })

  it('the prompt teaches showing the ball being won', () => {
    expect(SYSTEM).toMatch(/- tackle:/)
    expect(SYSTEM).toMatch(/- intercept:/)
    expect(SYSTEM).toMatch(/Winning the ball/)
    expect(PROMPT_VERSION).toBe('dg-2026-12-23b')
  })
})

describe('DRILLGEN-10 · the Brazilian coach’s second review: press as a unit, passes that break lines', () => {
  it('the prompt asks for one presser per beat (the engine moves the unit) and line-breaking passes', () => {
    expect(SYSTEM).toMatch(/Pressing is a team action/)
    expect(SYSTEM).toMatch(/Passes break lines/)
    expect(SYSTEM).toMatch(/"lofted" only to switch play/)
  })
})

describe('DRILLGEN-11 · the AI starts from the football problem (brief 2026-12-03-ai-tactical-layer)', () => {
  it('the library: every moment has problems, ids are unique, every entry says how BOTH teams win', () => {
    for (const m of MOMENTS) expect(PROBLEMS.some((p) => p.moment === m), m).toBe(true)
    expect(new Set(PROBLEMS.map((p) => p.id)).size).toBe(PROBLEMS.length)
    for (const p of PROBLEMS) expect(p.aims, p.id).toMatch(/;/)
    expect(PROBLEM_IDS).toContain('other')
  })

  it('the prompt carries the library and asks for the problem first and both teams\' aims', () => {
    expect(SYSTEM).toMatch(/Start from the football problem/)
    for (const p of PROBLEMS) expect(SYSTEM).toContain(`- ${p.id}:`)
    expect(SYSTEM).toMatch(/Both teams must have a way to win/)
    expect(SYSTEM).toMatch(/rules \(2-4 short lines\)/)
  })

  it('the schema asks for moment, problem, rules and success; an older answer without them still reads', () => {
    const d = DRILL_RESPONSE_SCHEMA as unknown as { properties: { drill: { properties: Record<string, unknown> }; sheet: { properties: Record<string, unknown> } } }
    expect(Object.keys(d.properties.drill.properties)).toEqual(expect.arrayContaining(['moment', 'problem']))
    expect(Object.keys(d.properties.sheet.properties)).toEqual(expect.arrayContaining(['rules', 'success']))
    const parsed = DrillResponse.parse(ANSWER)
    expect(parsed.sheet.rules).toEqual([])
    const full = DrillResponse.parse({ ...ANSWER, drill: { ...ANSWER.drill, moment: 'OutOfPossession', problem: 'pressTogether' }, sheet: { ...ANSWER.sheet, rules: ['Defenders score after winning it'], success: '4 regains in 10' } })
    expect(full.drill.moment).toBe('outOfPossession')
    expect(full.sheet.success).toBe('4 regains in 10')
  })
})

describe('DRILLGEN-11 step 2 · the counter-target and the reset moment', () => {
  it('the schema asks for both; toDrillSpec drops "none" and "", keeps the rest', () => {
    const d = DRILL_RESPONSE_SCHEMA as unknown as { properties: { drill: { properties: Record<string, unknown> } } }
    expect(Object.keys(d.properties.drill.properties)).toEqual(expect.arrayContaining(['counter', 'reset']))
    const plain = toDrillSpec(DrillResponse.parse(ANSWER).drill)
    expect(plain.counter).toBeUndefined()
    expect(plain.reset).toBeUndefined()
    const full = toDrillSpec(DrillResponse.parse({ ...ANSWER, drill: { ...ANSWER.drill, counter: 'Gates', reset: '  Swap roles after 4 goes ' } }).drill)
    expect(full.counter).toBe('gates')
    expect(full.reset).toBe('Swap roles after 4 goes')
  })

  it('the prompt explains both, and that a box with goals already has one at each end', () => {
    expect(SYSTEM).toMatch(/"counter" \(drill\)/)
    expect(SYSTEM).toMatch(/"reset" \(drill/)
    expect(SYSTEM).toMatch(/a goal at EACH end/)
  })
})

describe('AUDIT-2026-12-07 #9 · offside as the coach wants it', () => {
  it('"auto" leaves it to the engine; "on" / "off" are passed through', () => {
    expect(toDrillSpec(DrillResponse.parse(ANSWER).drill).offside).toBeUndefined()
    expect(toDrillSpec(DrillResponse.parse({ ...ANSWER, drill: { ...ANSWER.drill, offside: 'Off' } }).drill).offside).toBe(false)
    expect(toDrillSpec(DrillResponse.parse({ ...ANSWER, drill: { ...ANSWER.drill, offside: 'on' } }).drill).offside).toBe(true)
    expect(SYSTEM).toMatch(/"offside" \(drill\)/)
  })
})

describe('FOOTBALL-V2 · cross, cover, block and the problem reach the engine (Brazilian coach, blind review, Dec 2026)', () => {
  it('the new acts are read into the engine’s acts; the problem is passed on', () => {
    const answer = structuredClone(ANSWER)
    answer.drill.problem = 'pressTogether' as never
    answer.drill.beats.push({ note: 'Press, cover, block', acts: [
      { do: 'press', by: 'away:1', to: 'home:2', type: 'auto', kind: 'none', start: 'beat' },
      { do: 'Cover', by: 'away:2', to: 'away:1', type: 'auto', kind: 'none', start: 'beat' },
      { do: 'block', by: 'away:3', to: 'home:3', type: 'auto', kind: 'none', start: 'beat' },
    ] } as never)
    answer.drill.beats.push({ note: 'Deliver it', acts: [
      { do: 'cross', by: 'home:1', to: 'home:2', type: 'auto', kind: 'none', start: 'beat' },
      { do: 'run', by: 'home:3', to: 'farPost', type: 'auto', kind: 'none', start: 'pass' },
    ] } as never)
    const spec = toDrillSpec(DrillResponse.parse(answer).drill)
    expect(spec.problem).toBe('pressTogether')
    expect(spec.phases[1].acts).toEqual([
      { do: 'press', by: 'away:1', on: 'home:2' },
      { do: 'cover', by: 'away:2', on: 'away:1' },
      { do: 'block', by: 'away:3', on: 'home:3' },
    ])
    expect(spec.phases[2].acts).toEqual([{ do: 'cross', by: 'home:1', to: 'home:2' }, { do: 'run', by: 'home:3', to: 'farPost', start: 'pass' }])
  })

  it('the prompt teaches the new words, the cycle and up to 6 beats', () => {
    for (const w of ['- cross:', '- cover:', '- block:', 'nearPost', 'leftHalf', 'Beats (drill.beats, 1-6)', 'tackle or intercept']) expect(SYSTEM).toContain(w)
    expect(PROMPT_VERSION).toBe('dg-2026-12-23b')
  })

  it('the response schema offers the new acts', () => {
    const acts = (DRILL_RESPONSE_SCHEMA as { properties: { drill: { properties: { beats: { items: { properties: { acts: { items: { properties: { do: { enum: string[] } } } } } } } } } } }).properties.drill.properties.beats.items.properties.acts.items.properties.do.enum
    expect(acts).toEqual(expect.arrayContaining(['cross', 'cover', 'block']))
  })
})

describe('AI-REVIEW-1218-3 · words a little too long are trimmed, not a failed drill', () => {
  it('a 130-character title, 6 coaching points and 7 rules still read; they are cut to size', () => {
    const answer = structuredClone(ANSWER)
    answer.sheet.title = 'T'.repeat(130)
    answer.sheet.coachingPoints = ['a', 'b', 'c', 'd', 'e', 'f']
    ;(answer.sheet as { rules?: string[] }).rules = ['1', '2', '3', '4', '5', '6', '7']
    answer.assumed = Array.from({ length: 10 }, (_, i) => `assumed ${i}`)
    const r = DrillResponse.safeParse(answer)
    expect(r.success).toBe(true)
    if (!r.success) return
    expect(r.data.sheet.title).toHaveLength(120)
    expect(r.data.sheet.coachingPoints).toEqual(['a', 'b', 'c', 'd'])
    expect(r.data.sheet.rules).toHaveLength(5)
    expect(r.data.assumed).toHaveLength(8)
  })
})
