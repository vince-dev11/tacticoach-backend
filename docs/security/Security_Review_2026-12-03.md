# Security review: 3 Dec 2026 (whole app)

**Scope:**

- **Both repos**, focused on what changed since the 23 Oct review:
  - the AI drill generator and AI credits;
  - Paddle billing and webhooks;
  - family accounts;
  - activity tracking and the Ask assistant;
  - the CSP and headers;
  - proxy and rate-limit set-up.
- **Plus a fresh pass over the basics:** routes without sign-in, ownership on `:id` routes, unsafe SQL and HTML, uploads, outbound calls, secrets in git, and `npm audit`.

**Method:**

- code reading;
- automated scans (route and auth grep, an ownership heuristic over every route with a path parameter, unsafe-API grep, secret patterns over tracked files, `npm audit --omit=dev`);
- a test for every fix.

The rules and the procedure are now a skill: `.claude/skills/tacticoach-security/SKILL.md` (in both repos).

**Not covered:**

- the live server: nginx on the host, firewall, Cloudflare, TLS and HSTS (see V1, V2);
- the Paddle and Stripe dashboards;
- an external penetration test.

## Summary

| Sev. | # | Finding | Status |
|---|---|---|---|
| **High** | S1 | AI drills free of credits and spend limits by sending a fake "repair" | **Fixed** |
| **High** | S3 | API behind nginx without `trustProxy`: every per-IP limit shared by all visitors; nginx's IP recorded as the visitor's | **Fixed in code; deploy and check nginx (V1)** |
| Medium | S2 | CSP let scripts from the whole of unpkg.com run on our pages | **Fixed** |
| Medium | D1 | `react-router` / `react-router-dom` 7.18.4: two advisories (high) | Not reachable (no SSR or data router); **upgrade to 7.18.5** |
| Medium | D2 | `fast-uri` 4.2.2 (via Fastify): URI parsing advisories (moderate) | Not reachable (we validate with zod, not URI formats); upgrade with Fastify |
| Low | D3 | `prisma` CLI (`effect` ReDoS), `cross-spawn` (Windows only), `mariadb` (ed25519 TLS crash) | Build or tooling only, or not our set-up; accepted |
| Low | L1 | Uploads trust the browser's declared file type (no byte check) | Recommend a magic-byte check |
| Low | L2 | Sign-in tokens in localStorage: any XSS would be account takeover | By design; CSP and DOMPurify are the defence (S2 tightens it) |
| Low | L3 | `?next=` check on Login and Signup accepts `/\x` | Not exploitable (router-only navigation); align with `safeNext()` |
| Verify | V1 | Host nginx must send `X-Forwarded-For` (and, behind Cloudflare, the real client IP) | Owner / server |
| Verify | V2 | HSTS at the TLS layer; port 3001 closed to the internet | Owner / server |

---

## S1 · Free AI drills through "repair" (High, fixed)

**Where:** `src/modules/drillgen/drillgen.routes.ts` (`POST /api/drillgen/generate`).

**What happened:**

- A repair round is free by design: the engine refused the first answer, so the AI fixes it once and the coach doesn't pay again.
- But the API accepted `repair: { previous, issues }` with **any** content. It didn't check that a first answer existed.

**Exploit:** a tester or (once open) any coach sends every request as a "repair", with made-up `previous` and `issues`.

- They get unlimited new drills.
- No credits are counted.
- Each call still costs us money, up to the daily cap. The cap would then refuse everyone else for the rest of the day.

**Fix:**

- **The repair must name the generation it repairs** (`repair.generationId`).
- **The API checks that generation:**
  - it's the caller's own;
  - it's a first answer (`repair: false`), `status: 'ready'`, from the last 15 minutes;
  - it hasn't been repaired yet (once per generation, held in memory).
- Otherwise the API answers 409 `repair_refused`.
- **The browser** sends the id from the first answer's meta and doesn't ask for a repair when it has none.

**Tests:**

- API: `tests/drillgen.test.ts`, "SEC-2026-12-03 S1":
  - a repair of someone else's or an old generation → 409;
  - the caller's own → 200 once, then 409;
  - no id → 422.
