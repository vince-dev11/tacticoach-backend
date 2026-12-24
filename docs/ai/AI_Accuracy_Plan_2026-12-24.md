# AI drills: accuracy research and the final-stage plan (24 Dec 2026)

**Asked by the owner:** "research AI accuracy, find what we are missing, how to improve the AI. We are at the final stage."

**Read with:**
- `tacticoach-frontend/docs/reviews/2026-12-23-ai-drill-quality-review.md` (the live review of 17 drills);
- the AI-QUALITY fixes of 23 Dec (deploy note `Deploy_AI_Drill_Generator_Phase2_2026-12-01.md`).

## 1. What "accurate" means for a TactiCoach drill

A drill is accurate when **all five** hold. Today we measure only the first one at the moment a coach uses it.

| # | Layer | Question | Measured today? |
|---|---|---|---|
| A | **Rules** | Numbers, offside, passing lanes, pressing trigger, space, queues | Yes, every drill (`validate.ts`); one repair |
| B | **Movement** | Plays cleanly: no collisions, no ball through a player, nobody frozen, real speeds | **Only in tests** (`animationQA`), not when a coach makes a drill |
| C | **Team shape** | Width, depth, goal-side, spacing | **Only in tests** (`shapeQA`). Live: 6 of 9 team games fail |
| D | **Intent** | Is it the practice the coach asked for (topic, idea, "two runners", age)? | Partly: purpose checks for 6 problems |
| E | **Coaching value** | Would a good coach use it? Realistic, everyone involved, clear rules, a challenge, the sheet matching the board | **Not measured**, except by the Brazilian coach's blind scores (2/5 and 1/5 in Dec; later versions not scored) |

## 2. What the research says (and what it means for us)

**1. Generate, then verify, then pick the best.**
- Sampling several answers and letting a verifier choose beats a single answer. In code and math tasks, a reasoning verifier improves solved problems by 16–64% relative (Google DeepMind, *Generative Verifiers*). Cheap filters first, then the expensive judge, give the best accuracy for the cost.
- Recent work on structured outputs combines a quality scorer with **deterministic constraint penalties**. That is exactly our engine.
- *For us:* we already have the best verifier anyone could want: a football engine that checks rules, movement and shape. We only ask for **one** answer and **one** repair.

**2. Feedback loops help, then plateau.**
- Iterative refinement gains about 20% over one-shot generation (*Self-Refine*). With **external** feedback (tests, tools) gains are steady.
- Gains level off after a few rounds (*Feedback Friction*). Self-only critique can amplify the model's own bias.
- *For us:* our repair is external feedback (good). A second round is worth having for errors only; more than 2 rounds isn't.

**3. Show the model good examples close to the request.**
- Choosing examples per request, from a pool of good ones, beats fixed examples: up to +21 F1 in one study (dynamic few-shot for knowledge-graph questions). *Medprompt* picks its examples the same way. The gains shrink when the pool doesn't resemble the request.
- *For us:* the prompt has **3 fixed examples** (rondo, 1v1, finishing). A build-up, pressing or set-piece request sees no example of its own kind.

**4. Evals decide, not opinions.**
- Anthropic's guidance:
  - keep **capability evals** and **regression evals** separate;
  - grade automatically where possible, with an LLM judge **checked against humans**;
  - keep a **held-out set** so the prompt isn't tuned to the test.
- Golden-set practice: re-run a fixed set on every prompt or model change, and fail the change if the score drops. 50–100+ cases for generation tasks.
- *For us:*
  - The bake-off harness exists (`scripts/drillgen-eval.ts`, 33 dev + held-out requests). It was **last run on 2 Dec**; the prompt has changed many times since.
  - It scores intent and rules, not movement, shape or coaching value.

