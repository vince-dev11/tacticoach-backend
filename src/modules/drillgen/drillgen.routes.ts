// POST /api/drillgen/generate — the AI drill generator (DRILLGEN-2, 1 Dec 2026).
//
//   body  { prompt, lang, ctx?: { country, format, age, outfield, gk, kit }, answers?, repair?: { previous, issues } }
//   200   { status: 'ready', spec, raw, assumed, sheet, meta }
//       | { status: 'ask', questions, meta }
//       | { status: 'invalid', message, meta }
//   404   DRILLGEN_ENABLED is not 'true'
//   403   not the owner or a listed tester (DRILLGEN_TESTERS) while DRILLGEN_OPEN is not 'true'
//   402   ai_credits_out: the coach's AI credits for this period are used up
//         (a repair round is never refused: it is part of the drill already paid for)
//   503   the daily AI spend cap is reached, or the provider failed
//   meta  tokens and cost for the OWNER only; anyone else gets { generationId }
//
// GET  /api/drillgen/access   { enabled, allowed, owner, credits } — whether to show the AI button,
//                             and what a drill costs and how many credits are left (AI-CREDITS)
// POST /api/drillgen/outcome  { ids, outcome: 'kept' | 'discarded' | 'failed' } — the coach's Keep /
//                             Discard, or 'failed' when the checks refused the drill after its repair
//                             (gives the credit back, capped: lib/ai-credits.ts)
// GET  /api/drillgen/usage?days=30  owner only — tokens and cost per day and per model
//
// Coaches and clubs only: the root player guard is deny-by-default and this
// path is NOT on its allow-list (players and parents never reach AI). Keep it.
// The drill is checked by the engine in the browser; `repair` carries the
// engine's findings back once.

import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { authGuard } from '../../middleware/auth-guard.js'
import { db } from '../../config/database.js'
import { env } from '../../config/env.js'
import { DRILLGEN_LANGS, SPACES, TOPICS } from './drillgen.prompt.js'
import { DrillgenProviderError } from './drillgen.providers.js'
import { drillgenAccess, generateDrill, overDailyCap, publicMeta, spentToday, usageReport } from './drillgen.service.js'
import { requireOwner } from '../../middleware/owner-guard.js'
import { aiCredits, canAfford } from '../../lib/ai-credits.js'

const Body = z.object({
  // DRILLGEN-5 (owner): the description is optional once a practice type is chosen.
  prompt: z.string().trim().max(500, 'Keep it under 500 characters.').default(''),
  lang: z.enum(DRILLGEN_LANGS).default('en'),
  ctx: z.object({
    topic: z.enum(TOPICS).optional(),
    space: z.enum(SPACES).optional(),
    minutes: z.number().int().min(5).max(90).optional(),
    country: z.string().max(2).optional(),
    format: z.string().max(8).optional(),
    age: z.string().max(10).optional(),
    outfield: z.number().int().min(1).max(40).optional(),
    gk: z.number().int().min(0).max(4).optional(),
    kit: z.string().max(200).optional(),
  }).default({}),
  answers: z.record(z.string().max(20), z.string().max(60)).optional(),
  repair: z.object({
    // SEC-2026-12-03 (S1): the generation being repaired — the caller's own,
    // recent, first answer, repaired at most once. Without it a client could
    // send `repair` with any text and get drills free of credits.
    generationId: z.number().int().positive(),
    previous: z.unknown(),
    issues: z.array(z.object({ code: z.string().max(30), msg: z.string().max(200), phase: z.number().int().optional() })).min(1).max(20),
  }).optional(),
}).refine((b) => b.prompt.length >= 3 || !!b.ctx.topic, { message: 'Describe the practice in a few words, or choose a practice type.', path: ['prompt'] })


/** How long after its first answer a drill may be repaired. */
const REPAIR_WINDOW_MS = 15 * 60 * 1000
/** Generations already repaired (one repair each), with when they may be forgotten. One process: fine for one box. */
const repaired = new Map<number, number>()
function markRepaired(id: number, now = Date.now()): boolean {
  for (const [k, until] of repaired) if (until < now) repaired.delete(k)
  if (repaired.has(id)) return false
  repaired.set(id, now + REPAIR_WINDOW_MS)
  return true
}
/** For tests. */
export function resetRepairMemory() { repaired.clear() }

// 20 an hour in production (scripts and abuse); loose elsewhere so local runs work.
const HOURLY = process.env.NODE_ENV === 'production' ? 20 : process.env.NODE_ENV === 'test' ? 10_000 : 1_000

