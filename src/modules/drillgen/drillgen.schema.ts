// DRILLGEN-2 (1 Dec 2026): what the AI answers, and how we read it.
// Design: docs/ai/AI_Drill_Generator_Review_2026-12-01.md (owner: the AI
// writes football words, never positions; our code draws).
//
// One JSON object, the same for every provider, enforced by each provider's
// constrained decoding (Claude output_config.format, OpenAI strict
// json_schema, Gemini responseJsonSchema). Kept FLAT and with every field
// required on purpose: Claude allows at most 24 optional and 16 union fields
// across a schema, and every optional field makes the grammar bigger. Unused
// fields are "" / "none" / [] and the reader drops them.
//
// The shape the frontend engine compiles (tacticoach-frontend/src/drillgen/
// spec.ts, DrillSpec) is built from this by `toDrillSpec`. The football is
// checked there (validate.ts), not here: here we only make sure the answer
// can be read.

import { z } from 'zod'
import { MOMENTS, PROBLEM_IDS } from './drillgen.library.js'

export const FAMILIES = ['rondo', 'possession', 'smallSided', 'oneVone', 'finishing'] as const
export const GOALS = ['none', 'mini', 'small', 'big'] as const
// FOOTBALL-V2 (14 Dec 2026): cross, cover and block (brief: tacticoach-frontend/docs/briefs/2026-12-14-ai-football-behaviour.md).
export const ACTS = ['pass', 'cross', 'carry', 'run', 'press', 'cover', 'block', 'shoot', 'tackle', 'intercept'] as const
export const PASS_TYPES = ['auto', 'feet', 'space', 'driven', 'lofted'] as const
export const RUN_KINDS = ['none', 'support', 'space', 'overlap', 'recover'] as const
export const RUN_STARTS = ['beat', 'pass', 'touch'] as const
export const ASK_FIELDS = ['count', 'space', 'gk', 'other'] as const
/** DRILLGEN-7 step 3: lines drawn on the practice area, so the video shows the organisation the sheet describes. */
export const MARKS = ['endZones', 'halfway', 'thirds', 'channels'] as const
/** DRILLGEN-11 step 2: what the team without the ball attacks when it wins it (drawn on the board). */
export const COUNTERS = ['none', 'miniGoals', 'gates', 'endLine'] as const
/** AUDIT-2026-12-07 #9: offside as the coach wants it; 'auto' = TactiCoach's default for the practice. */
export const OFFSIDE = ['auto', 'on', 'off'] as const

const str = { type: 'string' } as const
const int = { type: 'integer' } as const
const enumOf = (values: readonly string[]) => ({ type: 'string', enum: [...values] }) as const
const obj = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

const ACT_SCHEMA = obj({
  do: enumOf(ACTS),
  by: str,
  /** pass/cross: the receiver · carry: a zone · run: a zone, a box spot or a player · press/tackle/block: the opponent · cover: the team-mate pressing · shoot/intercept: "" */
  to: str,
  type: enumOf(PASS_TYPES),
  kind: enumOf(RUN_KINDS),
  start: enumOf(RUN_STARTS),
})

/** The JSON schema sent to the provider. Keep it byte-stable: it is part of the cached prefix. */
export const DRILL_RESPONSE_SCHEMA = obj({
  status: enumOf(['ready', 'ask']),
  questions: { type: 'array', items: obj({ field: enumOf(ASK_FIELDS), text: str, options: { type: 'array', items: str } }) },
  assumed: { type: 'array', items: str },
  drill: obj({
    // DRILLGEN-11: the moment of the game and the library problem, chosen FIRST.
    moment: enumOf(MOMENTS),
    problem: enumOf(PROBLEM_IDS),
    family: enumOf(FAMILIES),
    home: int,
    away: int,
    neutral: int,
    gk: int,
    len: { type: 'number' },
    wid: { type: 'number' },
    goals: enumOf(GOALS),
    ball: str,
    marks: { type: 'array', items: enumOf(MARKS) },
    // purpose: the drill's idea in one short line for the video (≤ 70 characters, coach's language).
    purpose: str,
    // DRILLGEN-11 step 2: the defending team's counter-target, and the reset moment's caption ("" = none).
    counter: enumOf(COUNTERS),
    reset: str,
    offside: enumOf(OFFSIDE),
    // focus: the player whose decision this beat is about ("" = none);
    // question: a stop-and-think question shown before the key beat ("" on all others).
    beats: { type: 'array', items: obj({ note: str, focus: str, question: str, acts: { type: 'array', items: ACT_SCHEMA } }) },
  }),
  sheet: obj({
    title: str,
    objective: str,
    organisation: str,
    coachingPoints: { type: 'array', items: str },
    progression: str,
    regression: str,
    // DRILLGEN-11: how it runs and how BOTH teams win (2-4 lines); how the coach knows it worked.
    rules: { type: 'array', items: str },
    success: str,
  }),
})

// Claude may return an enum value in a different case (its docs say so): compare case-insensitively.
const ci = <T extends readonly [string, ...string[]]>(values: T) =>
  z.string().transform((v, ctx) => {
    const hit = values.find((x) => x.toLowerCase() === v.trim().toLowerCase())
    if (!hit) { ctx.addIssue({ code: 'custom', message: `"${v}" is not one of ${values.join(', ')}` }); return z.NEVER }
    return hit as T[number]
  })

