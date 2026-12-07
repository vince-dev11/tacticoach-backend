# AI Drill Generator: review of the 27 Oct report, checked against the code (1 Dec 2026)

**What this is.** A review of *TactiCoach AI Drill Generator — Design & Credit System Report* (27 Oct 2026), in the owner's five steps: (1) how the animation works today, (2) whether the plan fits it, (3) what to ask coaches, (4) how to get a near-perfect result, (5) which AI, at the lowest token cost. It reads the report next to the code and the earlier design, `AI_Editor_Design_and_Plan_2026-10-19.md` (in this folder). Nothing is built yet.

**Level 4** (football-product-expert: core capability).

---

## The short answer

The report is a good product plan: the coach problem, the form, the football checks, the credit ledger and the cost guardrails are right. Three things in it should change before any build:

1. **The AI must not write positions.** The report has the model return the Start positions as x/y. The 19 Oct design (and this review) says the AI returns football words only (who, which group, which zone, which action), and our own code places and animates the players. That is where most of the accuracy comes from, and it cuts the AI's output by about 80%.
2. **Reuse the editor's football code; only the AI is new.** "Build from scratch, nothing reused" should mean "nothing from the old AI module" (deleted 27 Oct). The editor already has a large part of the generator: formations, areas, templates with movement, starter boards, 14 session themes × 7 formats, refit to tonight's numbers, the practice card, the motion plan and the football tests. Rebuilding them would be slower and less accurate.
3. **Several facts have changed since 27 Oct.** Payments are Paddle now, not Stripe; boards are public by default since 17 Nov; the old `AI_ENABLED` flag no longer exists; Gemini 3.8 Flash doubles in price on 1 Jan 2027; and "adapt to 11 players" already exists for free, so it shouldn't cost a credit.

With those changes the cost per drill falls from the report's $0.004–0.03 to about **$0.001 (0.1p)** on Claude Haiku 5.5, and the quality bar becomes measurable rather than hoped for.

---

## 1. How the animation works today (what the AI has to produce)

| Part | Where | What it is |
|---|---|---|
| Board space | `editor/types.ts` | A fixed 1400 × 720 design space; each pitch (full, half, third, 5v5/7v7/8v8/9v9, a box of any size 8–80 m) maps metres onto it (`pitchGeometry.ts`). |
| Objects | `BoardObject` | Players (home, away, neutral; `gk`, `label`, `role`, `slot`), the ball (`football`), cones, mini goals, goals, mannequins, poles, gates, zones and areas. Each has a stable `ref`. |
| Start positions | frame 0 | "Start positions": where everything stands. |
| Movement | `Frame` 1..n | Per object `ref`, a list of curved steps (start, end, control point). Plus, per frame: `duration` (3 s by default), `note` (≤ 80 characters), `timing` (a run starts with the frame, after the pass is struck, or after it arrives), `passes` (feet, space, driven, lofted) and `teach` (spotlight, stop-and-think question, where a player looks). |
| Ball | `motionPlan.ts` | Not scripted separately: a ball moving on its own is a pass, a ball moving with a player is a dribble. The plan then gives real speeds: players accelerate and brake, a pass slows on the grass, the other team reacts 0.3 s after a pass. |
| Football tests | `tests/unit/templateBeats.test.ts` | Every object tracked in every frame; nobody runs further than a human can in a beat; the ball always leaves a player and arrives at one; nobody stands on anybody; a pass never rolls through a player; a press has its trigger. |
| Building blocks | `formations.ts`, `areaLayout.ts`, `queues.ts`, `templates.ts` (36 set-ups, about a dozen with movement), `lib/starterBoards.ts`, `lib/sessionPlans.ts` (14 themes × 7 formats, with organisation, rules, coaching points, success criteria, progression, regression), `refit.ts`, `practice.ts` | Code that already turns football words and numbers into boards and sheets. |
| Saved board | `fabric-io.ts SavedBoard` | `canvas.objects` + `tcMeta`, and `frames[]` with steps per object and the frame data above. |

