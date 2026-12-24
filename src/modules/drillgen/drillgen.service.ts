// DRILLGEN-2 · one generation: hide names → ask the model → read the answer →
// log the cost. The football checks run in the browser on the engine
// (tacticoach-frontend/src/drillgen); when they refuse a drill the client
// sends the findings back once (`repair`) and the model fixes only those.

import { db } from '../../config/database.js'
import { env } from '../../config/env.js'
import { captureError } from '../../lib/observability.js'
import { planHasAi } from '../../lib/ai-credits.js'
import { getEntitlements } from '../../lib/entitlements.js'
import { costMicroUsd } from './drillgen.pricing.js'
import { PROMPT_VERSION, SYSTEM, repairMessage, userMessage, type RepairIn, type RequestIn } from './drillgen.prompt.js'
import { callModel, DrillgenProviderError, isCutOff, type ProviderName, type Turn, type Usage } from './drillgen.providers.js'
import { DRILL_RESPONSE_SCHEMA, DrillResponse, toDrillSpec, type DrillSpecOut } from './drillgen.schema.js'

export interface GenerateIn extends RequestIn {
  repair?: RepairIn
}

export type GenerateOut =
  | {
      status: 'ready'
      spec: DrillSpecOut
      /** The model's answer as sent, for a repair round-trip. */
      raw: unknown
      assumed: string[]
      sheet: DrillResponse['sheet']
      meta: Meta
    }
  | { status: 'ask'; questions: DrillResponse['questions']; meta: Meta }
  | { status: 'invalid'; message: string; meta: Meta }

export interface Meta {
  provider: ProviderName
  model: string
  promptVersion: string
  usage: Usage
  costMicroUsd: number | null
  ms: number
  /** The ai_generations row, so the coach's Keep / Discard can be recorded on it. */
  generationId: number | null
}

/**
 * Names never leave the server (19 Oct plan, section 6): any squad player's
 * name the coach typed is replaced before the prompt goes to the provider.
 * Whole words, any case, any script; longest names first so "Ana Maria"
 * goes before "Ana".
 */
export function redactNames(text: string, names: readonly string[]): string {
  const list = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length)
  let out = text
  for (const n of list) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // REVIEW-2026-12-03 (R5): a short name ("Al", "Jo", "De") is matched only
    // as written, capitalised, so the words "al", "de", "in" in a coach's
    // Spanish, Portuguese or German stay words. Longer names: any case.
    const flags = n.length <= 3 ? 'gu' : 'giu'
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, flags), 'a player')
  }
  return out
}

async function squadNames(userId: number): Promise<string[]> {
  const rows = await db.squadPlayer.findMany({ where: { userId }, select: { name: true } }).catch(() => [] as { name: string }[])
  return rows.flatMap((r) => [r.name, ...r.name.split(/\s+/)])
}

/** Today's AI spend so far (UTC day), micro-dollars. */
export async function spentToday(now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const agg = await db.aiGeneration.aggregate({ where: { createdAt: { gte: start } }, _sum: { costMicroUsd: true } })
  // REVIEW-2026-12-03 (R6): a call to a model we have no price for still counts against the cap.
  const unpriced = await db.aiGeneration.count({ where: { createdAt: { gte: start }, costMicroUsd: null } })
  return (agg._sum.costMicroUsd ?? 0) + unpriced * UNPRICED_CALL_MICRO
}

/** What an unpriced call is assumed to cost against the daily cap: 1 cent (Haiku drills cost ~0.12 cents). */
export const UNPRICED_CALL_MICRO = 10_000

export function overDailyCap(spentMicro: number): boolean {
  return spentMicro >= env.DRILLGEN_DAILY_USD * 1_000_000
}

export interface GenerateDeps {
  provider?: ProviderName
  model?: string
  fetchImpl?: typeof fetch
  /** Skip the database (the bake-off script). */
  noLog?: boolean
  names?: string[]
}

/** AI-CUTOFF: the one retry after a cut-off answer. */
export const SHORTER = 'Your last answer was too long and was cut off. Answer again, shorter: at most 5 beats, at most 4 acts a beat, at most 5 "assumed" lines, 3 rules, and short sentences.'

