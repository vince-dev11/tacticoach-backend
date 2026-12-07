# Drill generator bake-off: anthropic / claude-haiku-5-5

- **Run:** 2026-12-02, prompt `dg-2026-12-01b`, split `dev`, 33 requests.
- **How it was run:** through the local API (`POST /api/drillgen/generate`, owner), checked by the browser engine (`src/drillgen/validate.ts`), and scored with `src/drillgen/eval.ts`. The logic is the same as `scripts/drillgen-eval.ts`; the sandbox could not call the provider directly.
- **Context sent:** country, format and age only. The board's dialog sends more: practice type, players, goalkeepers, space and minutes.

| Language | Requests | Intent | Asked when it should | Checks pass first time | Pass after one repair | Errors |
|---|---|---|---|---|---|---|
| **All** | 33 | 100% (30/30) | 100% (2/2) | 33% (10/30) | 70% (21/30) | 1 |
| en | 4 | 100% | 1/1 | 2/3 | 3/3 | 0 |
| en-US | 1 | 100% | — | 0/1 | 1/1 | 0 |
| de | 4 | 100% | — | 0/3 | 1/3 | 1 (answer cut off) |
| es | 4 | 100% | — | 2/4 | 3/4 | 0 |
| fr | 4 | 100% | 1/1 | 0/3 | 0/3 | 0 |
| it | 4 | 100% | — | 3/4 | 4/4 | 0 |
| pt | 4 | 100% | — | 2/4 | 3/4 | 0 |
| tr | 4 | 100% | — | 0/4 | 4/4 | 0 |
| mixed | 4 | 100% | — | 1/4 | 2/4 | 0 |

**By practice family (pass after repair):**

| Family | Passed after repair |
|---|---|
| 1v1 | 4/4 (all first time) |
| Rondo | 6/9 |
| Possession | 6/8 |
| Small-sided | 5/9 |

**Check codes on first answers:**

- `PASS_LANE` (a pass goes through an opponent);
- `OVERLAP_END` (two players end on the same spot);
- `SHOT_LANE` ×1.

**Cost and time:**

- Average cost: **$0.00146** per request, repairs included. A first-time pass averages $0.00083. The whole run cost $0.047.
- Average time: **13.4 s** with a repair, about 8 s without.

## Release gates

The gates are in review section 4:

- the checks pass after the repair: **100%**;
- intent is at least 90% overall and at least 85% per language, on the holdout.

**Status:** intent passes. The checks after repair are at **70%**, so this is **not release-ready**.

## Still failing after the repair

- de-2: `Spielform 4 gegen 4 auf Minitore, 8 Spieler, ohne Torwart`
- de-4: `Ballbesitz 6 gegen 6 plus 2 neutrale Spieler, 40 mal 30 Meter`
- es-2: `Partido reducido 3 contra 3 a miniporterías, 6 jugadores`
- fr-1: `Toro 4 contre 2 dans un carré de 10 mètres, U11`
- fr-2: `Jeu réduit 4 contre 4 avec gardiens sur un demi-terrain à 8`
- fr-3: `Conservation 5 contre 5 + 2 joueurs neutres, 30 x 25 m`
- pt-1: `Meinho 4x2 num quadrado de 12 por 12`
- mx-2: `Rondo 5v2, cuadrado 15x15, pressing alto tras pérdida`
- mx-4: `Pressing nach Rückpass, 6v6 plus Torhüter, 50 x 40`
- de-5: the answer was cut off at the output limit (2,500 tokens).
