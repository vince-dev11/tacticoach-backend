# Deploy note: AI drill generator, phase 2 (1 Dec 2026)

API and web app. **One migration: `72_ai_generations`.** Off by default: nothing changes for coaches.

## What ships (DRILLGEN-2)

- **API `POST /api/drillgen/generate`.** The coach's words (any of the 7 languages) go to one AI model, which answers in football words only (practice family, numbers, area, who does what in each beat) plus the drill-sheet words in the coach's language. Owner-only while testing; coaches only when `DRILLGEN_OPEN=true`. Players and parents never reach it (the root guard denies it by default).
- **Three providers behind one switch** (`DRILLGEN_PROVIDER` + `DRILLGEN_MODEL`): Claude (`anthropic`), OpenAI (`openai`), Gemini (`gemini`). Each forces the answer format with its own constrained output, keeps "thinking" off or lowest, and caches the fixed instructions.
- **The browser checks every AI drill with the engine** (phase 1); if a football rule fails, the findings go back to the AI once to fix only those. A drill that still fails is not drawn.
- **Names never leave the server:** squad names typed into a request are replaced with "a player" before it goes to the AI.
- **Cost log** (`ai_generations`): model, tokens, cost (micro-dollars), time, check codes, language. Never the prompt text. A **daily spend cap** (`DRILLGEN_DAILY_USD`, default $5) answers "busy" after it; 20 requests per hour per account in production.
- **Admin → AI lab** (owner only): try requests in any language, answer the AI's questions, see what it assumed, the checks, whether it needed its repair and what it cost; "Open on the board" puts the drill in the editor as a new unsaved board.
- **The bake-off script:** `npx tsx scripts/drillgen-eval.ts` runs the 41-request multilingual test set through a provider and model, checks each drill with the engine, repairs once, and writes a report to `docs/ai/eval/`.

## Added the same day: AI on the tactics board (DRILLGEN-3, owner)