export async function generateDrill(userId: number, input: GenerateIn, deps: GenerateDeps = {}): Promise<GenerateOut> {
  const provider = deps.provider ?? env.DRILLGEN_PROVIDER
  const model = deps.model ?? env.DRILLGEN_MODEL
  const names = deps.names ?? (deps.noLog ? [] : await squadNames(userId))
  // REVIEW-2026-12-03 (R5): names are taken out of everything the coach typed — the answers and the kit too.
  const req: RequestIn = {
    ...input,
    prompt: redactNames(input.prompt, names),
    ...(input.answers ? { answers: Object.fromEntries(Object.entries(input.answers).map(([k, v]) => [k, redactNames(v, names)])) } : {}),
    ...(input.ctx?.kit ? { ctx: { ...input.ctx, kit: redactNames(input.ctx.kit, names) } } : {}),
  }
  const turns: Turn[] = [{ role: 'user', text: userMessage(req) }]
  if (input.repair) {
    turns.push({ role: 'assistant', text: JSON.stringify(input.repair.previous) })
    turns.push({ role: 'user', text: repairMessage(input.repair) })
  }

  const log = async (status: string, usage: Usage, cost: number | null, ms: number, issues?: string): Promise<number | null> => {
    if (deps.noLog) return null
    // Awaited for the id (Keep / Discard is recorded on it); a failed log never fails the drill.
    return db.aiGeneration
      .create({
        data: {
          userId, provider, model, promptVersion: PROMPT_VERSION, lang: input.lang, status, repair: !!input.repair,
          tokensIn: usage.input, tokensCached: usage.cached, tokensCacheWrite: usage.cacheWrite, tokensOut: usage.output,
          costMicroUsd: cost, ms, issues: issues ? issues.slice(0, 500) : null,
        },
        select: { id: true },
      })
      .then((row) => row.id)
      .catch((err: unknown) => { captureError(err, { source: 'drillgen.log' }); return null })
  }

  let res
  try {
    try {
      res = await callModel({ provider, model, system: SYSTEM, turns, schema: DRILL_RESPONSE_SCHEMA, fetchImpl: deps.fetchImpl })
    } catch (err) {
      // AI-CUTOFF (23 Dec 2026): a long answer ran out of room. Ask once more,
      // shorter, instead of telling the coach the AI could not answer.
      if (!isCutOff(err)) throw err
      await log('error', { input: 0, cached: 0, cacheWrite: 0, output: 0 }, null, 0, 'PROVIDER: cut off, retried shorter')
      const last = turns[turns.length - 1]
      const shorter: Turn[] = [...turns.slice(0, -1), { ...last, text: `${last.text}

${SHORTER}` }]
      res = await callModel({ provider, model, system: SYSTEM, turns: shorter, schema: DRILL_RESPONSE_SCHEMA, fetchImpl: deps.fetchImpl })
    }
  } catch (err) {
    await log('error', { input: 0, cached: 0, cacheWrite: 0, output: 0 }, null, 0, err instanceof DrillgenProviderError ? `PROVIDER: ${err.message}`.slice(0, 200) : 'CRASH')
    throw err
  }
  const cost = costMicroUsd(res.model, res.usage)
  const meta = (generationId: number | null): Meta => ({ provider, model: res.model, promptVersion: PROMPT_VERSION, usage: res.usage, costMicroUsd: cost, ms: res.ms, generationId })
  const parsed = DrillResponse.safeParse(res.json)
  if (!parsed.success) {
    return { status: 'invalid', message: 'The AI answer could not be read.', meta: meta(await log('invalid', res.usage, cost, res.ms, 'SHAPE')) }
  }
  const r = parsed.data
  if (r.status === 'ask' && r.questions.length) {
    return { status: 'ask', questions: r.questions, meta: meta(await log('ask', res.usage, cost, res.ms)) }
  }
  const id = await log('ready', res.usage, cost, res.ms, input.repair ? input.repair.issues.map((i) => i.code).join(',') : undefined)
  return { status: 'ready', spec: toDrillSpec(r.drill), raw: res.json, assumed: r.assumed, sheet: r.sheet, meta: meta(id) }
}

// ── Who may use it, and the owner's numbers ──────────────────────────────────

/**
 * Who may use it (AI-SWITCH, owner, 19 Dec 2026: "it should not show to all
 * users"): the owner always; anyone else only when the owner has switched AI
 * drills on for them in Admin → Users (`users.ai_drills`) AND they can use the
 * editor (an active plan or the trial). Everyone else sees nothing at all.
 * Credits come from their plan; switched on while on the free trial (no AI in
 * the plan) they get Pro's monthly credits (`boost`).
 * `upgrade` stays in the answer for the app, and is now always false.
 */
