// App factory — builds and configures the Fastify instance without starting
// it. Used by src/index.ts (real server) and by the test suite (app.inject).

import Fastify, { type FastifyInstance } from 'fastify'
import fastifyCors from '@fastify/cors'
import fastifyJwt from '@fastify/jwt'
import fastifyMultipart from '@fastify/multipart'
import fastifyRateLimit from '@fastify/rate-limit'
import fastifyHelmet from '@fastify/helmet'
import fastifyCompress from '@fastify/compress'

import { env, corsOrigins } from './config/env.js'
import { registerLocalUploads } from './config/s3.js'
import { errorHandler } from './middleware/error-handler.js'
import { genRequestId } from './lib/observability.js'
import { recordRequest, startEventLoopMonitor } from './lib/request-stats.js'
import { authRoutes } from './modules/auth/auth.routes.js'
import { usersRoutes } from './modules/users/users.routes.js'
import { membershipRoutes } from './modules/membership/membership.routes.js'
import { canvasRoutes } from './modules/canvas/canvas.routes.js'
import { clubsRoutes } from './modules/clubs/clubs.routes.js'
import { drillSheetsRoutes } from './modules/drill-sheets/drill-sheets.routes.js'
import { sessionsRoutes } from './modules/sessions/sessions.routes.js'
import { stripeWebhookRoutes } from './modules/webhooks/stripe.routes.js'
import { paddleWebhookRoutes } from './modules/webhooks/paddle.routes.js'
import { emailWebhookRoutes } from './modules/webhooks/email.routes.js'
import { contactRoutes } from './modules/contact/contact.routes.js'
import { teamUpdatesRoutes } from './modules/account/team-updates.routes.js'
import { blogRoutes } from './modules/blog/blog.routes.js'
import { articlesRoutes } from './modules/articles/articles.routes.js'
import { adminRoutes } from './modules/admin/admin.routes.js'
import { shareRoutes } from './modules/share/share.routes.js'
import { challengesRoutes } from './modules/challenges/challenges.routes.js'
import { clubPageRoutes } from './modules/club-page/club-page.routes.js'
import { coachPageRoutes } from './modules/coach-page/coach-page.routes.js'
import { feedbackRoutes } from './modules/feedback/feedback.routes.js'
import { referralsRoutes } from './modules/referrals/referrals.routes.js'
import { collaborationsRoutes } from './modules/collaborations/collaborations.routes.js'
import { plansRoutes } from './modules/plans/plans.routes.js'
import { ebooksRoutes } from './modules/ebooks/ebooks.routes.js'
import { authoringRoutes } from './modules/ebooks/authoring.routes.js'
import { certificatesRoutes } from './modules/certificates/certificates.routes.js'
import { playerLockdown } from './middleware/player-guard.js'
import { familyRoutes } from './modules/family/family.routes.js'
import { activityRoutes } from './modules/activity/activity.routes.js'
import { assistantRoutes } from './modules/assistant/assistant.routes.js'
import { drillgenRoutes } from './modules/drillgen/drillgen.routes.js'