export async function drillgenRoutes(app: FastifyInstance) {
  app.post('/generate', {
    preHandler: authGuard,
    config: {
      rateLimit: {
        max: HOURLY,
        timeWindow: '1 hour',
        hook: 'preHandler',
        keyGenerator: (req: FastifyRequest) => String((req.user as { sub?: number } | undefined)?.sub ?? req.ip),
      },
    },
  }, async (request, reply) => {
    if (env.DRILLGEN_ENABLED !== 'true') {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Not found' })
    }
    const userId = (request.user as { sub: number }).sub
    const access = await drillgenAccess(userId)
    if (!access.allowed) {
      return reply.status(403).send(access.upgrade
        ? { statusCode: 403, error: 'Forbidden', code: 'ai_needs_plan', message: 'AI drills come with every paid plan: Basic, Pro and Club.' }
        : { statusCode: 403, error: 'Forbidden', message: 'The AI drill generator is in testing.' })
    }
    const body = Body.parse(request.body)
    // SEC-2026-12-03 (S1): a repair is free only for the caller's own recent first
    // answer, once. Anything else is refused before it reaches the AI.
    if (body.repair) {
      const first = await db.aiGeneration.findFirst({
        where: { id: body.repair.generationId, userId, repair: false, status: 'ready', createdAt: { gte: new Date(Date.now() - REPAIR_WINDOW_MS) } },
        select: { id: true },
      })
      if (!first || !markRepaired(first.id)) {
        return reply.status(409).send({ statusCode: 409, error: 'repair_refused', code: 'repair_refused', message: 'This drill can no longer be repaired. Make it again.' })
      }
    }
    // AI-CREDITS (owner, 2 Dec 2026): a new drill needs a credit; its repair does not.
    if (!body.repair) {
      const credits = await aiCredits(userId, access)
      if (!canAfford(credits)) {
        return reply.status(402).send({
          statusCode: 402, error: 'ai_credits_out', code: 'ai_credits_out',
          message: credits.period === 'trial'
            ? 'Your free trial’s AI drills are used up. Choose a plan for more every month.'
            : credits.period === 'none'
              // REVIEW-2026-12-03 (R4): a finished trial or a lapsed plan has no AI drills at all.
              ? 'AI drills come with a plan. Choose a plan to make drills with AI.'
              : 'Your AI drills for this month are used up. They renew on the 1st, or upgrade for more.',
          credits,
        })
      }
    }
    if (overDailyCap(await spentToday())) {
      return reply.status(503).send({ statusCode: 503, error: 'Service Unavailable', code: 'ai_busy', message: 'The AI is busy right now. Try again tomorrow.' })
    }
    try {
      const out = await generateDrill(userId, body)
      // Where the coach stands after this call, for the dialog's credit line.
      const credits = await aiCredits(userId, access)
      // Tokens and cost are the owner's business only (owner, 1 Dec 2026).
      return reply.send({ ...(access.owner ? out : { ...out, meta: publicMeta(out.meta) }), credits })
    } catch (err) {
      if (err instanceof DrillgenProviderError) {
        request.log.warn({ err: err.message }, 'drillgen provider error')
        // The owner gets the provider's own reason (never the key; the provider's
        // message only) so a wrong model, key or credit balance is plain to see.
        return reply.status(503).send({
          statusCode: 503, error: 'Service Unavailable', code: 'ai_unavailable', message: 'The AI could not answer just now. Try again in a moment.',
          ...(access.owner ? { detail: err.message.slice(0, 400) } : {}),
        })
      }
      throw err
    }
  })

  app.get('/access', { preHandler: authGuard }, async (request) => {
    if (env.DRILLGEN_ENABLED !== 'true') return { enabled: false, allowed: false, owner: false }
    const userId = (request.user as { sub: number }).sub
    const a = await drillgenAccess(userId)
    if (!a.allowed) return { enabled: true, allowed: false, owner: a.owner, ...(a.upgrade ? { upgrade: true } : {}) }
    return { enabled: true, allowed: true, owner: a.owner, credits: await aiCredits(userId, a) }
  })

  const Outcome = z.object({
    ids: z.array(z.number().int().positive()).min(1).max(4),
    outcome: z.enum(['kept', 'discarded', 'failed']),
  })
  app.post('/outcome', { preHandler: authGuard }, async (request) => {
    const { ids, outcome } = Outcome.parse(request.body)
    const userId = (request.user as { sub: number }).sub
    if (outcome === 'failed') {
      // REVIEW-2026-12-03 (R1): 'failed' gives a credit back, so only for a
      // first answer of the caller's that is still undecided AND was repaired
      // (a repair row of theirs within the repair window after it) — the case
      // where the checks refused the drill even after its repair. Never a
      // drill already kept or discarded, never one that wasn't repaired.
      const firsts = await db.aiGeneration.findMany({ where: { id: { in: ids }, userId, repair: false, status: 'ready', outcome: null }, select: { id: true, createdAt: true } })
      let updated = 0
      for (const f of firsts) {
        const repairedAfter = await db.aiGeneration.count({ where: { userId, repair: true, createdAt: { gte: f.createdAt, lte: new Date(f.createdAt.getTime() + REPAIR_WINDOW_MS) } } })
        if (!repairedAfter) continue
        updated += (await db.aiGeneration.updateMany({ where: { id: f.id, userId, outcome: null }, data: { outcome: 'failed' } })).count
      }
      return { updated }
    }
    // Keep / Discard: only the caller's own rows.
    const r = await db.aiGeneration.updateMany({ where: { id: { in: ids }, userId }, data: { outcome } })
    return { updated: r.count }
  })

  app.get('/usage', { preHandler: [authGuard, requireOwner] }, async (request) => {
    const days = Math.min(365, Math.max(1, Number((request.query as { days?: string }).days ?? 30) || 30))
    return usageReport(days)
  })
}