**What this means for the AI.** The editor's movement is "one beat at a time": a frame is one moment (one pass, the runs it sets off), with a few named timings, not free-form seconds. So the AI's job is to say *what happens in each beat*, in football words. The report's event list (pass, receive, carry, run, press, possession change, shot) fits this well, but its "release time / arrival time" in seconds does not: those should be the frame order plus the editor's `timing` and pass types.

## 2. The report, point by point

| Report says | Verdict | Why / change |
|---|---|---|
| Form + quick prompt; ask once if something that changes the drill is missing | **Keep** | Matches the 19 Oct design. Pre-fill from team set-up (format, age, roster size, country). |
| AI returns sheet + Start positions (x/y) + movement as events | **Change** | Events for movement: yes. **Positions: no.** The AI names groups, roles and zones; `formations`/`areaLayout`/`queues` place them. Coordinates are the main cause of overlaps and off-pitch players, and the biggest share of output tokens. |
| "Built from scratch, nothing reused" | **Change** | Reuse the editor's football code (section 1). Only the AI part is new; the old AI module stays deleted. |
| One repair retry, validators as code, never AI-checking-AI | **Keep** | Matches the research in the 19 Oct design. |
| 30 hand-checked examples to start | **Keep, start larger** | 36 templates and the session plans' warm-up, main practice and game for 14 themes × 7 formats exist; convert the best into the example format instead of writing 30 from zero. |
| ~5k output tokens per drill | **Change** | With football words instead of coordinates, a drill is about 0.6–1k output tokens (spec + sheet words). See section 5. |
| "Adapt to 11 players" = 1 credit | **Change** | Already built and free: Tonight's numbers (`refit.ts`, `TonightsNumbers.tsx`). No AI and no credit. Use the AI only when the coach changes the *idea*. |
| Full session = 6 credits; season block later | **Later** | Ship single drills first (as the 19 Oct design scoped). A session can then be composed from drills plus the existing session themes. |
| Credits: reserve → commit / release, ledger, 402 `CREDITS_REQUIRED` | **Keep** | The `AiUsage` and `AiCorrection` tables still exist (kept on 27 Oct); extend or replace them with the wallet and ledger. |
| Top-up packs via Stripe Checkout, "left after VAT and Stripe" | **Change** | Paddle is merchant of record: packs must be Paddle products, VAT is Paddle's, and the fee is 5% + 50¢ (Paddle asks products under $10 to contact them for pricing). A £2.99 pack leaves about £1.95 after VAT and fee, so start packs at £4.99. Credits are a new money flow: run the payments-security checklist. |
| New board "private by default" | **Update** | Since 17 Nov boards are public by default. An AI draft should open unsaved; when the coach saves, the normal save dialog applies (public, with the untick). |
| `AI_ENABLED` flag, "AI-powered" brand guard | **Update** | That flag was removed with the old AI. The new generator needs its own switch (API and web), and the brand guard rule keeps working against it. |
| Gemini 3.8 Flash as a candidate | **Note** | Its price doubles on 1 Jan 2027 ($1.50 in / $7.50 out per 1M tokens). |
| No child data to the provider; coach tool only; "AI draft" label | **Keep** | Plus name redaction from the 19 Oct design (squad names in a typed prompt are replaced before sending). |
| Football validators list | **Keep, add three** | Add: the animation tests above run on every result (they exist already); every frame has at most one pass; neutrals/jokers are counted in the numbers. |

## 3. What to ask the coach

Ask as little as possible: most answers already exist in the coach's **team set-up** (country, age band, format, roster size). The form only needs what changes from week to week.

