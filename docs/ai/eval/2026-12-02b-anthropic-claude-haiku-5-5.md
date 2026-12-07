# Drill generator bake-off, after the placement fixes: anthropic / claude-haiku-5-5

- **Run:** 2026-12-02 (second run), prompt `dg-2026-12-02b`, split `dev`, 33 requests.
- **How it was run:** the same way as the first run (`2026-12-02-anthropic-claude-haiku-5-5.md`): through the local API as the owner, checked by the browser engine and scored with `src/drillgen/eval.ts`.

## What changed since the first run

**Engine (DRILLGEN-6, `src/drillgen/compile.ts`):**

- **SPREAD:** a player who would finish on another takes the nearest free spot.
- **SHOW:** a receiver whose pass would cross an opponent moves a step to open the angle.
- **PRESS SIDE:** a presser closes one side and never stands in the lane the pressed player plays next. A defender still tight on a passer shifts as the ball goes past.
- **Shot range:** a shot on the halfway line is no longer "from your own half" (1 m allowance).

**Prompt:**

- No player refs or home/away in coach text; gender-neutral words.
- Yards for US coaches.
- One clever rule or twist that serves the objective.
- Progressions change one constraint.
- Must ask when the squad size is unknown.

**API:** output limit raised from 2,500 to 4,000 tokens.

## Results

| Measure | First run (dg-2026-12-01b) | This run (dg-2026-12-02b) |
|---|---|---|
| Understood the request (intent) | 100% (30/30) | **100%** (29/29) |
| Asked when it should (vague, no numbers) | 2/2 | **3/3** (asked the count; space not asked) |
| Asked when it didn't need to | 0 | 1 (en-3: "1v1s … with a server", no numbers given) |
| Checks pass first time | 33% (10/30) | **83%** (24/29) |
| Checks pass after one repair | 70% (21/30) | **100%** (29/29) |
| Errors (answer cut off) | 1 | **0** |
| Average cost per request | $0.00146 | $0.00121 |
| Average time | 13.4 s | 11.7 s |

**Remaining first-time failures, all fixed by the repair:**

- `SHOT_RANGE` ×4 (small-sided games where the shooter had not moved forward);
- `SHOT_LANE` ×1.

**Between the two fix stages:** on prompt `dg-2026-12-02a` with the engine fixes, 32 of 32 drills passed first time. That prompt did not ask for the squad size on 2 vague requests, which `02b` fixes.

**Coach-facing text:**

- No player refs appeared. "away" appeared only in "pass away from the pressure".
- The US request came back in yards ("about 33 x 22 yards").
- Sheets now carry a rule that serves the objective, for example "a goal counts double after two passes" and "a pass to a joker counts double".

## Release gates

| Gate | Status |
|---|---|
| Checks pass after repair: 100% | **Met** on the dev split |
| Intent at least 90% | **Met** |
| Holdout split | Not run yet. Run `--split holdout` before release. |
| Coach quality score | Not measured yet (Brazilian coach review, then the scoring sheet) |
