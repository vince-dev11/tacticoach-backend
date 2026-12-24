# Deploy: security fixes (24 Dec 2026)

Review: `docs/security/Security_Review_2026-12-24.md`.

**API:** uploads are refused when the file's bytes don't match their type (`bytesMatchType`). No migration, no new env. Restart.

**Web:**
- `react-router-dom` 7.18.5 and `dompurify` 3.5.2: `package.json` and `package-lock.json` are edited, and `deploy-web.sh` runs `npm install`.
- `?next=` on Login and Signup goes through `safeNext()`.
- New file `nginx/security-headers.conf`.

**Server (owner): install the security headers.** The live site has had no CSP. Follow the steps at the top of `nginx/security-headers.conf`:
1. Copy it to `/etc/nginx/snippets/`.
2. `include` it in the server block and in every location with its own `add_header`.
3. Add `server_tokens off;`.
4. Run `nginx -t` and reload.
5. Check with `curl -sI https://tacticoach.co.uk/ | grep -i content-security`.
6. Open the board, a book video, the AI Speak button and a video export once, and look for CSP errors in the console.

**Tests:**
- API full suite: 105 files, 1,654 passed.
- Web: `tsc -b` clean; 621 auth, checkout, guard and sanitising tests plus the new `safeNext` and `cspInSync` tests; `npm audit` 0.

**Packages (same day):** both lock files are updated.
- **API:** run `npm ci` (or `npm install`) on the server, then `npx prisma generate`, then restart. `mariadb` 3.5.6 is the DB driver: check the API starts and `/health` answers.
- **Web:** `deploy-web.sh` installs as usual. `npm audit --omit=dev` is 0 in both repos.