/** TRUST_PROXY → Fastify's trustProxy: 'false' = nobody; a list of IPs/CIDRs or 'loopback' otherwise. Never `true`. */
export function trustProxySetting(v: string): string | false {
  const t = v.trim()
  if (!t || t === 'false') return false
  if (t === 'true' || t === '*') throw new Error('TRUST_PROXY=true would let anyone fake their IP: name the proxy (loopback or its address)')
  return t
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: env.NODE_ENV !== 'test',
    // Fastify defaults to 100 characters for a single path parameter and
    // answers 414 above it — before any handler, hook or error mapper runs.
    //
    // GET /feedback/guardian/:token carries a signed JWT, which is ~200-400
    // characters, so EVERY guardian link a parent has ever been emailed was
    // rejected by the router. It looked like a broken link rather than a bug:
    // nothing reached the route, so nothing was logged.
    //
    // Bounded rather than disabled. A path parameter is still an unauthenticated
    // input, and the point of the limit is to stop someone stuffing megabytes
    // into a URL; 1024 clears our longest token with room to spare.
    //
    // Under `routerOptions` because the top-level spelling is deprecated in
    // Fastify 5 and goes away in 6 — it still works today, but silently, which
    // is the worst way for a security-adjacent limit to change.
    routerOptions: { maxParamLength: 1024 },
    // SEC-2026-12-03 (S3): the API sits behind nginx, so without this every
    // request came from 127.0.0.1 — every per-IP limit (global 100/min, login,
    // register 20/h, contact 5/h) was shared by ALL visitors, and the IP in the
    // logs and the signed agreements was nginx's. Only the local proxy is
    // trusted, so a visitor can't fake an address by sending the header.
    trustProxy: trustProxySetting(env.TRUST_PROXY),
    // One ID per request, reused from the browser's X-Request-Id when it sent
    // a sane one. It is on every log line (`reqId`), in the X-Request-Id
    // response header, in every 5xx body and on the Sentry event — the single
    // key for tracing one failure across browser, logs and Sentry.
    genReqId: genRequestId,
  })

  // Echo the request ID on EVERY response, success or failure, so the browser
  // can attach it to whatever it reports.
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })

  // Timing per route, kept in memory for Admin → Analytics → Health. The
  // route PATTERN (/api/clubs/:id), so one endpoint is one row.
  startEventLoopMonitor()
  app.addHook('onResponse', async (request, reply) => {
    recordRequest({
      at: Date.now(),
      route: request.routeOptions?.url ?? request.url.split('?')[0],
      method: request.method,
      status: reply.statusCode,
      ms: reply.elapsedTime,
    })
  })

  // ---- Error handler ----------------------------------------------------------
  // Must be set BEFORE the route plugins are registered: `await register(...)`
  // boots each plugin immediately, and encapsulated contexts capture the error
  // handler that exists at boot time. Setting it afterwards silently leaves
  // every route on Fastify's default handler (Zod errors would surface as 500s).

  app.setErrorHandler(errorHandler)

  // ---- Plugins --------------------------------------------------------------

  await app.register(fastifyHelmet)

  // Compress JSON responses (5 Oct 2026). A saved board's state is JSON that
  // can run to hundreds of KB; gzip cuts it by ~80–90% on the wire. gzip, not
  // Brotli, to keep CPU low on a small box. Only compressible types above 1 KB
  // (mime-db), so images and videos stream through untouched. If nginx in front
  // also compresses, it leaves an already-encoded response alone.
  await app.register(fastifyCompress, { global: true, encodings: ['gzip', 'deflate'], threshold: 1024 })

  await app.register(fastifyCors, {
    origin: corsOrigins,
    credentials: true,
    // @fastify/cors v11 only allows CORS-safelisted methods by default, which
    // silently blocks PATCH/DELETE preflights (pre-launch QA: every profile
    // save failed with "Method PATCH is not allowed"). List everything we use.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // Cross-origin JavaScript can only read response headers listed here.
    // Without it the frontend never sees X-Request-Id on API responses.
    exposedHeaders: ['x-request-id'],
    // Cache the CORS preflight. The app (tacticoach.co.uk) calls the API
    // (api.tacticoach.co.uk) with an Authorization header, so every request
    // needs an OPTIONS preflight first — and without max-age Chrome only
    // remembers the answer for 5 seconds. Measured on the live site: every
    // signed-in call cost two round trips (~450 ms from India instead of
    // ~225). Two hours is the most Chrome will honour.
    maxAge: 7200,
  })

  await app.register(fastifyJwt, {
    secret: env.JWT_ACCESS_SECRET,
  })

  // Refresh tokens are signed with their OWN secret (app.jwt.refresh.*). With a
  // single shared secret, anything able to mint or forge one token type could
  // mint them all — a leaked access secret would also hand over 30-day refresh
  // tokens. Separate keys mean the short-lived and long-lived credentials fail
  // independently, and JWT_REFRESH_SECRET (long defined in env, never used) now
  // does the job its name promises.
  await app.register(fastifyJwt, {
    secret: env.JWT_REFRESH_SECRET,
    namespace: 'refresh',
  })

  await app.register(fastifyMultipart, {
    // Transport-level hard cap sized for the largest upload (the 720p preview
    // video, ≤60 MB). Each route enforces its own tighter per-type limit via
    // readUpload (thumbnails 500 KB, sheet images 2 MB, logos 5 MB).
    limits: { fileSize: 60 * 1024 * 1024 },
  })

  await app.register(fastifyRateLimit, {
    // 100/min per IP in production. Looser everywhere else: a local
    // end-to-end run makes several hundred requests a minute from one
    // address and was being shown "We've lost contact with the dugout".
    max: env.NODE_ENV === 'test' ? 10_000 : env.NODE_ENV === 'production' ? 100 : 5_000,
    timeWindow: '1 minute',
  })

  // ---- Player lockdown ------------------------------------------------------
  //
  // MUST be added before the route plugins. A root hook reaches every child
  // scope, but only children registered after it — which is precisely the trap
  // the feedback module's guardian route fell into, one level up. Adding it
  // here means a module added at the bottom of the list below is still covered.

  app.addHook('onRequest', playerLockdown(app))

  // ---- Routes ---------------------------------------------------------------

  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(usersRoutes, { prefix: '/api/users' })
  await app.register(membershipRoutes, { prefix: '/api/membership' })
  await app.register(canvasRoutes, { prefix: '/api/canvas' })
  await app.register(clubsRoutes, { prefix: '/api/clubs' })
  await app.register(drillSheetsRoutes, { prefix: '/api/drill-sheets' })
  await app.register(sessionsRoutes, { prefix: '/api/sessions' })
  await app.register(stripeWebhookRoutes, { prefix: '/api/webhooks' })
  await app.register(paddleWebhookRoutes, { prefix: '/api/webhooks' })
  // ONBOARDING-EMAIL: bounces from the email provider (own plugin: JSON parsed normally).
  await app.register(emailWebhookRoutes, { prefix: '/api/webhooks' })
  await app.register(contactRoutes, { prefix: '/api/contact' })
  // BULK-MAIL: the public one-click opt-out from team updates.
  await app.register(teamUpdatesRoutes, { prefix: '/api/account' })
  await app.register(collaborationsRoutes, { prefix: '/api/collaborations' })
  await app.register(blogRoutes, { prefix: '/api/blog' })
  // COACH-ARTICLES: a coach's own articles (auth; players denied by the lockdown).
  await app.register(articlesRoutes, { prefix: '/api/articles' })
  await app.register(adminRoutes, { prefix: '/api/admin' })
  await app.register(shareRoutes, { prefix: '/api/share' })
  await app.register(challengesRoutes, { prefix: '/api/challenges' })
  await app.register(clubPageRoutes, { prefix: '/api/club' })
  await app.register(referralsRoutes, { prefix: '/api/referrals' })
  await app.register(plansRoutes, { prefix: '/api/plans' })
  await app.register(coachPageRoutes, { prefix: '/api/coach' })
  await app.register(feedbackRoutes, { prefix: '/api/feedback' })
  await app.register(familyRoutes, { prefix: '/api/family' })
  // ACTIVITY-LOG (23 Nov 2026): what coach accounts do, for Admin → Analytics.
  await app.register(activityRoutes, { prefix: '/api/activity' })
  // ASK (21 Oct 2026): coaches only — not on the player allow-list, on purpose.
  await app.register(assistantRoutes, { prefix: '/api/assistant' })
  await app.register(drillgenRoutes, { prefix: '/api/drillgen' })
  await app.register(ebooksRoutes, { prefix: '/api/ebooks' })
  // Writing books. Separate from /api/ebooks (which is the shop and the
  // reader) because every route here is scoped to the signed-in author and
  // gated on the plan — see authoring.routes.
  await app.register(authoringRoutes, { prefix: '/api/my-books' })
  await app.register(certificatesRoutes, { prefix: '/api/certificates' })

  // ---- Local uploads (dev fallback when S3 is unconfigured) -----------------

  registerLocalUploads(app)

  // ---- Health ---------------------------------------------------------------

  app.get('/health', async () => ({ status: 'ok', ts: new Date().toISOString() }))

  return app
}
