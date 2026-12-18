// AI credits (owner, 2 Dec 2026): what each plan includes, what a job costs,
// and where a coach stands right now.
//
//   1 credit = 1 AI drill shown on the board. The AI's own repair round, a
//   question back and a failed call cost nothing. A drill the engine still
//   refuses after its repair is given back (outcome 'failed'), up to a cap.
//
// Monthly credits reset on the 1st (calendar month, like video exports) and
// do not roll over. The free trial has one allowance for its 14 days. The
// owner is never counted. Bought packs and the "AI Coach" add-on are shown on
// the pricing page but not sold yet (phase B), so they are not counted here.
//
// The frontend copy of these numbers is src/lib/aiCredits.ts; a test keeps
// the two in step (tests/unit/aiCreditsMatchApi.test.ts in the web repo).

import { db } from '../config/database.js'
import { env } from '../config/env.js'
import { getEntitlements, type Entitlements } from './entitlements.js'

/** What each AI job costs, in credits. Only drills exist today. */
export const AI_JOB_COST = { drill: 1 } as const
export type AiJob = keyof typeof AI_JOB_COST

/**
 * AI-ACCESS (owner, 18 Dec 2026: "AI should not show to all users"). AI
 * credits come with every paid plan — Basic, Pro and Club; the free trial has
 * none, and the button shows there locked, with an upgrade prompt.
 */
export const AI_TRIAL_CREDITS = 0

/** Monthly AI credits by plan slug. `null` = not counted (the owner). */
export const AI_MONTHLY_CREDITS: Record<string, number | null> = {
  // AI-ACCESS-2 (owner, 18 Dec 2026): Basic 20 (paid plans have AI; the trial does not).
  basic: 20,
  pro: 100,
  'pro-ai': 100,
  // Club: per coach seat, each coach their own (pooling is a later step).
  'club-5': 75,
  'club-10': 75,
  'club-20': 75,
  club: 75,
  'club-basic': 75,
  'club-pro': 75,
  owner: null,
}

/**
 * On sale later (phase B): shown on the pricing page only. Pence, VAT included.
 * AI-CREDITS-2 (owner, 18 Dec 2026): the "AI Coach" monthly add-on (£3.99 for
 * 300) is dropped — thin margin after Paddle's fixed fee, and Pro's 100 a month
 * plus a pack covers a busy month.
 */
export const AI_PACKS = [
  { pricePence: 1000, credits: 150 },
  { pricePence: 2000, credits: 350 },
  { pricePence: 4000, credits: 800 },
] as const

/** Drills the checks refused after the repair, given back per period at most. */
export const FAILED_REFUND_CAP = 10

export interface AiCredits {
  /** Credits for one drill. */
  cost: number
  /** Credits in this period; null = not counted. */
  allowance: number | null
  used: number
  /** null = not counted. */
  left: number | null
  /** 'month' resets on `resetsAt`; 'trial' is the trial's one allowance; 'none' = no AI on this account. */
  period: 'month' | 'trial' | 'none' | 'unlimited'
  resetsAt: string | null
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}
function nextMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
}

/** AI-ACCESS: does this plan include AI drills at all? (Pro, Club and the owner.) */
export function planHasAi(ent: Entitlements): boolean {
  const { allowance } = allowanceFor(ent)
  return allowance === null || allowance > 0
}

/** The allowance a plan gives (pure, for tests and the pricing page). */
export function allowanceFor(ent: Entitlements): { allowance: number | null; period: AiCredits['period'] } {
  const slug = ent.plan?.slug
  if (slug === 'owner') return { allowance: null, period: 'unlimited' }
  if (!slug || !ent.editorAccess) return { allowance: 0, period: 'none' }
  if (slug === 'free') return { allowance: AI_TRIAL_CREDITS, period: 'trial' }
  const n = AI_MONTHLY_CREDITS[slug]
  if (n === undefined) return { allowance: 0, period: 'none' }
  return n === null ? { allowance: null, period: 'unlimited' } : { allowance: n, period: 'month' }
}

/**
 * Where this coach stands. `tester`: while the generator is in testing
 * (DRILLGEN_OPEN not 'true') a listed test coach gets at least Pro's
 * allowance, so testing never stops on a trial or Basic account.
 */
export async function aiCredits(userId: number, opts: { owner: boolean; tester: boolean }, now = new Date()): Promise<AiCredits> {
  const cost = AI_JOB_COST.drill
  if (opts.owner) return { cost, allowance: null, used: 0, left: null, period: 'unlimited', resetsAt: null }

  const ent = await getEntitlements(userId)
  let { allowance, period } = allowanceFor(ent)
  if (opts.tester && env.DRILLGEN_OPEN !== 'true' && allowance !== null && allowance < (AI_MONTHLY_CREDITS.pro ?? 0)) {
    allowance = AI_MONTHLY_CREDITS.pro ?? 0
    period = 'month'
  }
  if (allowance === null) return { cost, allowance: null, used: 0, left: null, period, resetsAt: null }

  // The trial counts everything since the account began; a plan counts this month.
  const since = period === 'month' ? monthStart(now) : new Date(0)
  const where = { userId, status: 'ready', repair: false, createdAt: { gte: since } }
  const [shown, failed] = await Promise.all([
    db.aiGeneration.count({ where }),
    db.aiGeneration.count({ where: { ...where, outcome: 'failed' } }),
  ])
  const used = Math.max(0, shown - Math.min(failed, FAILED_REFUND_CAP))
  return {
    cost,
    allowance,
    used,
    left: Math.max(0, allowance - used),
    period,
    resetsAt: period === 'month' ? nextMonthStart(now).toISOString() : null,
  }
}

/** Enough credits for this job? (null = not counted.) */
export function canAfford(c: AiCredits, job: AiJob = 'drill'): boolean {
  return c.left === null || c.left >= AI_JOB_COST[job]
}