- Web: `tests/unit/drillgenClient.test.ts` (S1).

## S3 · Every visitor shared one IP (High, fixed in code)

**Where:** `src/app.ts` (Fastify options), `src/config/env.ts`.

**What happened:**

- The API runs behind nginx (runbook: "the `/api` block in nginx is live"), and Fastify didn't trust the proxy.
- So `request.ip` was nginx's address (127.0.0.1) for every request.

**Impact:**

- **Per-IP limits were shared by all visitors.** This covers the global 100 a minute, login, register (20 an hour), the contact form (5 an hour), the collaboration form (5 an hour) and coach-page contact (3 an hour).
  - After launch, five contact messages in an hour from anyone blocks the form for everyone.
  - A busy minute of normal traffic trips the global limit for all.
  - A single attacker can lock out sign-ups.
- **The address stored as evidence was the proxy's**, not the visitor's: collaboration agreement acceptance (`acceptAgreement`) and logs.

**Fix:**

- New setting `TRUST_PROXY`, default `loopback`.
- Only nginx on the same box may set `X-Forwarded-For`. A request from anywhere else can't fake its address.
- `true` is refused at start-up.
- Documented in `.env.example`.

**Test:** `tests/security-20261203.test.ts`:

- through the local proxy, the forwarded address is used;
- from anywhere else, the header is ignored;
- `true` throws.

