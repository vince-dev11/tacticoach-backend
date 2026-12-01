# Deploy note: Search Console index fixes (1 Dec 2026)

Web app only (nginx.conf and the build's robots.txt). No API change, no migration.

## What ships (SEO-404S)

- **`/early` and `/early-` redirect (301) to `/early-access`.** Search Console listed both as 404s; they look like a cut-off early-access link shared somewhere.
- **robots.txt keeps crawlers off `/referrals` while the referral programme is off** (`VITE_ENABLE_REFERRALS` not `true`). With the programme off the route doesn't exist, and the page answered 200 with a "not found" screen. When the programme is switched on, the next build drops the line by itself.

## Not changed (checked, 30 Nov 2026)

The 7 "Excluded by noindex" pages were last crawled 16 Oct to 3 Nov, before the site became indexable; live they now say `index` (except /forgot-password and /referrals, hidden on purpose). "Validate fix" was started in Search Console. `/sessions` is blocked on purpose (a coach's own list); `/en-us` as a duplicate of `/` is expected (hreflang is correct).

## Tests

`tests/unit/seoBuild.test.ts` (2 new): pass. Typecheck and eslint clean. nginx itself isn't available in the sandbox, so the new `location` block was not run through `nginx -t`.

## After deploy

1. On the server: `nginx -t`, then reload.
2. Open https://tacticoach.co.uk/early: it should land on /early-access.
3. Open https://tacticoach.co.uk/robots.txt: it should contain `Disallow: /referrals`.
