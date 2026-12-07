# Deploy note: AI credits (2 Dec 2026)

Brief: `tacticoach-frontend/docs/briefs/2026-12-02-ai-credits.md`.

**No migration.** The credits are counted from `ai_generations`. Only the schema comment changed: `outcome` may now be `failed`.

## API

- `src/lib/ai-credits.ts` holds the plan allowances and counts what a coach has used:
  - trial: 15;
  - Basic: 10 a month;
  - Pro: 100 a month;
  - Club: 75 a month per coach;
  - owner: not counted.
- `POST /api/drillgen/generate`:
  - With no credits left, it answers **402** `{ error: 'ai_credits_out', code, message, credits }`.
  - A repair call is never refused.
  - Every answer now carries `credits`, the coach's state after the call.
- `GET /api/drillgen/access` adds `credits` when the coach is allowed.
- `POST /api/drillgen/outcome` accepts `'failed'`. It gives the credit back when the checks refused the drill after its repair, at most 10 a month.
- **Testing:** while `DRILLGEN_OPEN` isn't `true`, a coach listed in `DRILLGEN_TESTERS` gets at least Pro's 100 a month.

## Web

- The AI dialog shows the credit line above Generate. With none left, Generate is off and a "See plans" link shows.
- The pricing page shows AI drills per plan, the AI Coach add-on (+£3.99/month, 300 drills) and the packs (£10 = 150, £20 = 350, £40 = 800).
  - This needs **`VITE_AI_DRILLS=true`** in the web build. Leave it unset until the generator opens to coaches.
- The add-on and packs are **not on sale yet** (phase B). The page says so.

## Tests

- **API:** `tests/drillgen.test.ts`, 39 tests including the AI-CREDITS block. Typecheck clean.
- **Web:**
  - `aiCredits` (page + numbers match the API);
  - `aiDrillCredits` (dialog line, out of credits, 402, refund);
  - `aiDrillBoard`, `aiDrillUsage`, `drillgenClient`, `drillgen`, `drillgenLab`;
  - `i18n`, `noHardcodedCopy`, `terminology`, `pricing`, `pricingSignedIn`, `landingFreeTrial`, `landingLanguage`, `phoneBoard`;
  - typecheck and eslint clean.
- **Checked in a browser:** the pricing page with the flag on (local).