**5. LLM-as-judge works only when calibrated.**
- Strong judges reach substantial agreement with experts (κ ≈ 0.6 in a legal benchmark; 79–92% agreement in others). Weak judges and judge-written rubrics agree poorly across models and with humans.
- Use a **fixed expert rubric**, a strong judge model, and check it against coach scores (Cohen's κ) before trusting it.

**6. More "thinking" is not the main lever.**
- Raising the reasoning budget has diminishing returns. **Planning structure** (decide the problem, then the practice, then the beats) closes most of the gap between small and large models.
- *For us:* the prompt already plans in that order (moment → problem → practice). Haiku with thinking off is right for cost. Test one larger model only on the hard cases.

**7. Real use is a quality signal.**
- Production teams learn from implicit signals (accept/reject, reactions); they are noisy but cheap.
- *For us:* we record Keep / Discard / failed. We **don't** record:
  - what the coach changed after Keep;
  - a quick rating;
  - which practice type or form was asked (prompts aren't stored, rightly, for privacy).

**8. Football practice design.**
- The FA's principles: realistic, game-related practice; transition in every practice; carousel organisation; at least 70% ball rolling time.
- The constraints-led approach: **manipulate task constraints** (space, numbers, rules) to bring out the behaviour; keep the practice **representative** of the match.
- Small-sided game research: area per player drives the demands (usually under about 150 m² a player). Small rule changes make big differences.
- *For us:*
  - Covered by the 23 Dec checks: realism, transition, everyone involved, the space.
  - **Not yet checked:** "one constraint changes in progression and regression", and that the twist actually serves the objective. Those are coaching-value questions for the judge (E).

## 3. What we are missing (the gaps)

1. **No candidate choice.** One answer, one repair. The best verifier (our engine) can't choose between alternatives.
2. **Movement and shape QA never run for a coach.** Drills with a ball through a player, or a static team, are shown as they are.
3. **Fixed examples.** No example of build-up, pressing, transition, set pieces or goalkeeping in the prompt.
4. **The eval harness is stale and partial.** Last run 2 Dec; it doesn't score movement, shape, the new checks or coaching value; it isn't run on every prompt change.
5. **No measure of coaching value.** No calibrated judge, and coach scoring isn't routine.
6. **Thin production signal.** There is no per-practice-type view of Keep rate; we can't tell which types fail. The form (type, space, age, numbers: not the free text) isn't logged.
7. **Intent beyond the 6 purpose checks.** For example "two runners", "two touch" or "in 6 seconds" (a rule the coach named) aren't checked against the drill or the sheet.
8. **Engine shape** (from the 23 Dec review): open-play team shape still fails in 6 of 9 team games. This is our code, not the AI.

## 4. The plan: ranked by effect on what a coach sees

| # | Change | Fixes gap | Effort | Expected effect |
|---|---|---|---|---|
| 1 | **Score every drill with the engine at runtime** (rules + movement QA + shape QA → one score) and treat a bad movement or shape result like an error: it goes to the repair | 2 | S | Collisions and balls through players stop reaching coaches (4 of 16 in the live batch) |
| 2 | **Two candidates, keep the better** (asked in parallel, same prompt; the engine score picks). Only when the first fails or scores low, so the cost stays about ×1.3 | 1 | M | Fewer repairs and fewer "That didn't work". Research: best-of-N with a verifier is the biggest single gain |
| 3 | **Second repair round for errors only** (one more call), then give up | 1 | S | Catches the drills that fail after one repair (the 23 Dec log: 5 of 6 until the GK fix) |
| 4 | **Examples per request**: a library of 15–25 reviewed drills (one or more per problem in `drillgen.library.ts`), the 2 closest to the form's type and problem put in the prompt | 3 | M | Build-up, pressing, set pieces and goalkeeping get a model of what good looks like |
| 5 | **Golden set v2, run on every prompt or engine change:** 60 requests (the 33 + the 24 live + held-out), scoring rules, movement, shape, intent checks, m² a player, active share, sheet-board facts; a pass bar per measure; a report per prompt version | 4 | M | Every change is measured; no silent regressions |
| 6 | **Coaching-value judge:** a fixed rubric (realistic, purpose shown, everyone involved, one-constraint progressions, a twist that serves the objective, age-fit, clear rules), scored by a stronger model on the golden set only (not per coach). Calibrated against 20 coach-scored drills (target κ ≥ 0.6) | 5 | M | A number for "would a coach use it", per prompt version |
| 7 | **Coach scoring routine:** 3 drills a month, blind, from the golden set, to 2 working coaches (the Brazilian coach plus one UK coach); 1–5 on the five layers | 5 | S (owner) | The ground truth the judge is checked against; target average 4/5 |
| 8 | **Production signal:** log the form (type, space, age, format, counts, language; never the free text), the final issue codes and the prompt version; Admin shows the Keep rate per practice type; optional 👍/👎 on the draft bar | 6 | S | We see which practice types coaches discard, and fix those next |
| 9 | **Named-rule checks:** read the coach's words for numbers already done (AI-FORM); add touch limits, seconds and runner counts, compared with the sheet's rules and the drill's acts | 7 | S | "Two touch", "6 seconds" and "two runners" are honoured |
| 10 | **Team-shape engine pass** for open play (width, depth, goal-side each moment), measured by the shape QA on the golden set | 8 | L | Team games look like football (the Brazilian coach's main criticism) |
| 11 | **Model check, once:** run the golden set on Haiku and one larger model; switch only the hard types if the larger is clearly better per £ | — | S | A decision on evidence, not guesswork |

**Suggested order:**
- **Before launch:** 1, 3, 5, 8.
- **First month:** 2, 4, 6, 7.
- **Then:** 9, 10, 11.

## 5. Targets for "near perfect" (the golden set, per prompt version)

| Measure | Target |
|---|---|
| A drill reaches the coach (after repairs) | ≥ 97% |
| Passes the rules first time | ≥ 85% |
| Clean movement (animation QA) | ≥ 95% |
| Team shape (shape QA, team games) | ≥ 90% |
| Intent checks (purpose, named rules) | ≥ 95% |
| Sheet matches the board (facts line) | 100% |
| Players active (non-finishing) | ≥ 70% |
| Coaching-value judge (rubric, 1–5) | ≥ 4.0, judge κ ≥ 0.6 against coaches |
| Coach blind score | ≥ 4/5 average |
| Live Keep rate (from production) | Tracked per type; investigate any type under 50% |
| Cost per shown drill | ≤ $0.006 (today about $0.002–0.003) |

## Sources

**Verify and pick, refinement:**
- Generative verifiers (Google DeepMind): https://arxiv.org/html/2408.15240v1
- Generate-then-rank for code: https://arxiv.org/html/2506.10056v2
- Multi-agent verification: https://arxiv.org/html/2502.20379v1
- Verifying structured outputs (abstract only): https://chatpaper.com/paper/283269
- Self-Refine: https://arxiv.org/pdf/2303.17651
- Feedback Friction: https://arxiv.org/html/2506.11930v2
- Self-bias in self-refinement: https://arxiv.org/pdf/2402.11436

**Examples per request:**
- Medprompt: https://arxiv.org/pdf/2311.16452
- Dynamic few-shot: https://arxiv.org/pdf/2407.01409
- Retrieval-based in-context learning survey: https://www.arxiv.org/pdf/2401.11624

**Evals:**
- Anthropic, Demystifying evals: https://www.anthropic.com/research/demystifying-evals-for-ai-agents
- Anthropic docs, develop tests: https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
- Langfuse, golden datasets: https://langfuse.com/resources/engineering/golden-dataset-evaluation

**LLM judges:**
- https://arxiv.org/html/2602.08672v1
- https://arxiv.org/html/2603.00077
- https://arxiv.org/pdf/2606.09389

**Thinking budget:**
- https://arxiv.org/html/2512.19585v1
- https://arxiv.org/html/2601.11038

**Implicit feedback:**
- https://arxiv.org/html/2505.14946v1
- https://arxiv.org/pdf/2509.18361

**Football:**
- FA, How we coach: https://www.thefa.com/bootroom/resources/england-dna/how-we-coach/coaching-fundamentals-dna
- FA, Constraints: https://www.thefa.com/learning/coaching/how-to-use-constraints-in-your-coaching-session
- Constraints-led learning in development: https://journals.sagepub.com/doi/10.1177/17479541211002335
- Representative design in academies: https://pmc.ncbi.nlm.nih.gov/articles/PMC7427670
- Small-sided game constraints (LJMU): https://researchonline.ljmu.ac.uk/id/eprint/28017/
