// DRILLGEN-2 · the bake-off: run the multilingual test set through one
// provider and model, check every drill with the real engine, repair once,
// and write a report. Run on the Mac, where both repos sit side by side and
// the provider key is in .env (it never prints a key).
//
//   npx tsx scripts/drillgen-eval.ts --provider anthropic --model claude-haiku-5-5
//   npx tsx scripts/drillgen-eval.ts --provider openai --model gpt-6-luna --split dev
//   npx tsx scripts/drillgen-eval.ts --provider gemini --model gemini-3.8-flash --lang tr --limit 5
//   npx tsx scripts/drillgen-eval.ts --self-check     # no AI: the prompt's examples pass the engine
//
// --split dev (default) | holdout | all. The holdout is for a release
// candidate only: never tune the prompt on it.
// Report: docs/ai/eval/<date>-<provider>-<model>.md (+ .json).

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SYSTEM, PROMPT_VERSION, type DrillgenLang } from '../src/modules/drillgen/drillgen.prompt.js'
import { DrillResponse, toDrillSpec } from '../src/modules/drillgen/drillgen.schema.js'
import { generateDrill, type GenerateOut } from '../src/modules/drillgen/drillgen.service.js'
import type { ProviderName } from '../src/modules/drillgen/drillgen.providers.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const FRONTEND = resolve(HERE, '../../tacticoach-frontend')

type Issue = { code: string; severity: 'error' | 'warn'; msg: string; phase?: number }
interface Engine {
  buildDrill: (raw: unknown, ctx?: { outfield: number; gk: number }) => { ok: boolean; issues: Issue[] }
}
interface EvalMod {
  scoreIntent: (expect: unknown, spec: unknown) => { score: number; misses: string[] }
  scoreAsk: (expected: string[], asked: string[]) => { precision: number; recall: number }
}
interface Req {
  id: string
  lang: string
  prompt: string
  ctx: { country: string; format: string; age: string }
  expect: { ask: string[] } | Record<string, unknown>
  split: 'dev' | 'holdout'
}

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

const COUNTRY_LANG: Record<string, DrillgenLang> = { GB: 'en', US: 'en-US', DE: 'de', ES: 'es', FR: 'fr', IT: 'it', PT: 'pt', TR: 'tr' }

async function loadFrontend() {
  const engine = (await import(join(FRONTEND, 'src/drillgen/validate.ts'))) as Engine
  const evalMod = (await import(join(FRONTEND, 'src/drillgen/eval.ts'))) as EvalMod
  const { DRILLGEN_REQUESTS } = (await import(join(FRONTEND, 'tests/fixtures/drillgenRequests.ts'))) as { DRILLGEN_REQUESTS: Req[] }
  return { engine, evalMod, requests: DRILLGEN_REQUESTS }
}

