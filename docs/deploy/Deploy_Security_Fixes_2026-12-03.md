# Deploy note: security fixes (3 Dec 2026)

Review: `docs/security/Security_Review_2026-12-03.md`. **No migration.**

## API

1. `.env` (production): `TRUST_PROXY=loopback`. This is also the default when unset; `false` only if the API faces the internet directly. **Never `true`**: the API refuses to start with it.
2. **Check the host nginx `/api` block** sends the visitor's address:

   ```nginx
   proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
   proxy_set_header X-Real-IP $remote_addr;
   ```

   **If Cloudflare is in front:** add Cloudflare's IP ranges with `set_real_ip_from …;` and `real_ip_header CF-Connecting-IP;`, so `$remote_addr` is the visitor and not Cloudflare.
3. Restart the API. Then load a page and check the API log: `remoteAddress` should be a real visitor IP, not `127.0.0.1`.
4. **AI repair:** the web app now sends `repair.generationId`. Deploy the API and web together; an older web build's repair calls get a 422, and the coach sees "something went wrong" for that one drill.

## Web

1. **`nginx.conf`:** the CSP now allows unpkg only for `/@ffmpeg/core@0.12.10/`. Run `sudo nginx -t && sudo systemctl reload nginx`.
2. **After deploy, check:**
   - export a video in Safari (the ffmpeg fallback path), with no CSP error in the console;
   - Paddle checkout still opens;
   - GA still loads.

## Owner to-dos

- On the Mac: `npm i react-router-dom@^7.18.5` (web), then run the routing tests.
- Check HSTS is sent on tacticoach.co.uk, and port 3001 is closed to the internet.