export async function drillgenAccess(userId: number): Promise<{ allowed: boolean; owner: boolean; upgrade: boolean; boost: boolean }> {
  const me = await db.user.findUnique({ where: { id: userId }, select: { role: true, aiDrills: true } })
  const owner = me?.role === 'owner'
  if (owner) return { allowed: true, owner, upgrade: false, boost: false }
  if (!me?.aiDrills) return { allowed: false, owner, upgrade: false, boost: false }
  const ent = await getEntitlements(userId)
  if (!ent.editorAccess) return { allowed: false, owner, upgrade: false, boost: false }
  return { allowed: true, owner, upgrade: false, boost: !planHasAi(ent) }
}

/** What a non-owner sees of the meta: no tokens, no cost (owner, 1 Dec 2026). */
export function publicMeta(m: Meta): Pick<Meta, 'generationId'> {
  return { generationId: m.generationId }
}

export interface UsageRow {
  key: string
  calls: number
  /** First answers (not repairs) that came back as a drill. */
  drills: number
  repairs: number
  asks: number
  failed: number
  kept: number
  discarded: number
  costMicroUsd: number
  tokensIn: number
  tokensCached: number
  tokensOut: number
  avgMs: number
}

type GenRow = {
  createdAt: Date; model: string; status: string; repair: boolean; outcome: string | null
  costMicroUsd: number | null; tokensIn: number; tokensCached: number; tokensCacheWrite: number; tokensOut: number; ms: number
}

export function summarise(rows: GenRow[], keyOf: (r: GenRow) => string): UsageRow[] {
  const by = new Map<string, UsageRow & { msSum: number }>()
  for (const r of rows) {
    const k = keyOf(r)
    const u = by.get(k) ?? { key: k, calls: 0, drills: 0, repairs: 0, asks: 0, failed: 0, kept: 0, discarded: 0, costMicroUsd: 0, tokensIn: 0, tokensCached: 0, tokensOut: 0, avgMs: 0, msSum: 0 }
    u.calls++
    if (r.repair) u.repairs++
    else if (r.status === 'ready') u.drills++
    if (r.status === 'ask') u.asks++
    if (r.status === 'invalid' || r.status === 'error') u.failed++
    // REVIEW-2026-12-03 (R3): Keep / Discard marks the first answer AND its repair;
    // count the drill once, on its first answer.
    if (!r.repair && r.outcome === 'kept') u.kept++
    if (!r.repair && r.outcome === 'discarded') u.discarded++
    u.costMicroUsd += r.costMicroUsd ?? 0
    u.tokensIn += r.tokensIn + r.tokensCacheWrite
    u.tokensCached += r.tokensCached
    u.tokensOut += r.tokensOut
    u.msSum += r.ms
    by.set(k, u)
  }
  return [...by.values()].map(({ msSum, ...u }) => ({ ...u, avgMs: u.calls ? Math.round(msSum / u.calls) : 0 }))
}

export async function usageReport(days: number, now = new Date()) {
  const since = new Date(now.getTime() - days * 86_400_000)
  const rows = await db.aiGeneration.findMany({
    where: { createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, createdAt: true, model: true, status: true, repair: true, outcome: true, lang: true, issues: true,
      costMicroUsd: true, tokensIn: true, tokensCached: true, tokensCacheWrite: true, tokensOut: true, ms: true,
      user: { select: { email: true } },
    },
  })
  return {
    days,
    totals: summarise(rows, () => 'all')[0] ?? null,
    byDay: summarise(rows, (r) => r.createdAt.toISOString().slice(0, 10)).sort((a, b) => (a.key < b.key ? 1 : -1)),
    byModel: summarise(rows, (r) => r.model),
    recent: rows.slice(0, 40).map((r) => ({
      id: r.id, at: r.createdAt, model: r.model, status: r.status, repair: r.repair, outcome: r.outcome, lang: r.lang, issues: r.issues,
      costMicroUsd: r.costMicroUsd, tokensIn: r.tokensIn + r.tokensCacheWrite, tokensCached: r.tokensCached, tokensOut: r.tokensOut, ms: r.ms, email: r.user.email,
    })),
  }
}