/** The examples written into the prompt must themselves pass the engine. */
async function selfCheck(engine: Engine): Promise<number> {
  const examples = [...SYSTEM.matchAll(/^"[^"\n]+": (\{.*\})$/gm)].map((m) => m[1])
  let bad = 0
  for (const ex of examples) {
    const drill = JSON.parse(ex)
    const filler = { status: 'ready', questions: [], assumed: [], drill, sheet: { title: '', objective: '', organisation: '', coachingPoints: [], progression: '', regression: '' } }
    const spec = toDrillSpec(DrillResponse.parse(filler).drill)
    const r = engine.buildDrill(spec)
    const errors = r.issues.filter((i) => i.severity === 'error')
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${spec.family} — ${errors.map((e) => `${e.code}: ${e.msg}`).join('; ') || 'passes every check'}`)
    if (!r.ok) bad++
  }
  console.log(`${examples.length} prompt examples checked, ${bad} failing (prompt ${PROMPT_VERSION})`)
  return bad
}

interface Row {
  id: string
  lang: string
  split: string
  outcome: 'drill' | 'asked' | 'invalid' | 'error'
  firstPass: boolean | null
  finalOk: boolean | null
  repaired: boolean
  intent: number | null
  misses: string[]
  askRecall: number | null
  askPrecision: number | null
  codes: string[]
  costMicro: number
  ms: number
}

async function main() {
  const { engine, evalMod, requests } = await loadFrontend()
  if (process.argv.includes('--self-check')) process.exit((await selfCheck(engine)) ? 1 : 0)

  const provider = (arg('provider', 'anthropic') as ProviderName)
  const model = arg('model', 'claude-haiku-5-5')!
  const split = arg('split', 'dev')
  const lang = arg('lang')
  const limit = Number(arg('limit', '0'))
  let list = requests.filter((r) => split === 'all' || r.split === split).filter((r) => !lang || r.lang === lang)
  if (limit > 0) list = list.slice(0, limit)
  console.log(`bake-off: ${provider} / ${model}, prompt ${PROMPT_VERSION}, ${list.length} requests (${split}${lang ? `, ${lang}` : ''})`)

  const rows: Row[] = []
  for (const r of list) {
    const reqLang = r.lang === 'mixed' || r.lang === 'en' ? COUNTRY_LANG[r.ctx.country] ?? 'en' : (r.lang as DrillgenLang)
    // AI-REVIEW-1218-4: tonight's numbers, when the request carries them, go to
    // the AI AND to the engine's checks (NUMBERS, NUMBERS_GK), as in the app.
    const nums = r.ctx as { outfield?: number; gk?: number }
    const coach = nums.outfield != null && nums.gk != null ? { outfield: nums.outfield, gk: nums.gk } : undefined
    const input = { prompt: r.prompt, lang: reqLang, ctx: { country: r.ctx.country, format: r.ctx.format, age: r.ctx.age, ...(coach ?? {}) } }
    const row: Row = { id: r.id, lang: r.lang, split: r.split, outcome: 'error', firstPass: null, finalOk: null, repaired: false, intent: null, misses: [], askRecall: null, askPrecision: null, codes: [], costMicro: 0, ms: 0 }
    const wantAsk = 'ask' in r.expect ? (r.expect.ask as string[]) : null
    try {
      let out: GenerateOut = await generateDrill(0, input, { provider, model, noLog: true, names: [] })
      row.costMicro += out.meta.costMicroUsd ?? 0
      row.ms += out.meta.ms
      if (out.status === 'ask') {
        row.outcome = 'asked'
        const asked = out.questions.map((q) => q.field)
        const s = evalMod.scoreAsk(wantAsk ?? [], asked)
        row.askPrecision = s.precision
        row.askRecall = wantAsk ? s.recall : 0
        if (!wantAsk) row.misses.push('asked when the request was clear')
      } else if (out.status === 'invalid') {
        row.outcome = 'invalid'
      } else {
        row.outcome = 'drill'
        let check = engine.buildDrill(out.spec, coach)
        row.firstPass = check.ok
        if (!check.ok) {
          const issues = check.issues.filter((i) => i.severity === 'error').map(({ code, msg, phase }) => ({ code, msg, phase }))
          row.codes = issues.map((i) => i.code)
          const fixed: GenerateOut = await generateDrill(0, { ...input, repair: { previous: out.raw, issues } }, { provider, model, noLog: true, names: [] })
          row.repaired = true
          row.costMicro += fixed.meta.costMicroUsd ?? 0
          row.ms += fixed.meta.ms
          if (fixed.status === 'ready') { out = fixed; check = engine.buildDrill(fixed.spec, coach) }
        }
        row.finalOk = check.ok
        if (wantAsk) { row.askRecall = 0; row.askPrecision = 1; row.misses.push('drew a drill instead of asking') }
        else if (out.status === 'ready') {
          const s = evalMod.scoreIntent(r.expect, out.spec)
          row.intent = s.score
          row.misses.push(...s.misses)
        }
      }
    } catch (err) {
      row.misses.push(`error: ${(err as Error).message.slice(0, 120)}`)
    }
    rows.push(row)
    console.log(`${r.id.padEnd(8)} ${row.outcome.padEnd(7)} first-pass ${fmt(row.firstPass)} final ${fmt(row.finalOk)} intent ${row.intent == null ? '—' : row.intent.toFixed(2)} ${row.misses.join(', ')}`)
  }
  writeReport(provider, model, split ?? 'dev', rows)
}

const fmt = (b: boolean | null) => (b == null ? '—' : b ? 'yes' : 'NO ')
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)
const pct = (x: number) => (Number.isNaN(x) ? '—' : `${Math.round(x * 100)}%`)

function writeReport(provider: string, model: string, split: string, rows: Row[]) {
  const langs = [...new Set(rows.map((r) => r.lang))]
  const line = (name: string, rs: Row[]) => {
    const drills = rs.filter((r) => r.outcome === 'drill')
    const intent = rs.filter((r) => r.intent != null).map((r) => r.intent!)
    const asks = rs.filter((r) => r.askRecall != null).map((r) => r.askRecall!)
    return `| ${name} | ${rs.length} | ${pct(avg(intent))} | ${pct(avg(asks))} | ${pct(avg(drills.map((r) => (r.firstPass ? 1 : 0))))} | ${pct(avg(drills.map((r) => (r.finalOk ? 1 : 0))))} | ${rs.filter((r) => r.outcome === 'invalid' || r.outcome === 'error').length} | $${(avg(rs.map((r) => r.costMicro)) / 1e6).toFixed(5)} | ${Math.round(avg(rs.map((r) => r.ms)))} |`
  }
  const allCodes = rows.flatMap((r) => r.codes)
  const codeCounts = [...new Set(allCodes)].map((c) => `${c} ×${allCodes.filter((x) => x === c).length}`).join(', ')
  const md = [
    `# Drill generator bake-off: ${provider} / ${model}`,
    '',
    `${new Date().toISOString().slice(0, 10)} · prompt ${PROMPT_VERSION} · split ${split} · ${rows.length} requests. Generated by \`scripts/drillgen-eval.ts\`.`,
    '',
    '| Language | Requests | Intent | Asked when it should | Checks pass first time | Pass after one repair | Unreadable / errors | Avg cost | Avg ms |',
    '|---|---|---|---|---|---|---|---|---|',
    line('**All**', rows),
    ...langs.map((l) => line(l, rows.filter((r) => r.lang === l))),
    '',
    `Release gates (review, section 4): checks pass after repair 100%; intent ≥ 90% overall and ≥ 85% per language (on the holdout).`,
    '',
    `Check codes on first answers: ${codeCounts || 'none'}`,
    '',
    '## Requests that missed',
    '',
    ...rows.filter((r) => r.misses.length || r.finalOk === false).map((r) => `- ${r.id} (${r.lang}): ${r.outcome}${r.finalOk === false ? ', still failing the checks' : ''}${r.misses.length ? ` — ${r.misses.join(', ')}` : ''}`),
    '',
  ].join('\n')
  const dir = resolve(HERE, '../docs/ai/eval')
  mkdirSync(dir, { recursive: true })
  const base = join(dir, `${new Date().toISOString().slice(0, 10)}-${provider}-${model}`.replace(/[^\w.-]/g, '_'))
  writeFileSync(`${base}.md`, md)
  writeFileSync(`${base}.json`, JSON.stringify({ provider, model, promptVersion: PROMPT_VERSION, split, rows }, null, 2))
  console.log(`\nreport: ${base}.md`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