- **AI button in the board's top bar**, for the owner and the test coaches only (`DRILLGEN_TESTERS=coach1@…,coach2@…` in the API `.env`; nobody else sees it, and the API refuses them).
- **The dialog** asks what to work on (the coach's own words and language), outfield players tonight (pre-filled from the team) and goalkeepers; then shows "Making your drill…" with its steps until the drill is checked and drawn. The AI's questions come as buttons. In all 7 languages.
- **The drill lands on the board as an AI draft**: it plays like any board; **Keep** makes it a new unsaved board (never overwrites the one that was open), **Discard** puts the old board back exactly. Keep / Discard is recorded on the AI log (`outcome`).
- **Tokens and cost: the owner only.** Under the draft (model, calls, repair, cost, tokens, time) and on **Admin → AI usage**: drills made, kept rate, cost, cost per drill and per kept drill, repairs, time — by model, by day, and the latest calls with who made them. The API sends tokens and cost to the owner alone.
- Not yet: the AI's coaching points, organisation, progression and regression are shown on the draft but not saved with the board (title and beat notes are). Next step: save them into the drill sheet.

## And then (DRILLGEN-4, owner)

- The AI button sits **beside Record**, as a green-to-gold pill.
- **Only the description is typed.** Everything else is a tap and must be answered before it generates: practice type (12), outfield players (− / +, from the team), goalkeepers (0/1/2), space (small · medium · large · half pitch · let the AI choose), minutes (10/15/20/30), age group and team format (both from the team). The API passes them to the AI (prompt `dg-2026-12-01b`), so it rarely needs to ask.
- **While it works:** the four steps and a football memory game (turn two cards, find the six pairs, drawn icons). If the coach is mid-game when the drill is ready, it waits for **Show my drill**.

## Describing made easy (DRILLGEN-5, owner, 2 Dec 2026)

- **Practice type first, then three ready ideas** for that type (12 types × 3, in all 7 languages). Tap one and it fills the box; change a word if you like.
- **The description is optional** once a practice type is chosen; the AI then designs a typical practice of that type for the numbers and space chosen (API: an empty description is accepted only with a type).
- **Speak instead of typing:** a mic button by the box, in the app's language (Chrome, Edge, Safari; hidden in Firefox). The words appear in the box to check before generating. In Chrome and Edge the browser sends the audio to its own speech service; we never receive or keep audio.
- **Fix for the live site (nginx.conf):** `Permissions-Policy` said `camera=(), microphone=()`, which blocked the camera and microphone on tacticoach.co.uk for **Record Yourself and the voice-over** as well. It now allows them for our own pages only: `camera=(self), microphone=(self)`. Deploy the web nginx config with this release (`nginx -t`, then reload). A test guards it (`tests/unit/permissionsPolicy.test.ts`).

## First real call (2 Dec 2026)

- The first call with the real key failed: Claude Haiku 5.5 refuses the `temperature` setting ("deprecated for this model"). Removed from the Claude request; a test guards it.
- The owner now gets the provider's own reason with a failure (`detail`), and the dialog says "busy" only when the daily cap is reached (it said "busy" for every failure).
- After the fix: a 4v2 rondo in 7.4 s, every football check passed, $0.0011 (first call writes the cache; later calls read it and cost less).

## Placement fixes and prompt dg-2026-12-02b (DRILLGEN-6, 2 Dec 2026)

**Web (`src/drillgen/compile.ts`, `validate.ts`):** the engine now does four things before the checks:

- **Spreads** players who would finish on each other.
- **Opens a passing angle** for a receiver whose pass would cross an opponent ("show for the ball").
- **Places a presser on one side**, so they never stand in the lane the pressed player plays next. A defender still tight on a passer shifts as the ball goes past.
- **Allows 1 m on the halfway line** for a shot.

The checks use the same distances (now in `compile.ts`). Regression tests use the AI's real answers (`tests/unit/drillgenPlacement.test.ts`, `tests/fixtures/drillgenBakeoff20261202.ts`).

**API:**

- **Prompt `dg-2026-12-02b`:**
  - no player refs or home/away in coach text; gender-neutral;
  - yards for US coaches;
  - one clever rule that serves the objective;
  - progressions change one constraint;
  - must ask when the squad size is unknown.
- **Output limit 4,000 tokens** (one German answer was cut off at 2,500).

**Result on the 33 dev requests:**

| Measure | Before | After |
|---|---|---|
| Checks pass first time | 33% | 83% |
| Checks pass after the repair | 70% | 100% |
| Intent | 100% | 100% |
| Errors | — | 0 |
| Cost per request | — | $0.0012 |

See `docs/ai/eval/2026-12-02b-anthropic-claude-haiku-5-5.md`. The holdout split and the coach quality score are still to run.

## Admin changes (2 Dec 2026, owner)

- **Admin → AI lab removed.** The board's AI button is where drills are made and tested now. The page, its tests and its styles are gone; `/api/drillgen/generate` is unchanged.
- **Admin → AI usage:** each table now scrolls inside its own box (sideways and down, header row kept in view), cells stay on one line, and the latest-calls list shows how many calls it holds.
- **Finishing drills** may count up to 24 players in the waiting line (`MAX_FINISHING_QUEUE`), so a squad of 16+ fits one station.

## Drills that move like football (DRILLGEN-7, 3 Dec 2026, Brazilian coach's review)

**Web only** (`src/drillgen/compile.ts`). Brief: `tacticoach-frontend/docs/briefs/2026-12-03-ai-drill-motion-v2.md`.

- **Off-ball reactions:** every player the AI did not name now reacts each moment.
  - Attackers find a support spot: an open lane to the ball, a sensible distance, apart from team-mates, never offside in games with goals.
  - Defenders shift towards the ball and stay goal-side.
  - Keepers slide across their goal.
- **The receiver shows for the ball:** a receiver standing still moves sideways into an open lane before the pass.
- **Moment length follows the action:** 1.8–4 s instead of a fixed 3 s.
- **Checks:**
  - `STILL` now judges only what the AI asked for.
  - Players off the ball step out of a shot's path.
- **Not yet:**
  - the offside check on the AI's own runs;
  - the teaching layer in the video;
  - longer stories;
  - the ball being won.
- **Tests:** `drillgenMotion` (new), plus `drillgen`, `drillgenPlacement`, `aiDrillBoard` and `templateBeats`; the prompt self-check passes.

## Steps 2–4 of the coach review plan (DRILLGEN-7, 3 Dec 2026)

**Step 2 · Football rules.**

- New `OFFSIDE` check (Law 11) in practices with goals. A receiver may not be ahead of the ball and the second-last defender when the pass is played. A run in behind must start in the same beat as the pass.
- The pass and shot lane checks now sample 40 points instead of 10. They had missed a defender standing 0.65 m from a pass.
- Fixture `ssg-4v4-gk` fixed: its run was offside. Two real AI answers (mx-4, en-us-1) are now correctly refused, and the repair fixes them.

**Step 3 · The video shows the idea.** Prompt `dg-2026-12-03c`; the schema gains:

| Field | What it does |
|---|---|
| `drill.purpose` | One line shown while players set up (the board's message; Discard restores the coach's own) |
| `drill.marks` | Lines drawn on the area: end zones, halfway, thirds, channels |
| `beat.focus` | A vision cone on the key player |
| `beat.question` | One stop-and-think pause before the key beat |

Bad teaching words are dropped with a warning; they never fail a drill.

**Step 4 · Stories.** Trigger → decision → result in up to 4 beats. The prompt says receivers show sideways, and runs in behind go with the pass.

**Ask fix (`dg-2026-12-03b`):** any number in the request counts ("1v1s", "6 kids"). On 3 Dec, three clear requests had asked for the player count needlessly; all now draw, and the 3 vague ones still ask.

**33-request test (`dg-2026-12-03a`, engine with steps 1–2):**

- 23 of 27 drills passed first time; 27 of 27 passed after the repair.
- Intent 100%.
- Over-asks: 3, fixed in `03b`.

**Remade Brazil drills:** `TACTICAL_COACH/02_Marketing/Coach_Review_Brasil_v2_2026-12/`.

**Tests:**

- web `drillgenMotion`, `aiDraftPurpose`, plus the drillgen, AI dialog and `templateBeats` tests (184 passing);
- API `drillgen` (47 passing);
- typecheck and eslint clean in both.

## Second-opinion review fixes (REVIEW-2026-12-03, Gemini's review checked line by line)

| Fix | What changed |
|---|---|
| **R1** | `POST /outcome` `failed` refunds a credit only for the caller's own undecided first answer that was actually repaired. It was any row, even a kept one, up to 10 a month. |
| **R3** | AI usage counts Kept and Discarded once per drill. A repaired drill was counted twice. |
| **R4** | The 402 message for a finished trial or lapsed plan now says AI drills come with a plan. |
| **R5** | Squad names are also removed from the answers and the kit. Short names ("Al", "Jo") match only as written, so "de", "al" and "in" in a coach's text stay words. |
| **R6** | A call to a model with no price counts 1 cent against the daily cap (it counted $0). |
| **R7** | A Gemini answer blocked for safety is reported as a refusal. |
| **R8 (web)** | Offside applies only to games played to small or big goals: not mini goals, 1v1s, rondos or possession. `en-us-1` (3v3 to pugg goals) now passes. |

**Tests:** API `drillgen` (52 passing), web drillgen area (184 passing); typecheck clean.

## Winning the ball and clean movement (DRILLGEN-8, DRILLGEN-9, 3 Dec 2026)

Requested by the Brazilian coach's review: his pressing drill never showed the ball being won, and players passed through each other.

- **DRILLGEN-8 · Tackles and interceptions.** Prompt `dg-2026-12-03d`; the schema's acts gain `tackle` (to = the player with the ball) and `intercept` (cuts out this beat's pass).
  - The engine places the tackler next to the carrier, and the interceptor on the pass line. The ball ends with the winner, and everyone reacts to the new possession.
  - New checks: `WIN_TEAM` (only an opponent wins it), `INTERCEPT_NO_PASS`, `TACKLE_ALONE`, `TACKLE_RANGE`, `INTERCEPT_RANGE` (press first, then tackle).
  - An interception is never judged offside.