**Deploy:** see V1. If Cloudflare is in front, nginx must pass the **real** visitor IP (`real_ip_header CF-Connecting-IP` with Cloudflare's ranges in `set_real_ip_from`), or every visitor shares Cloudflare's few addresses instead.

## S2 · CSP allowed all of unpkg.com (Medium, fixed)

**Where:** `nginx.conf` (`$csp`, `script-src`).

**What happened:**

- `script-src` listed `https://unpkg.com`.
- unpkg serves **every** npm package, so any script published there could run on our pages if an attacker found a way to inject a `<script src>`.
- Sign-in tokens are in localStorage (L2), so that would mean account takeover.
- We use unpkg only for one file set: the ffmpeg.wasm core the video exporter loads.

**Fix:** pinned to the exact path, `https://unpkg.com/@ffmpeg/core@0.12.10/`.

**Test:** `tests/unit/cspPolicy.test.ts`:

- `script-src` has no `unsafe-eval`, no `unsafe-inline`, no bare shared CDN and no `https:`;
- the pinned path matches the version in `videoExport.ts`;
- `frame-ancestors`, `object-src`, `base-uri` and `form-action` are locked;
- every block that serves the app sends the policy and basic headers.

**Deploy:** reload the web nginx config (`nginx -t`, then reload). Then check that a video export that needs the ffmpeg fallback still works (Safari or Firefox).

## Dependencies (`npm audit --omit=dev`, 3 Dec 2026)

**Web:** `react-router` and `react-router-dom` 7.18.4 have two advisories:

- [GHSA-2rq8-3rm6-2w8f](https://github.com/advisories/GHSA-2rq8-3rm6-2w8f): denial of service in SSR document rendering;
- [GHSA-qhgm-jj2j-75wj](https://github.com/advisories/GHSA-qhgm-jj2j-75wj): prototype pollution in the turbo-stream deserializer used by data loading.

TactiCoach uses `<BrowserRouter>` (declarative mode) with no SSR and no data router, so neither is reachable. It's still a patch release: on the Mac, `npm i react-router-dom@^7.18.5`, then run the routing and auth tests.

**API:**

- **`fast-uri` 4.2.2** (moderate, several URI-parsing advisories) comes through Fastify's JSON-schema compiler. Our routes validate with zod and don't use URI formats, so it isn't reachable. Upgrade with the next Fastify patch that pulls `fast-uri` 4.2.3 or later.
- **`prisma` / `@prisma/config` / `effect`** (ReDoS) is in the Prisma CLI's config loader: build and migrate time only, with our own config.
- **`cross-spawn`** is a Windows batch-file injection; we don't run on Windows.
- **`mariadb`** crashes with ed25519 auth over zero-config TLS; that's not our database auth. It was accepted in the 23 Oct review and is still accepted.

**Secrets:** no secret patterns in tracked files in either repo, and `.env` is not tracked (only `.env.example`).

## Low findings

**L1 · Uploads trust the declared type.**

- `readUpload` checks the browser's `mimetype` against an allow-list and a size cap, and SVG is already excluded.
- A crafted upload could still claim `image/png` while holding other bytes. It's stored in S3 and served from the S3 host (not our origin) with the declared type, so the impact is small.
- **Recommendation:** check magic bytes (PNG, JPEG, WebP, MP4, PDF) in `readUpload`.

**L2 · Tokens in localStorage.** This is a known trade-off: there are no cookies, so no CSRF. The defence is a strict CSP (S2), DOMPurify on every piece of user HTML, and no third-party HTML. Keep those rules (they're in the skill).

**L3 · `?next=`:**

- Login and Signup accept a path that starts with `/` but not `//`, so `/\evil.com` gets through.
- The value only goes to the router's `navigate()`, which stays inside the app, so it isn't an open redirect today.
- **Recommendation:** use the same `safeNext()` everywhere so a future `window.location` use can't make it one.

## To verify on the server (owner)

**V1 · Host nginx `/api` block:**

- **Forwarded headers:** `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `proxy_set_header X-Real-IP $remote_addr;`.
- **Behind Cloudflare:** `set_real_ip_from <Cloudflare ranges>;` and `real_ip_header CF-Connecting-IP;`.
- **Check after deploy:** the API log's `remoteAddress` / `req.ip` shows real visitor addresses, not 127.0.0.1.

**V2 · TLS and firewall:**

- Strict-Transport-Security is sent on tacticoach.co.uk (Cloudflare or the host nginx).
- Port 3001 isn't reachable from the internet (the API listens on `0.0.0.0`). Use a firewall rule, or bind to 127.0.0.1.

## Checked and sound

- **Sign-in:**
  - access and refresh tokens use separate secrets, each at least 32 characters (start-up refuses otherwise);
  - refresh, reset and invite tokens are hashed;
  - `authGuard` rejects refresh and verify-email tokens.
- **Ownership:** every route with a path parameter references the caller or is public by design (certificates by code, shared links by token). Family routes go through `myChild` (the parent's own link); articles through `authorId`.
- **Lockdown:**
  - the player and parent guard is deny-by-default, and the AI routes aren't on its allow-list;
  - minors are refused at checkout (`ask_parent`);
  - admin uses `requireOwner`, with the role read from the database.
- **Validation and output:**
  - zod on bodies and params, with errors as 422;
  - no `$queryRawUnsafe`; `Prisma.raw` only on our own column map;
  - `dangerouslySetInnerHTML` only on `renderMarkdown` output (DOMPurify);
  - the team-updates page builds HTML from constants only.
- **Webhooks:** Paddle's signature is checked on the raw body with `timingSafeEqual`, inside a time window; Stripe as reviewed on 23 Oct.
- **Network and headers:**
  - CORS uses an explicit origin list;
  - helmet is on;
  - the API uploads cap is 60 MB at transport level, plus per-type caps;
  - `maxParamLength` is bounded.
- **Outbound calls** go to fixed hosts only: AI providers, Paddle, Google, PostHog, Sentry and our knowledge pack. No user-supplied URL is fetched.
- **Browser:**
  - `window.tacticoach` and `tacticoachDrill` exist only in development builds;
  - no `target="_blank"` without `rel`;
  - `Permissions-Policy` limits camera and microphone to our own pages.
- **AI:**
  - squad names are redacted before the prompt;
  - prompts are not stored;
  - answers are schema-constrained JSON checked by the engine and shown as text;
  - the provider's error detail goes to the owner only;
  - the daily spend cap and hourly per-account limits apply, and credits are enforced on the server (with S1 closed).

## Tests run

- **API:** full suite, 104 files and 1,628 tests passing; typecheck clean.
- **Web:**
  - drillgen, AI dialog, credits, placement, CSP and Permissions-Policy tests (103 passing);
  - typecheck and eslint clean.
