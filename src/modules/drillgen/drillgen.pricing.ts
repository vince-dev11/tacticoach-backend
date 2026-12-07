// DRILLGEN-2 · what a call costs, in micro-dollars (USD × 1,000,000, an
// integer, so a month of drills adds up exactly).
//
// Prices per 1M tokens. Sources and dates (re-check before trusting a bill):
//   Claude: Anthropic's pricing page, read 1 Dec 2026.
//   GPT-6 Luna: third-party trackers only (BenchLM, PricePerToken), 1 Dec 2026.
//   Gemini 3.8 Flash: trackers + Google's page as read on 19 Oct 2026; Google
//   doubles it on 1 Jan 2027. Gemini 2.5 Flash: Google's page.
// An unknown model costs null: logged, never guessed.

import type { Usage } from './drillgen.providers.js'

export interface Price {
  input: number
  cached: number
  cacheWrite: number
  output: number
}

interface PriceRow { match: RegExp; price: Price; from?: string }

const TABLE: PriceRow[] = [
  { match: /^claude-haiku-5-5/, price: { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 } },
  { match: /^claude-sonnet-5-5/, price: { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 } },
  { match: /^gpt-6-luna/, price: { input: 0.1, cached: 0.01, cacheWrite: 0.1, output: 0.5 } },
  // Newest first: the January 2027 price wins from its date.
  { match: /^gemini-3\.8-flash/, from: '2027-01-01', price: { input: 1.5, cached: 0.15, cacheWrite: 1.5, output: 7.5 } },
  { match: /^gemini-3\.8-flash/, price: { input: 0.75, cached: 0.075, cacheWrite: 0.75, output: 3.75 } },
  { match: /^gemini-2\.5-flash(?!-lite)/, price: { input: 0.3, cached: 0.03, cacheWrite: 0.3, output: 2.5 } },
]

export function priceFor(model: string, on: Date = new Date()): Price | null {
  const day = on.toISOString().slice(0, 10)
  const row = TABLE.find((r) => r.match.test(model) && (!r.from || day >= r.from))
  return row?.price ?? null
}

/** Micro-dollars for one call, or null when the model's price is not known. */
export function costMicroUsd(model: string, u: Usage, on: Date = new Date()): number | null {
  const p = priceFor(model, on)
  if (!p) return null
  const usd = (u.input * p.input + u.cached * p.cached + u.cacheWrite * p.cacheWrite + u.output * p.output) / 1_000_000
  return Math.round(usd * 1_000_000)
}