- **DRILLGEN-9 · Nobody runs through anybody.** The engine checks every move along its path (not only where it ends). A run that crosses another player bends round him. An off-ball reaction stops short or steps out of the way. A crossing it can't fix is a warning (`OVERLAP_MOVE`).
- **Deploy:** the API and web go together (the new acts are refused by an older web build's engine).
- **Tests:** web `drillgenWin.test.ts` and `drillgenMidMove.test.ts` (checked on the editor's real motion plan); API `drillgen.test.ts` (DRILLGEN-8).

## Pressing as a unit and line-breaking passes (DRILLGEN-10, 3 Dec 2026)

From the Brazilian coach's second review: "a team presses as a unit, together", and "passes must break lines, not be played at the players". The brief addendum is in the web repo, `docs/briefs/2026-12-03-ai-drill-motion-v2.md`.

- **Press as a unit (engine).** When a player presses or tackles, his nearest team-mate covers behind him (goal-side, a touch inside). The next nearest close the carrier's nearest passing lanes. They all start on the presser's trigger.
  - Lanes the drill still plays are never closed.
  - Nobody runs through this beat's pass.
  - Two players who would cross swap jobs.
- **Counter-press start (engine).** In a small-sided game where the team without the ball presses in the first two moments, that team starts in the opponents' half, near the ball it has just lost.
- **Runs into space (engine)** end at the open spot nearest the zone the AI named.
- **Line-breaking passes.**
  - A receiver showing for the ball prefers a spot where the pass goes past opponents.
  - Prompt `dg-2026-12-03e`: one presser per beat (the team moves with him), forward passes between and past two opponents, and "lofted" only to switch play or over a line (about 20 m or more).
- **C1 (Codex review).** Any group size starts clean: a big rondo is spaced round the edge, and anyone else placed on top of someone moves to the nearest free spot.
- **Tests:** web `drillgenUnit.test.ts` (unit, cover, lanes, counter-press, space, C1); updated `drillgen.test.ts`, `drillgenPlacement.test.ts` and `drillgenMotion.test.ts` (the unit's shared timing, its longer sprint of up to 10 m, offside judged only for the team with the ball). API `drillgen.test.ts` (prompt).

## The AI starts from the football problem (DRILLGEN-11 step 1, 3 Dec 2026)

Brief: `tacticoach-frontend/docs/briefs/2026-12-03-ai-tactical-layer.md`. It came from the ChatGPT cross-check of the "How it works" doc.

- **New `src/modules/drillgen/drillgen.library.ts`:** 25 football problems, sorted under 5 game moments. Each says what players learn, typical practices, and how BOTH teams win. It goes into the cached prompt.
- **Prompt `dg-2026-12-03f`:** decide the moment, then the problem, then the practice. Both teams must have a way to win, including what the defenders do after winning the ball.
- **Schema:**
  - the drill gains `moment` and `problem`;
  - the sheet gains `rules` (2–4 lines) and `success` (one line);
  - an older answer without them still reads.
- **Web:** the AI draft bar shows "How it runs and how each team wins" and "How you know it worked". The two new keys are in all 7 locales, and the en-US overlay is regenerated.
- **Tests:** API `drillgen.test.ts` (DRILLGEN-11: library, prompt, schema); web `aiDrillBoard.test.tsx` (the bar), plus the i18n parity and terminology tests.

## Both teams' aims on the board, and the reset (DRILLGEN-11 step 2, 7 Dec 2026)

- **Prompt `dg-2026-12-07a`:** the drill gains two fields.
    - `counter`: what the team without the ball attacks when it wins it (`miniGoals`, `gates`, `endLine` or `none`).
    - `reset`: a caption for how the next repetition starts.
- **Engine:**
    - the counter-target is drawn at the end that team attacks (two mini goals, two cone gates, or a yellow line);
    - only in practices with no goals, because a box with goals already draws one at each end;
    - a final moment `drill_reset` jogs everyone back to their start positions, untangled, with the reset caption;
    - the ball stays where the move left it.
- **Tests:** web `drillgenAims.test.ts`; API `drillgen.test.ts` (DRILLGEN-11 step 2).

## End-to-end audit fixes (AUDIT-2026-12-07: #1, #2, #4, #5, #9)

The audit played 17 drills through the editor's motion plan: 12 real AI answers and our 5 examples.

| # | Finding | Fix |
|---|---|---|
| 1 | The AI's written sheet was lost on Keep | New **"Keep as drill sheet"** button: it keeps the board and opens a new drill sheet with the objective, organisation, coaching points, progressions, rules, success line, area, players and key point filled in, plus the drill as its first picture. The hand-over goes through sessionStorage. Copy is in all 7 locales. |
| 2 | The ball flew through a player in 3 of 17 drills (0.2 token radii in our small-sided example) | `untangle` treats the pass or shot in flight as an obstacle that never gives way; the player bends round it or steps out of its path. |
| 4 | Players frozen for the whole video in 7 of 17 drills | Unmoved off-ball players shift with their team's block each beat: a small move, clear of everyone's path. Rondo attackers hold the edge. Now 2 of 17 drills, both the same drill (it appears in two of the test sets). |
| 5 | Pressing unit made long, crossing runs | Lane-closers take a short step of 4–6.5 m; the cover may go further. |
| 9 | Finishing drills refused for offside | `offsideApplies()`: off by default in finishing practices, on in small-sided games to small or big goals. The AI sets `offside` to `on` or `off` when the coach says so (prompt `dg-2026-12-07b`). |

**Tests:**

- web `drillgenAudit.test.ts` (14 tests) and `aiDrillBoard.test.tsx`;
- API `drillgen.test.ts` (#9);
- the drill, i18n and terminology tests: 840 passing.

## Videos that keep moving (MOTION-FLOW, 8 Dec 2026)

**Problem (owner, 8 Dec 2026):** "stuck, then it starts after a second". The coach's videos and the Instagram reel opened on a still board for 3.4 s. The pressing video froze for 1.3 s mid-way.

- **Web, all boards (`videoExport.ts`):**
    - a stop-and-think question on the FIRST move no longer freezes the opening; it is the caption while that move plays;
    - later questions hold for 2.2 s (was 3.5 s).
- **AI engine:** on a shot, team-mates follow in for the rebound and defenders recover towards the goal. The picture no longer freezes while only the ball moves.
- **Result:** the 5 Brazil videos have no freeze longer than 0.4 s (measured frame by frame).
- **Tests:** `boardTeach.test.tsx` (MOTION-FLOW), `drillgenAudit.test.ts` (MOTION-FLOW).

## Animation QA, layer 1 (AI-ANIM-QA, 9 Dec 2026)

- **New web test `drillgenAnimationQA.test.ts`:** 18+ real AI drills (corpus `tests/fixtures/drillgenCorpus.ts` plus the 2 Dec bake-off) and our examples are played on the 2D video's own timeline. That means the editor's loading, the motion plan and the video's schedule. Limits: still ≤ 0.6 s (≤ 0.3 s at the start), centres ≥ 1 token radius apart, ball ≥ 0.9 radius from third players, no frozen players, ≤ 9.5 m/s, no teleports, never pressing alone. `KNOWN` lists the 4 that still fail, with reasons; the list only shrinks.
- **Found and fixed:**
    - Players sprinted at **12–20 m/s**. An untangle bend turned a 4 m move into a 19 m loop; bends are now at most a third longer than the straight run.
    - Runs timed on the pass didn't fit their moment; a moment now lasts the wait plus the run at 5.5 m/s.
    - The reset is a jog (3.5 m/s).
    - Top speed across the corpus: 20 → 9.2 m/s.
- **Still open (`KNOWN`):** 3 near-collisions in AI-named runs (two in the drills sent to the Brazilian coach) and 1 pass past a team-mate.
- **Layer 2 (live, on the Mac):** `tests/e2e-live/ai-animation.spec.ts` exports the real video and reads the file with ffmpeg (`lib/videoMotion.ts`). Run it before each release; `E2E_AI=1` adds 3 fresh AI drills. The reader was checked on the coach's files: the 7 Dec videos fail (3.4 s at the start, a 1.3 s freeze), and the 9 Dec ones pass (longest still 0.4 s).
- **Brazil package:** the videos were re-exported as `brasil-v6-*` with the speed fix, and the PDF and zip rebuilt.
- **Near-collisions fixed (9 Dec):**
    - A run into space is checked again once everyone's end is known, so it never ends on or runs through a team-mate (Brazil pressing, beat 3).
    - A team-mate standing waiting for the ball may take a short step (≤ 3 m) out of a run's way.
    - A presser closes down along a clear line, and curves round the player on the ball only when there's no clear side (Brazil counter-attack, beat 1).
    - A bent run's extra length counts in the moment's length.
    - Runs timed on the pass are placed on the editor's clock (struck at about 0.9 s).
    - The reset jog may curve more.
- **`KNOWN` is down from 4 to 3:** a reset brush in the Brazil pressing drill, the 15 × 12 m possession (too tight), and a pass past a team-mate (bake-off de-2).

## AI on drill sheets, part 1: make the sheet from scratch (SHEET-AI, 9 Dec 2026)

Web only; the API is unchanged (it is the same `/drillgen` request). Brief: `tacticoach-frontend/docs/briefs/2026-12-09-ai-drill-sheets.md`.

- **Where:**
    - **Library → Drill sheets → "New sheet with AI"**, next to "+ New Drill Sheet".
    - **"Make with AI"** in the top bar of a new, unsaved sheet.
    - Both buttons show only to coaches the AI is open to (`getDrillgenAccess`).
- **What happens:** the same AI dialog as the board opens. The result fills the sheet (title, age, players, area, time, set-up, rules, how to win, coaching points) and draws the picture in slot 1.
- **The sheet is a draft:**
    - It is **Private and not saved** until the coach presses **Keep sheet**. Autosave is off while the banner shows.
    - **Discard** throws it away and returns to the library.
    - The banner lists what the AI assumed.
    - Keep and discard are recorded against the generation, the same as on the board.
- **"Keep as drill sheet"** from the board's AI draft now opens the sheet in the same draft mode. Before, it autosaved straight away as Shared (found in the 9 Dec editor check).
- **Copy:** `sheetAi.*` and `aiDrill.{rules,success,keepSheet}` in all 7 languages; en-US overlay regenerated.
- **Tests:** `tests/unit/sheetAi.test.tsx` (5) plus the drillgen and sheet suites (914), typecheck and eslint clean.
- **Checked in Chrome:** "New sheet with AI" opens the dialog on `/drill-sheet?blank=1&ai=new`.
- **Not yet built:** part 2 (the kids' card helper) and part 3 (improve one box: Sharper / For kids / Translate). Both will be free up to a monthly cap on plans with AI; a full drill stays 1 credit.

## To test on the Mac

1. API `.env`: `DRILLGEN_ENABLED=true`, `DRILLGEN_TESTERS=` (test coaches' emails, comma-separated), and the key for the provider you're testing: `ANTHROPIC_API_KEY=…` (Claude, the default) — or `DRILLGEN_PROVIDER=openai`, `DRILLGEN_MODEL=gpt-6-luna`, `OPENAI_API_KEY=…` — or `DRILLGEN_PROVIDER=gemini`, `DRILLGEN_MODEL=gemini-3.8-flash` (uses `GEMINI_API_KEY`).
2. `npx prisma migrate deploy`, then `npx prisma generate`, restart the API.
3. Signed in as the owner (or a listed tester): the **AI** button in the board's top bar. The owner also has **Admin → AI lab** and **Admin → AI usage**.
4. Bake-off (each costs well under $0.10 for the 35 dev requests on the cheap models):
   - `npx tsx scripts/drillgen-eval.ts --self-check` (no AI: the prompt's own examples pass the engine)
   - `npx tsx scripts/drillgen-eval.ts --provider anthropic --model claude-haiku-5-5`
   - `npx tsx scripts/drillgen-eval.ts --provider openai --model gpt-6-luna`
   - `npx tsx scripts/drillgen-eval.ts --provider gemini --model gemini-3.8-flash`
   - `--lang tr` for one language, `--limit 5` for a quick try. Keep `--split holdout` for the release candidate.
5. Read the reports in `docs/ai/eval/`. Pick the model with the lowest cost per drill that passes every check after its repair and understands every language.

## Production

Nothing to do until the owner decides to try it there: leave `DRILLGEN_ENABLED` empty. When it is turned on: provider key, `DRILLGEN_DAILY_USD`, and list the chosen provider as a sub-processor in the Privacy Policy before any coach uses it (`DRILLGEN_OPEN`).

## Tests

API: `tests/drillgen.test.ts` (25) and the full suite (103 files, 1,607 tests), typecheck clean. Web: `drillgen`, `drillgenEval`, `drillgenClient`, `drillgenLab`, `drillgenLabOff`, plus `noHardcodedCopy`, `adminControlsThemed`, the admin tests and `templateBeats`; typecheck and eslint clean. Checked in a browser with a mocked API: the lab generates, shows the result, and opens the drill on the board.

**Not tested against a real model:** no provider key is available in the sandbox. The provider request shapes follow each provider's docs (read 1 Dec 2026); the first real run of the bake-off is the check.

## AI drills that behave like football (FOOTBALL-V2, 14 Dec 2026, the Brazilian coach's blind review)

Brief: `tacticoach-frontend/docs/briefs/2026-12-14-ai-football-behaviour.md`.

**API changes**

- **Prompt `dg-2026-12-14a`:**
  - new acts: `cross`, `cover`, `block`;
  - half-space lanes (`leftHalf`, `rightHalf`) and box spots (`nearPost`, `farPost`, `penaltySpot`, `edgeOfBox`);
  - up to 6 beats;
  - every drill must show its problem (a press plus cover or block; an overlap; a cross) and an outcome (the ball won, or a shot);
  - the rondo example now ends with the ball won.
- **Schema:** the new acts; `problem` passed to the engine (`toDrillSpec`). The problem switches on the team shapes and the purpose checks.
- **`DEFAULT_MAX_OUTPUT` 4000 → 6000.** The wing-attack drill wrote about 4,900 tokens and was cut off three times; the coach saw only "the AI could not answer". Only the tokens written are paid for.
- **A provider error is logged with its reason** (`PROVIDER: …` in `ai_generations.issues`).

**Web engine** (only for drills that carry `problem`; older drills keep their board):

- teams start in a real shape;
- goal-side marking;
- the shape slides with the ball;
- pass and move;
- rondo players shuffle along their line;
- crosses with box runs;
- cover and block;
- purpose checks.

**The coach's 3 requests on the new prompt** (`br-v8-*` in the corpus):

- All 3 were ready first time, with no repair.
- Every shape and animation check passes.
- The videos are in `TACTICAL_COACH/02_Marketing/Coach_Review_Brasil_v8_2026-12` (not sent yet).

**Cost per drill:**

| Drill | Cost |
|---|---|
| Rondo (first call, cache cold) | $0.0024 |
| 4v4 | $0.0017 |
| Wing attack (4,869 tokens out) | $0.0026 |

That is about 0.2p per drill, inside the 0.5p planned.

**Tests:**

- web: `drillgenShape.test.ts` (29), all 204 drillgen, sheet and AI tests;
- API: `drillgen.test.ts` (64);
- `--self-check`: 3/3 prompt examples pass.

Typecheck and eslint are clean in both repos.

## External review fixes (AI-REVIEW-1218, 18 Dec 2026)

Each finding below was checked against the code before it was fixed.

1. **Runs to a box spot were refused** (web, `compile.ts`): `nearPost`, `farPost`, `penaltySpot` and `edgeOfBox` fell through to "run to a team-mate" and failed as QUEUED ("waiting in the line"). The prompt tells the AI to use them, so crossing drills were sent for repair or failed.
   - Now they are runs to a place.
   - A later receiver's box run also counts for "where does the ball go next".
2. **Long AI moments, split into pieces** (web, `splitFrames.ts`, `store.ts`, `aiDraft.ts`):
   - **The first moment is split too:** the Start positions frame goes in first, because frame 0 is never split.
   - **Each piece keeps the pass type** (a lofted cross stays lofted) and the stop-and-think question (on the first piece).
   - **A run timed on the pass keeps its wait** across the pieces.
   - **Curved runs stay curved,** except where a bend, cut into pieces, would bring two players together. That piece runs straight.
3. **Words a little too long are trimmed** (API, `drillgen.schema.ts`): before, the whole answer was refused as unreadable. A title over 120 characters, a fifth coaching point, more than 5 rules or 8 assumptions, and the other limits are now cut to size.
4. **The bake-off script passes tonight's numbers to the AI and to the checks** (`scripts/drillgen-eval.ts`), as the app does, when a request carries them.

**Not changed, on purpose:**

- An `ask` with no questions still returns the AI's best-guess drill.
- Movement arrows stay off by default.

**Tests:**

- **Web:**
  - `splitFramesKeep.test.ts` (5, new);
  - AI-REVIEW-1218-1 in `drillgenShape.test.ts`;
  - all 253 drillgen, sheet, motion and AI tests;
  - the editor tests that use splitting or the Start positions frame (153).
- **API:** `drillgen.test.ts` (65).
- **`--self-check`:** 3/3.
- Typecheck and eslint are clean in both repos.

## The website at launch: AI drills and AI drill sheets (AI-SITE, 18 Dec 2026, owner)

**Web only.** Everything here appears only with `VITE_AI_DRILLS=true` in the website build. That is the same switch as the AI part of the pricing page; turn it on when the generator opens to coaches.

- **New page `/ai-football-drills`:** what AI drills and AI drill sheets do, how a drill is made (3 steps), the 4 checks, languages, credits per plan, 6 short answers, and a call to action. Before launch it forwards to the home page.
  - Structured data: FAQPage and SoftwareApplication JSON-LD.
- **Home page:** an AI block after the facts strip ("Describe the practice. The AI draws it.") with a link to the new page. Not shown to players or parents.
- **Why page:** "coming next" becomes "AI drills are here", with a link.
- **Search and AI assistants:**
  - The home page title and snippet name the AI drill generator in all 7 languages, both at build time (`localize-html.mjs`) and in the app.
  - `llms.txt` gains an "AI drills and AI drill sheets" section and the page link.
  - The page is pre-rendered and added to `sitemap.xml`.
- **Copy:** `site.ai.*` and `launch.meta_*_ai` in all 7 languages; the en-US overlay is regenerated.
- **Tests:** `aiSite.test.tsx` (8), `brandClaims` updated. All 684 SEO, landing, copy and locale tests pass; typecheck and eslint are clean.
- **To preview locally:** put `VITE_AI_DRILLS=true` in the website's `.env.local`, restart the dev server, and open `/ai-football-drills`.

**Update, same day (owner):** the `VITE_AI_DRILLS` switch is removed, because TactiCoach launches with AI.
- The AI page, the home and Why AI blocks, AI credits on the pricing page and the AI SEO are always on. The sitemap lists `/ai-football-drills`.
- "AI drills" is linked in the top bar and the footer, in all 7 languages.
- Delete `VITE_AI_DRILLS` from the server's web `.env`; it does nothing now.
- Who can make AI drills is still decided by the API (`DRILLGEN_ENABLED` / `DRILLGEN_OPEN`).

## Prices always shown (18 Dec 2026, owner)

**Web only.** The `VITE_SHOW_PRICES` switch is removed: the pricing section, the Pricing link (top bar and footer) and the prices in `llms.txt` are always on, and the "launching soon" strip is gone.
- Delete `VITE_SHOW_PRICES` from the server's web `.env`; it does nothing now.

## Who gets AI drills: Pro and Club only (AI-ACCESS, 18 Dec 2026, owner)

**API and web.** AI drills are not for every account.
- **Pro:** 100 a month. **Club:** 75 a month per coach. **Owner:** unlimited.
- **Free trial and Basic:** no AI. They see the AI button locked with a "Pro" tag; a tap opens the Pro upgrade. Players and parents never see it.
- **API:**
  - `AI_TRIAL_CREDITS = 0` and Basic 0 (`lib/ai-credits.ts`); new `planHasAi`.
  - Once `DRILLGEN_OPEN=true`, `/generate` refuses a plan without AI with 403 `ai_needs_pro`, and `/access` returns `upgrade: true`. The owner and `DRILLGEN_TESTERS` are unchanged.
- **Web:**
  - The board's and the drill sheet's AI buttons show locked for `upgrade`. A typed `?ai=new` link does not open the dialog without access.
  - The pricing cards: an AI line on Pro and Club only.
  - The AI page, its FAQ and `llms.txt` say "Pro and Club; the trial and Basic don't include them", in all 7 languages. The AI button's tip loses "(testing)".
- **At launch:** set `DRILLGEN_OPEN=true` (with `DRILLGEN_ENABLED=true`) in the API `.env` and restart.
- **Tests:**
  - API `drillgen.test.ts`: 66 pass.
  - Web: 725 pass (AI board and sheet buttons, pricing, AI page, locales, landing).
  - `tsc -b` and eslint are clean.

**Update, same day (AI-ACCESS-2, owner):** AI credits come with **every paid plan**; only the free trial has none.
- **Credits:** Basic 20 a month (`AI_MONTHLY_CREDITS.basic = 20`), Pro 100, Club 75 per coach. The trial stays at 0.
- **API:** the refusal is now 403 `ai_needs_plan` ("AI drills come with every paid plan: Basic, Pro and Club.").
- **Web:**
  - A trial coach sees the AI buttons locked with a small padlock; a tap opens the "on a paid plan" upgrade.
  - **Pricing cards rewritten in plain words** in 7 languages. The cards say "AI credits", the trial says "No AI credits", and a new "What is an AI credit?" box explains: 1 credit = 1 AI drill, either animated on the board (downloadable as a video) or a complete drill sheet; credits renew on the 1st.
  - The AI page, its FAQ and `llms.txt` match. In `llms.txt`, Basic is now described as 4K with the badge (it wrongly said 720p).
- **Tests:**
  - API `drillgen.test.ts`: 66 pass.
  - Web: 741 pass.
  - `tsc -b` and eslint are clean.

## Basic: unlimited videos, and shorter plan cards (VIDEO-UNLIMITED, 18 Dec 2026, owner)

- **API:** `LIMITS.basic.videoExports` is now `null` (unlimited; it was 10 a month). Basic's videos still carry the TactiCoach badge; Pro's carry the coach's own badge.
  - Only the trial is metered now (3 videos).
  - Tests: `plan-limits` and `capabilities` updated; 215 pass across the plan, entitlement, trial and drillgen tests.
- **Web:**
  - **Plan cards cut to short lines** in 7 languages; each card is about 40% shorter. The "What is an AI credit?" box is shorter too.
  - The video upgrade message now says every paid plan downloads unlimited videos.
  - `llms.txt` is updated.
- **No migration.** The change applies on the API restart.

## AI always on: switches removed (AI-LIVE, 19 Dec 2026, owner)

- **The two switches are gone.** `DRILLGEN_ENABLED` and `DRILLGEN_OPEN` are removed from the code and from `.env.example`. The generator is always on.
- **Who can use it is decided by the plan:**
  - Basic, Pro and Club: yes.
  - Free trial: sees the button locked, and the API refuses with 403 `ai_needs_plan`.
  - Players and parents: never.
  - The owner, and the emails in `DRILLGEN_TESTERS`, always (testers get at least Pro's credits).
- **What the server still needs:** `ANTHROPIC_API_KEY`, plus `DRILLGEN_PROVIDER` and `DRILLGEN_MODEL` (defaults: anthropic, claude-haiku-5-5). Without a key the button shows, but the AI answers "busy".
- **Server `.env`:** delete `DRILLGEN_ENABLED` and `DRILLGEN_OPEN`; they do nothing now.
- **Tests:** `drillgen.test.ts`, 65 pass; typecheck is clean.
- **Update, same day:** `DRILLGEN_TESTERS` is removed too.
  - AI access is decided only by the plan; the owner always has it.
  - To let someone try AI drills, give them a Basic, Pro or Club plan.
  - Delete `DRILLGEN_TESTERS` from the server `.env`.

## AI drills switched on per user (AI-SWITCH, 19 Dec 2026, owner)

**Migration `73_user_ai_drills`:** adds `users.ai_drills` (BOOLEAN, default false). **Run `npx prisma migrate deploy` before restarting the API.**

- **Who gets AI drills:** only users the owner switches on in **Admin → Users → ⋯ → "Switch AI drills on"**, and you as the owner.
  - Everyone else sees no AI button at all, paid or not.
  - A switched-on user still needs editor access (a plan or the trial).
- **Credits:** from the user's plan (Basic 20, Pro 100, Club 75). A switched-on user on the free trial gets Pro's 100 a month.
- **Rules:**
  - Coach and club accounts only. The API refuses to switch it on for a player or parent (422).
  - Refusal for a user who isn't switched on: 403 `ai_not_enabled`.
  - The Plan column in Admin shows an "AI drills on" badge.
- **Tests:**
  - API: `drillgen` and `admin` (137 pass).
  - Web: `adminAiSwitch`.
  - Typecheck is clean in both repos.

## Live check of AI drills (23 Dec 2026)

**Checked on tacticoach.co.uk as the owner:**
- `/api/drillgen/access` answers allowed.
- A real "4v2 rondo" was made in about 11 s, cost $0.0013, prompt `dg-2026-12-14a`.
- No console errors.

**Fixed (web only):**
- **AI-BAR-ROOM:** the AI draft bar sat over the top of the pitch and hid the top row of the drill (the player on the ball, the ball and two cones). While a draft shows, the board now moves down by the bar's height. Not on phones.
- The dialog's eyebrow lost "· TESTING", in 7 languages.

**Tests:** `aiDrillBoard` passes; `tsc -b` and eslint are clean.

## "That didn't work" on the live site (AI-GK, 23 Dec 2026)

**What the owner's usage log showed:** 5 of one coach's 6 requests on 23 Dec failed after the repair (en-US). Every repair still had `NUMBERS_GK`.

**Why:**
- The check said the practice must use **exactly** the goalkeepers picked in the dialog.
- The prompt says a rondo or possession practice has gk 0.
- So with 1 or 2 keepers picked, those requests could never pass, even after the repair.

**Fix:**
- **Web (`validate.ts`):** more keepers than the coach has is still refused. Fewer is now a note (`LEFT_OVER_GK`): the keeper plays outfield or does their own work.
- **API:** the prompt is now `dg-2026-12-23a`. The keeper count is a maximum, and the AI says in "assumed" what unused keepers do.

**Tests:**
- Web: 244 drill-engine tests pass.
- API: `drillgen` 65 pass.
- Both typechecks are clean.

**Deploy:** both repos — the website for the check, the API for the prompt.

## AI quality fixes from the live review (AI-QUALITY, 23 Dec 2026)

Review: `tacticoach-frontend/docs/reviews/2026-12-23-ai-drill-quality-review.md`. **Deploy both repos.**

**API:**
- **AI-CUTOFF:** the output cap is now 8,000 (was 6,000) and the timeout 70 s. An answer cut off at the cap is asked once more, shorter, instead of returning 503.
- **Prompt `dg-2026-12-23b`:**
  - Practices about the team on the ball show it **succeed first**.
  - The pocket for `betweenLines` and the release for `overload` are spelled out.
  - Warm-ups are never a shooting queue; under-12s have no line longer than 3.
  - Goalkeeping is built around the keeper.
  - The coach's space is kept (half pitch = half the format's pitch).
  - "organisation" no longer repeats the numbers, goals or keepers.

**Web (football checks, `validate.ts`, run in the browser before the repair):**
- **New errors**, so the automatic repair fixes them:
  - `SUCCESS_FIRST`
  - `PURPOSE_BETWEEN`
  - `PURPOSE_OVERLOAD`
  - `WARMUP_ACTIVE`
  - `YOUNG_QUEUE`
  - `SPACE_MATCH`
- **New note:** `SPACE_PER_PLAYER`.
- The engine now gets the form's topic, space, format and age (`engineCtx`).
- **AI-SHAPE:** after a win, the new team on the ball spreads out (fixes the known narrow counter-attack `br-v4-contra`).
- **AI-FACTS:** a kept AI drill sheet's organisation starts with a line written from the drill, for example "6 v 6 · a mini goal at each end · no keepers", in 7 languages.
- **AI-FORM:** the AI dialog warns (never blocks) when the coach's choices clash, in 7 languages:
  - keepers picked for a rondo, possession or warm-up;
  - no keeper for finishing;
  - more than 12 players in a small space;
  - fewer than 6 in a big space;
  - typed numbers ("5v2") above tonight's count.
- The "testing" label is gone (earlier today).

**Tests:**
- Web: 256 AI tests pass, plus 627 language and drill-sheet tests (`tsc -b` and eslint clean). New tests:
  - `aiFormChecks`;
  - an AI-QUALITY batch on the 17 live drills (`tests/fixtures/drillgenLive20261223.ts`);
  - AI-FACTS.
- API: `drillgen` 66 pass (cut-off retry test added).

**Check after deploy:**
- Re-run the 24-request batch on the new prompt.
- Watch Admin → AI usage for "failed after repair". The old prompt's answers trip the new checks in 8 of 17 cases, and the new prompt asks for exactly what they check.

## Live re-test on prompt `dg-2026-12-23b` (24 Dec 2026)

**The run:** 13 first answers, then the repair for each one the checks refused.
- **First time:** 6 of 13 passed.
  - **Better than before:** the U9 warm-up is now a possession game (no queue); the U11 finishing line is short; the German 3v2 shows the release.
- **Refused first time:**
  - the space for a half pitch, 3 times;
  - a rondo pass lane, twice;
  - a corner using a third runner;
  - a goalkeeping drill (no shot);
  - success-first, once.
- **After one repair:** 5 more pass (11 of 13).
  - **The goalkeeping drill still failed (NO_SHOT).** Fixed: GK-PRACTICE lets a goalkeeping practice end with the keeper's distribution.
  - **The 13th could not be repaired: the API refused the repair with 422.** **Fixed: REPAIR-LEN.** The new checks' messages are longer than the API's 200-character limit:
    - API: the limit is now 500;
    - app: trims at 480 and sends at most 20 issues.

    A coach with that drill would have got an error. **Deploy both repos.**
- **Still open:**
  - the AI reads "half pitch" as a quarter (halves both sides) and then shrinks numbers into a big area;
  - team shape fails in 5 of 7 team games (static, narrow, clustered), and 2 games had a collision;
  - one corner on 64 x 50 m runs too fast.
- **Tests:** web drillgen + repairLen (52); API drillgen 67. `tsc -b`, eslint and the API typecheck are clean.