// AI-REVIEW-1218-3: words a little too long are trimmed, not a reason to
// throw the whole drill away (a 125-character title or a fifth coaching point
// made the answer "unreadable" — a paid call for nothing).
const cut = (n: number) => z.string().transform((v) => v.trim().slice(0, n))
const upTo = <T extends z.ZodTypeAny>(item: T, n: number) => z.array(item).transform((v) => v.slice(0, n))

const Act = z.object({
  do: ci(ACTS),
  by: z.string(),
  to: z.string(),
  type: ci(PASS_TYPES),
  kind: ci(RUN_KINDS),
  start: ci(RUN_STARTS),
})

export const DrillResponse = z.object({
  status: ci(['ready', 'ask'] as const),
  questions: upTo(z.object({ field: ci(ASK_FIELDS), text: cut(200), options: upTo(cut(60), 6) }), 3),
  assumed: upTo(cut(160), 8),
  drill: z.object({
    moment: ci(MOMENTS).optional(),
    problem: ci(PROBLEM_IDS).optional(),
    family: ci(FAMILIES),
    home: z.number().int(),
    away: z.number().int(),
    neutral: z.number().int(),
    gk: z.number().int(),
    len: z.number(),
    wid: z.number(),
    goals: ci(GOALS),
    ball: z.string(),
    // DRILLGEN-7 step 3. Defaults keep an answer without them readable.
    marks: upTo(ci(MARKS), 4).default([]),
    purpose: z.string().default(''),
    counter: ci(COUNTERS).default('none'),
    reset: z.string().default(''),
    offside: ci(OFFSIDE).default('auto'),
    beats: z.array(z.object({ note: z.string(), focus: z.string().default(''), question: cut(200).default(''), acts: z.array(Act) })),
  }),
  sheet: z.object({
    title: cut(120),
    objective: cut(400),
    organisation: cut(800),
    coachingPoints: upTo(cut(200), 4),
    progression: cut(400),
    regression: cut(400),
    // DRILLGEN-11. Defaults keep an older answer readable.
    rules: upTo(cut(200), 5).default([]),
    success: cut(200).default(''),
  }),
})
export type DrillResponse = z.infer<typeof DrillResponse>

/** The frontend engine's DrillSpec (tacticoach-frontend/src/drillgen/spec.ts). */
export interface DrillSpecOut {
  v: 1
  family: (typeof FAMILIES)[number]
  teams: { home: number; away: number; neutral: number }
  gk: number
  area: { len: number; wid: number }
  goals: (typeof GOALS)[number]
  ball: string
  marks?: (typeof MARKS)[number][]
  purpose?: string
  counter?: Exclude<(typeof COUNTERS)[number], 'none'>
  reset?: string
  offside?: boolean
  /** FOOTBALL-V2: the library problem; the engine's team shapes and purpose checks switch on with it. */
  problem?: string
  phases: { acts: Record<string, string | undefined>[]; note?: string; focus?: string; question?: string }[]
}

const norm = (s: string) => s.trim()

/** The AI's flat drill → the engine's spec (unused fields dropped, words trimmed). */
export function toDrillSpec(d: DrillResponse['drill']): DrillSpecOut {
  return {
    v: 1,
    family: d.family,
    teams: { home: d.home, away: d.away, neutral: d.neutral },
    gk: d.gk,
    // The long side first, whatever order the model wrote them in.
    area: { len: Math.max(d.len, d.wid), wid: Math.min(d.len, d.wid) },
    goals: d.goals,
    ball: norm(d.ball),
    phases: d.beats.map((b) => ({
      acts: b.acts.map((a) => {
        switch (a.do) {
          case 'pass': return { do: 'pass', by: norm(a.by), to: norm(a.to), ...(a.type !== 'auto' ? { type: a.type } : {}) }
          case 'carry': return { do: 'carry', by: norm(a.by), to: norm(a.to) }
          case 'run': return { do: 'run', by: norm(a.by), to: norm(a.to), ...(a.kind !== 'none' ? { kind: a.kind } : {}), ...(a.start !== 'beat' ? { start: a.start } : {}) }
          case 'press': return { do: 'press', by: norm(a.by), on: norm(a.to) }
          case 'shoot': return { do: 'shoot', by: norm(a.by) }
          // DRILLGEN-8: winning the ball
          case 'tackle': return { do: 'tackle', by: norm(a.by), on: norm(a.to) }
          case 'intercept': return { do: 'intercept', by: norm(a.by) }
          // FOOTBALL-V2
          case 'cross': return { do: 'cross', by: norm(a.by), to: norm(a.to) }
          case 'cover': return { do: 'cover', by: norm(a.by), on: norm(a.to) }
          case 'block': return { do: 'block', by: norm(a.by), on: norm(a.to) }
        }
      }),
      ...(b.note.trim() ? { note: b.note.trim().slice(0, 80) } : {}),
      ...(b.focus?.trim() ? { focus: norm(b.focus) } : {}),
      ...(b.question?.trim() ? { question: b.question.trim().slice(0, 160) } : {}),
    })),
    ...(d.marks?.length ? { marks: [...new Set(d.marks)] } : {}),
    ...(d.purpose?.trim() ? { purpose: d.purpose.trim().slice(0, 80) } : {}),
    ...(d.counter && d.counter !== 'none' ? { counter: d.counter } : {}),
    ...(d.reset?.trim() ? { reset: d.reset.trim().slice(0, 80) } : {}),
    ...(d.offside === 'on' ? { offside: true } : d.offside === 'off' ? { offside: false } : {}),
    ...(d.problem ? { problem: d.problem } : {}),
  }
}