| Field | Asked? | Source / options | Why it matters |
|---|---|---|---|
| What are we working on | **Yes** (chips + optional line) | The 14 session themes (possession, passing, 1v1, finishing, defending, pressing, transition, build-up, wide play, combinations, receiving, switching, running with the ball, compact) plus warm-up, rondo, set piece, goalkeeping | Decides the practice family and the phase of play |
| Players tonight | **Yes**, pre-filled | Roster size from team set-up | Numbers must add up; extras get a rotation or second area |
| Goalkeepers | **Yes**, pre-filled | 0, 1, 2 | Goals vs mini goals; GK practice needs ≥ 1 |
| Space | **Yes** | Full · half · third · a box (length × width) | Area per player, pitch template |
| Minutes | **Yes** | 10 · 15 · 20 · 30 | Work–rest, progression timing |
| Format | No (team set-up) | 3v3 … 11v11 | Never inferred from age |
| Age band | No (team set-up) | u7 … senior, two-year bands | Intensity, wording, complexity |
| Level | Optional | Beginner · Intermediate · Advanced (default Intermediate, shown as assumed) | Constraints, touches |
| Kit | Optional | Cones, mini goals, bibs (2 or 3 colours), balls | Uses only what the coach has |
| Focus / notes | Optional, 100 / 300 characters | "Press on the back pass" | Narrows the idea |

Rules: the form path needs **no AI to find missing fields** (code checks them), so questions cost nothing. Only a typed sentence goes to the AI to be understood, and then at most three questions, each with a one-tap default. Everything filled by default is shown in "What I assumed".

## 4. Getting a near-perfect result

"Perfect every time" cannot be promised by any AI. What can be guaranteed is that **no drill that breaks a listed football rule ever reaches a coach**, and the rest is measured. The design gets there in layers, each removing a kind of error:

1. **The AI chooses, our code draws.** The AI returns a small `PracticeSpec` (groups, roles, zones, actions per beat; section 5.1 of the 19 Oct design), never coordinates. Placement, spacing and movement come from tested code, so the same spec always gives the same, clean board.
2. **Practice families as the backbone.** Each common practice (rondo, possession with targets, 1v1 channel, finishing with a server, press from a trigger, build-out vs a press, SSG, overload, transition game…) is written once as a parametrised family: numbers, area and goals adapt to the coach's form. The AI picks a family and fills its parameters, or composes a new one from the same vocabulary when nothing fits. Families come from the existing templates and session plans, checked by a coach.
3. **Constrained JSON for the shape, code for the meaning.** Enums for every choice, integer ranges for numbers, `maxItems` on lists. Then the football validators and the animation tests.
4. **One targeted repair.** Only the failing part and the failing rules go back to the AI. Still failing: the coach is told, no credit is spent.
5. **Preview before it lands.** The animation plays with the sheet and "What I assumed"; Keep · Change ("make the area smaller") · Discard.
6. **Measured, not assumed.** A test set of real coach requests (all 7 languages) with agreed answers, a held-out part never used for tuning, and a coach panel rating samples blind. Release gates: hard rules 100%; intent ≥ 90%; coach panel "use as is or small edit" ≥ 80%; beta keep rate ≥ 60%.
7. **Learning from corrections.** What coaches move after keeping a drill (the `AiCorrection` table already stores this as a small diff) shows where the families or the layout engine are wrong, and those get fixed in code.

## 5. Which AI, and keeping tokens low

### Prices (per 1M tokens, checked 1 Dec 2026)

| Model | Input | Cached input | Output | Source |
|---|---|---|---|---|
| **Claude Haiku 5.5** | $0.10 | $0.01 | $0.50 | Anthropic pricing page |
| GPT-6 Luna | $0.10 | $0.01 | $0.50 | Third-party trackers only; confirm on OpenAI's page |
| Gemini 3.8 Flash, to 31 Dec 2026 | $0.75 | $0.075 | $3.75 | Trackers; the 19 Oct design read Google's page |
| Gemini 3.8 Flash, from 1 Jan 2027 | $1.50 | $0.15 | $7.50 | As above |
| Claude Sonnet 5.5 (repair fallback only) | $2 | $0.10 | $10 | Anthropic pricing page |

