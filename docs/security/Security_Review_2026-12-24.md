# Security review and payments readiness (24 Dec 2026)

**Asked by the owner:** "what's left for the payment gateway? … test and review the security end to end."

**Scope:**
- What changed since the 3 Dec review: AI drills and credits, the Pro and Club pricing, the admin AI switch, Paddle, family accounts.
- A re-check of the 3 Dec findings.
- The live site, checked read-only on 24 Dec.
- The rules in `.claude/skills/tacticoach-payments-security`.

## Summary

| Sev. | # | Finding | Status |
|---|---|---|---|
| **High** | P1 | **The live site sends no Content-Security-Policy and no Permissions-Policy.** The CSP in `nginx.conf` is for the container; the host nginx that serves `dist/` never got it. Sign-in tokens sit in localStorage, so the CSP is the main defence if a script is ever injected. | **Snippet ready** (`tacticoach-frontend/nginx/security-headers.conf`, kept in sync by a test). **The owner installs it on the server (V3).** |
| Medium | D1 | `react-router(-dom)` 7.18.4: two high advisories (SSR and turbo-stream; not reachable, as we use neither) | **Fixed:** 7.18.5 |
| Medium | D4 | `dompurify` 3.4.17: `SAFE_FOR_TEMPLATES` bypass (not reachable, as we don't use that option) | **Fixed:** 3.5.2 |
| Low | L1 | Uploads trusted the browser's declared type | **Fixed:** the file's first bytes must match (PNG, JPEG, WebP, MP4, WebM) |
| Low | L3 | `?next=` on Login and Signup accepted `/\…` | **Fixed:** the same `safeNext()` as after paying |
| Low | D2/D3 | API (all build tooling, or not our set-up): `fast-uri` (via Fastify), `semver`, `mysql2` (only inside the Prisma CLI; we connect with the mariadb adapter), `cross-spawn` (Windows), `effect` (Prisma CLI) | Accepted; upgrade with the next Fastify and Prisma releases |
| Low | L4 | nginx shows its version (`Server: nginx/1.24.0`) | `server_tokens off;` (V3) |
| Verify | V1, V2 | From 3 Dec: real client IPs reach the API; port 3001 is closed to the internet | Still the owner's to confirm |

`npm audit --omit=dev` after the fixes:
- **web:** 0.
- **API:** 8, all in the Low row above.

## Payments: what's left

**Today:**
- The code supports both Paddle and Stripe. When `PADDLE_API_KEY` is set, checkouts go to Paddle; otherwise to Stripe.
- On the live API both webhooks answer **503**: neither provider is configured, so no payment can happen yet. That is correct before launch.
- **Paddle rejected the domain** ("Creative Generative AI"). The appeal is with them.

**If Paddle says yes on appeal:**
1. Set `PADDLE_API_KEY`, `PADDLE_ENV=production` and `PADDLE_WEBHOOK_SECRET` (`docs/setup/Paddle_Setup_2026-11-25.md`).
2. Create the webhook for the 6 events.
3. Run one sandbox journey: buy a plan → cancel → refund in Admin → buy a book → refund the book in Paddle.

**If not, pick another provider.** None is set up in the code except Stripe:
- **Stripe directly:** the code is ready (checkout, portal, webhooks, refunds, the 70/30 split).
  - But Stripe is **not** a merchant of record, so TactiCoach must handle UK VAT from the first sale and EU VAT (OSS) itself.
  - The Indian account also needs international payments enabled.
  - The Terms and Refund Policy describe Paddle as the seller and must be rewritten.
  - Talk to your CA first; this is not tax advice.
- **Another merchant of record** (for example Dodo Payments): a new integration (checkout, webhooks, refunds, the 70/30 split), about the size of the Paddle one, plus its own approval.
- **Whichever provider is chosen, before taking money:**
  - add its checkout domains to the CSP;
  - run one test-mode journey from the skill checklist: old checkout tab, double payment, dashboard refund, a minor at checkout.

## What was tested

**API, full suite:** 105 files, 1,654 tests passed. This covers billing, membership, Paddle, ebook purchases, referrals, collaborations, player and parent lockdown, family, admin, AI drills and credits, and the new upload byte check.

**Web:**
- `tsc -b` clean;
- 621 tests covering sign-in, sign-up, checkout, Paddle, sanitising and the guards;
- the new `safeNext` and `cspInSync` tests;
- `npm audit` 0.

**Route scan:** every route needs sign-in, or is public by design:
- the blog, books, certificates, club and coach pages;
- shared links;
- sign-in itself;
- the contact and coach-page contact forms (rate limited);
- the webhooks: signature, or a token for the email hook.

All 64 admin routes, analytics, finance and onboarding sit behind `requireOwner`.

**New since 3 Dec:**
- **AI routes:** `/generate` and `/access` need sign-in and are on no player or parent allow-list. Outcome updates are filtered to the caller's own rows. `/usage` is owner only.
- **AI switch** (`PATCH /admin/users/:id/ai`): owner only, refused for players and parents.
- **The AI token and cost numbers** go to the owner only.

**Paddle webhook:**
- the signature is checked on the raw body;
- each event is handled once;
- a book is paid only by the transaction we opened, recorded at what was paid without tax;
- a `custom_data` user that disagrees with the customer is refused.

**Secrets:** no keys or private keys in either repo. The Paddle sandbox key from November is gone (it still needs rotating if not done).

**Live site, read-only:**
- `/.env`, `/.git/config`, `package.json` and the source files give 404 on both hosts;
- the API refuses unsigned admin and user routes (401);
- HSTS is one year;
- X-Frame-Options DENY, nosniff and Referrer-Policy are set;
- **no CSP or Permissions-Policy** (P1).

## For the owner, on the server

**V3 (P1, L4):** install `nginx/security-headers.conf` as the file says:
1. Include it in the tacticoach.co.uk server block and in every location with its own `add_header`.
2. Add `server_tokens off;`.
3. Run `nginx -t`, then reload.
4. Check: `curl -sI https://tacticoach.co.uk/ | grep -i content-security`.
5. Then open the board, a book video, the AI dialog's Speak button and a video export once: the browser console must show no CSP errors.

**V1, V2** (from 3 Dec): forwarded IPs, and port 3001 closed.

**Paddle:** rotate the sandbox key that was once in `.env.example`, if not done yet.

## Update, same day: package vulnerabilities fixed (owner: "fix what you can")

**`npm audit --omit=dev` (what ships):** API 0, web 0.

**API:** overrides in `package.json` pull in patched releases:
- **Production:**
  - `mariadb` 3.5.6 (the DB driver);
  - `fast-uri` 4.2.4 and 3.1.9 (Fastify and ajv);
  - `semver` 7.8.6.
- **Dev only:**
  - `mysql2` 3.27.0, `effect` 3.22.6, `cross-spawn` 7.1.2 (all Prisma CLI);
  - `vite` 8.3.8 (via vitest; the dev-server RCE advisory).
- **Checked in a clean install:**
  - Fastify 5.12.7 answers requests;
  - the Prisma mariadb adapter loads with mariadb 3.5.6, which connects and fails cleanly with no server.
- **Full audit (dev included):** 2 moderate remain, `minimatch` via `nodemon` (local auto-restart only; needs a nodemon major).

**Web:**
- **Versions:** `react-router-dom` 7.18.5, `dompurify` 3.5.2, `vite` 8.3.8.
- **Overrides:** `cross-spawn` 7.1.2, `parse5` 8.1.1, `glob` 13.0.7, `semver` 7.8.6 / 6.3.2.
- **Checked in a clean install:** a Vite 8.3.8 production build with React Router and DOMPurify works; eslint and vitest start.
- **Full audit:** 16 remain, all build or lint tools, none in the browser bundle. Each needs a major version of its parent:
  - `minimatch` 10 (eslint, typescript-eslint);
  - `glob` (Sentry's Vite plugin);
  - `css-select`, `css-what`, `domutils` (svgo, which only reads our own SVGs at build time).
  - Re-check when eslint 11, svgo 4 and Sentry's next plugin ship.

**Lock files** were edited entry by entry (the sandbox's npm drops the `libc` markers, so those were kept). The server's `npm install` / `npm ci` uses them as they are.