(Haiku 5.5's prices rise above 100k-token prompts; our prompts are about 6k.)

### Recommendation

Run the bake-off the report and the 19 Oct design both describe, on our own test set, with **Claude Haiku 5.5 and GPT-6 Luna as the main candidates** and Gemini 3.8 Flash as the third. Ship the one with the lowest **cost per kept drill** that passes every hard rule. On price alone Haiku 5.5 and GPT-6 Luna are 15× cheaper per output token than Gemini 3.8 Flash from January. Use Sonnet 5.5 only when the cheap model fails its repair, capped near 10% of requests. Keep everything behind one provider interface (`src/config/gemini.ts` already has the start of one: Gemini or any OpenAI-compatible API), so switching is a setting.

(Note: this review was written by Claude, an Anthropic model. The recommendation rests on the published prices and on the bake-off, which should decide.)

### How to keep the tokens down

| Lever | Saving |
|---|---|
| Football words, not coordinates: a drill is a ~700-token spec instead of ~5k tokens of positions and frames | ~80% of output, the costliest part |
| One call returns the spec and the sheet words together (split into two only if the schema hits a provider limit) | One fixed prompt paid once |
| The fixed part (football rules, vocabulary, schema; ~4k tokens) is byte-identical on every call and cached | ~90% of that input |
| 1–2 retrieved examples, written as compact specs (~300 tokens each), not whole boards | Most of the variable input |
| Thinking/reasoning off or at its lowest setting, and a hard `max_output_tokens` (about 1.5k for a drill) | Thinking tokens are billed as output |
| No AI where code already answers: missing fields (form), refit to tonight's numbers, the same request retried (idempotency cache) | Those calls cost nothing |
| No AI judge on live requests; the test set runs on the batch API | Batch is half price |
| Short keys and enums in the schema; words generated straight in the coach's language (no translate step) | Smaller in and out |

### Cost per drill (estimate, to be replaced by logged averages)

One call: ~4k cached + ~1.5k fresh input, ~1k output; one repair on 1 in 5 drills.

| Model | Per drill | 1,000 drills |
|---|---|---|
| Claude Haiku 5.5 | ≈ $0.0008 | ≈ $0.80 |
| GPT-6 Luna (tracker prices) | ≈ $0.0008 | ≈ $0.80 |
| Gemini 3.8 Flash from Jan 2027 | ≈ $0.012 | ≈ $12 |

At under 0.1p a drill on the cheapest model, credits are about fairness and abuse rather than cost: the plan allowances in the report could be more generous (an owner decision), and the daily spend cap and rate limit still apply.

## 6. Suggested order

1. **No AI yet (deterministic):** the `PracticeSpec` schema; practice families from the existing templates and session plans; layout and animation engine on the editor's code; validators from `templateBeats`; the test set (with the held-out part). The engine can be demoed with hand-written specs.
2. **The AI:** provider interface, the single prompt with cached rules and retrieved examples, the bake-off, name redaction.
3. **The coach:** form pre-filled from team set-up, quick prompt, preview with "What I assumed", Keep · Change · Discard, 7 locales, coach-only (UI and API lockdown).
4. **Money:** credit wallet and ledger (reserve → commit / release), plan allowances, Paddle packs later, payments-security checklist.
5. **Beta, then launch** on the gates in section 4.

## 6a. Phase 1 built (1 Dec 2026): the engine, no AI

Owner's decisions (1 Dec): AI writes football words, not positions; reuse the editor's football code; single drills first; bake-off Haiku 5.5 / GPT-6 Luna / Gemini 3.8 Flash; start with the no-AI engine; coaches write in their own language, so the AI must understand them.

In `tacticoach-frontend/src/drillgen/` (it reuses the editor's code, so it lives next to it for now; phase 2 decides how the API runs the same code):

| File | What it does |
|---|---|
| `spec.ts` | `DrillSpec`, the language the AI will speak: family, numbers, keepers, area (m), goals, who has the ball, and 1–4 beats of `pass` · `carry` · `run` · `press` · `shoot` in football words (places are `attacking-right`, `middle-centre`…, relative to the player's own team). `checkSpec` refuses anything else, including coordinates. |
| `families.ts` | Five practice families placed in metres: rondo, possession, small-sided game, 1v1, finishing (with a waiting line at a cone). |
| `compile.ts` | Spec → board on the drill's own box pitch (`box_30x20_none`…): Start positions plus one editor frame per beat, with the editor's pass types and run timing (a press sets off on the pass). |
| `validate.ts` | The football checks, each with a code and a one-line reason for the AI's repair: numbers vs tonight's players, rondo has a defender and an overload, keepers need goals, a press has its trigger, the ball only moves from the player who has it, one pass per beat, no one runs off with the ball, no one ends on anyone, a pass never goes through an opponent, a shot is taken in the attacking half and not through a defender. Gaps are measured with the token's size on that pitch, so a big area is checked as it looks. |
| `fixtures.ts` | Five example drills (the first entries of the example library). All pass every check, and also the editor's own motion-plan checks (`templateBeats` style). |
| `eval.ts` + `tests/fixtures/drillgenRequests.ts` | The intent test set, v1: 41 requests in all 7 languages plus mixed ("4v2 rondo yapalım"), each with an agreed answer or the questions to ask; 8 held out. The answers are a first draft and need a coach reviewer before they gate a release. |
| `devHook.ts` | Development only: `tacticoachDrill.load('rondo-4v2')` in the browser console draws a drill on the board. |

Tests: `tests/unit/drillgen.test.ts` and `drillgenEval.test.ts` (51). What the pictures showed and was fixed: a shot from the team's own half through two defenders (now refused: `SHOT_RANGE`, `SHOT_LANE`), and a press finishing on top of the player on a 40 m area (gaps now follow the token size).

Not in phase 1 (known): players not named in a beat stand still (no automatic defensive shape); keepers don't move; areas are boxes only (no half or third of a real pitch yet); left-over players are flagged, not given a second area; the words (title, organisation, coaching points) come with the AI in phase 2.

## 6b. Phase 2 built (1 Dec 2026): the AI, ready for the bake-off

API `src/modules/drillgen/` (schema, prompt, three providers, pricing, service, route), migration `72_ai_generations`, `scripts/drillgen-eval.ts` (the bake-off), web `src/lib/drillgen.ts` (engine check + one repair) and **Admin → AI lab**. Off unless `DRILLGEN_ENABLED=true`; owner-only until `DRILLGEN_OPEN=true`. How to run it: `docs/deploy/Deploy_AI_Drill_Generator_Phase2_2026-12-01.md`. Not yet run against a real model (no key in the sandbox).

## 7. Decisions for the owner

1. AI returns football words only, our code places and animates (recommended), or the report's coordinate output?
2. Reuse the editor's football code for the generator (recommended)?
3. Bake-off candidates: Haiku 5.5, GPT-6 Luna, Gemini 3.8 Flash. Agreed?
4. Scope of v1: single drills only (recommended), sessions later.
5. Credits: given ~0.1p a drill, keep the report's allowances or raise them; smallest Paddle pack £4.99?
6. Who writes the test set's agreed answers with me (you, a panel coach, native speakers)?

---

## Sources

- The report: *TactiCoach AI Drill Generator — Design & Credit System Report*, 27 Oct 2026 (uploaded).
- `docs/ai/AI_Editor_Design_and_Plan_2026-10-19.md` and `AI_Strategy_Research_2026-10-19.md` (this folder).
- Code: `tacticoach-frontend/src/editor/{types,store,motionPlan,templates,formations,areaLayout,refit,practice,pitchGeometry,fabric-io}.ts`, `src/lib/{sessionPlans,starterSession,starterBoards,team}.ts`, `tests/unit/templateBeats.test.ts`; `tacticoach-api/prisma/schema.prisma` (`AiUsage`, `AiCorrection`), `src/config/gemini.ts`; `docs/setup/Paddle_Setup_2026-11-25.md` (Paddle fee).
- Anthropic pricing: https://platform.claude.com/docs/en/about-claude/pricing (read 1 Dec 2026).
- Gemini pricing (trackers; Google's page should be re-read before the bake-off): https://www.morphllm.com/gemini-api-pricing , https://ai.google.dev/gemini-api/docs/pricing
- OpenAI GPT-6 Luna (trackers only): https://pricepertoken.com/pricing-page/model/openai-gpt-6-luna , https://benchlm.ai/openai/api-pricing
