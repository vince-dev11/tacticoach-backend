import { z } from 'zod'
import 'dotenv/config'

/**
 * A boolean from an environment variable.
 *
 * NOT `z.coerce.boolean()`, which is `Boolean(value)` — and every non-empty
 * string is truthy, so `SMTP_SECURE=false` parsed as TRUE. nodemailer would
 * then open a TLS socket to port 587, which expects plaintext then STARTTLS,
 * and the first password-reset email of the day would hang until it timed out.
 *
 * Only the words below are true. Anything else — including a typo — is false,
 * because the failure modes are not symmetric: `secure: false` on a 465 port
 * fails loudly at connect time, while `secure: true` on 587 hangs.
 */
export const envBool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())))

/** An optional string where a blank line in .env (`NAME=`) means "not set". */
export const blankAsUnset = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()))

const schema = z.object({
  PORT: z.coerce.number().default(3001),
  // SEC-2026-12-03 (S3): which proxy may tell us the visitor's address
  // (X-Forwarded-For). nginx on the same box = 'loopback' (the default).
  // 'false' = trust nobody (the API faces the internet directly). Never 'true'.
  TRUST_PROXY: z.string().default('loopback'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  DATABASE_URL: z.string().min(1),

  // 32 chars minimum: a signing key short enough to brute-force offline makes
  // every other auth control decorative. The two must also differ — sharing
  // one key between short-lived access tokens and 30-day refresh tokens means
  // a single leak compromises both.
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('30d'),

  // S3 is optional for local development. Upload routes return 503 until it
  // is configured, but the server itself can boot without these values.
  AWS_REGION: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET: z.string().optional(),

  CORS_ORIGINS: z.string().default('http://localhost:5280'),

  // Local-disk upload fallback (used automatically when S3 is unconfigured).
  UPLOADS_DIR: z.string().optional(),
  // Absolute base URL the API is reachable at (for local /uploads links).
  PUBLIC_API_URL: z.string().optional(),

  // Stripe — optional so the API still boots without billing configured;
  // billing routes return 503 until both are set.
  STRIPE_SECRET_KEY: blankAsUnset,
  STRIPE_WEBHOOK_SECRET: blankAsUnset,
  // BILLING (20 Oct 2026): book sales go live with Stripe. A kill switch, in
  // case the shop must close while subscriptions keep running.
  BOOK_SALES: envBool(true),
  // DISPOSABLE-EMAIL (25 Nov 2026): refuse throwaway inboxes (yopmail …) at
  // sign-up and early access. On by default; false only in an emergency.
  BLOCK_DISPOSABLE_EMAILS: envBool(true),
  // PADDLE (25 Nov 2026): Paddle Billing as merchant of record. When
  // PADDLE_API_KEY is set, new plan and book checkouts go to Paddle instead of
  // Stripe (config/paddle.ts billingProvider). PADDLE_ENV must say which
  // account the key belongs to — a sandbox key against the live API fails.
  PADDLE_API_KEY: blankAsUnset,
  PADDLE_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  PADDLE_WEBHOOK_SECRET: blankAsUnset,
  // REFERRALS-HIDDEN (owner, 3 Nov 2026): the referral programme is put away
  // for now. Off: /api/referrals/lookup, /me, /agreement and /accept answer
  // 404 `referrals_off`, and a referralCode on register is dropped (no new
  // referral is recorded). Referrals already recorded keep their credit — that
  // was promised under the Terms. Collaborations are unaffected. The web app
  // has its own switch (VITE_ENABLE_REFERRALS); both must be true.
  REFERRALS_ENABLED: envBool(false),
  // ONBOARDING-EMAIL (20 Oct 2026): the bounce webhook's shared secret
  // (?token=… on the URL given to the email provider). Unset = webhook off.
  EMAIL_WEBHOOK_TOKEN: blankAsUnset,
  // The 60-second "we'll show you round" video linked from the personal
  // welcome. Unset = the message goes without the video line.
  WELCOME_VIDEO_URL: blankAsUnset,
  // Frontend base URL for checkout redirects, club invites and reset links —
  // and every absolute URL inside an EMAIL, including the logo. The localhost
  // default is a development convenience that must never survive into
  // production; see the boot check below.
  FRONTEND_URL: z.string().default('http://localhost:5280'),

  // SMTP — optional so the API still boots without email configured. Password
  // reset emails are only sent when SMTP_HOST + SMTP_USER + SMTP_PASS are set
  // (works with Gmail, Resend, SendGrid, SES, Postmark — anything SMTP).
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  // true for port 465 (TLS from the first byte), false for 587 (STARTTLS).
  SMTP_SECURE: envBool(false),
  // Three addresses, all set on the server. Today all three are the Gmail
  // account (tacticoach.co.uk@gmail.com), because Gmail SMTP only sends as
  // itself. Later: MAIL_FROM = no-reply@, SUPPORT_EMAIL and TEAM_MAIL_FROM =
  // info@ — a change to .env, not to code.
  //
  // MAIL_FROM — the sender of every automatic email (welcome, reset,
  //   verification, trial reminder, receipts…).
  MAIL_FROM: z.string().default('TactiCoach <no-reply@tacticoach.co.uk>'),
  // SUPPORT_EMAIL — the team inbox. Contact-form messages are delivered here,
  //   and it is the Reply-To on everything we send, so answering even a
  //   no-reply email reaches a person. Defaults to MAIL_FROM.
  //   EMAIL-FAIL: a line left blank (`SUPPORT_EMAIL=`) counts as unset. As an
  //   empty string it beat the `?? MAIL_FROM` fallback and contact-form mail
  //   went to nobody ("No recipients defined").
  SUPPORT_EMAIL: blankAsUnset,
  // TEAM_MAIL_FROM — the sender of emails a person writes in Admin (messages
  //   to users, replies to leads and support). Defaults to MAIL_FROM.
  TEAM_MAIL_FROM: blankAsUnset,

  // The account with this email is promoted to the 'owner' role at boot and
  // on registration — it unlocks the /admin area (blog CMS + CRM).
  OWNER_EMAIL: z.string().optional(),
  // VERIFY-GATE (16 Oct 2026): the day "verify your email first" began
  // (YYYY-MM-DD). Accounts older than it get 7 days' grace from it.
  EMAIL_VERIFY_GATE_FROM: z.string().optional(),
  // EMAIL_VERIFY_GATE=off turns the gate off on a developer's machine, so the
  // live Playwright suite's fresh (unverified) accounts can work. Ignored in
  // production, where the gate is always on.
  EMAIL_VERIFY_GATE: envBool(true),

  // Gemini — optional so the API still boots without AI configured; the Ask
  // help assistant answers 503 until a key is set.
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),

  // Alternative AI provider: any OpenAI-compatible endpoint (NVIDIA NIM,
  // OpenAI, Groq, …). When AI_PROVIDER=openai-compat these three are used
  // instead of Gemini.
  AI_PROVIDER: z.enum(['gemini', 'openai-compat']).default('gemini'),
  AI_BASE_URL: z.string().optional(),
  AI_API_KEY: z.string().optional(),
  AI_MODEL: z.string().optional(),

  // DRILLGEN-2 (1 Dec 2026): the AI drill generator. Off unless
  // DRILLGEN_ENABLED='true'; then the owner can use it, and coaches only when
  // DRILLGEN_OPEN='true' as well. Provider and model are settings (bake-off:
  // anthropic/claude-haiku-5-5, openai/gpt-6-luna, gemini/gemini-3.8-flash).
  DRILLGEN_ENABLED: blankAsUnset,
  DRILLGEN_OPEN: blankAsUnset,
  /** Testing (owner, 1 Dec 2026): coach emails that may use it before it opens, comma-separated. */
  DRILLGEN_TESTERS: blankAsUnset,
  DRILLGEN_PROVIDER: z.enum(['anthropic', 'openai', 'gemini']).default('anthropic'),
  DRILLGEN_MODEL: z.string().default('claude-haiku-5-5'),
  /** Stop generating for the day after this much AI spend (USD), then "busy". */
  DRILLGEN_DAILY_USD: z.coerce.number().positive().default(5),
  /** OpenAI reasoning models only: 'minimal' / 'low'. Unset = not sent. */
  DRILLGEN_OPENAI_REASONING: blankAsUnset,
  ANTHROPIC_API_KEY: blankAsUnset,
  OPENAI_API_KEY: blankAsUnset,

  // ASK (21 Oct 2026): the coach help assistant. Off unless 'true'. Answers
  // with AI when the provider above is configured, as a help search when not.
  ASSISTANT_ENABLED: blankAsUnset,
  // Where the frontend's help-knowledge/<lang>.json lives. Defaults to FRONTEND_URL.
  HELP_KNOWLEDGE_URL: blankAsUnset,

  // Error tracking (Sentry) — optional; read directly by src/instrument.ts,
  // declared here so they are documented and type-checked in one place.
  // Nothing is reported unless SENTRY_DSN is set.
  SENTRY_DSN: z.string().optional(),
  SENTRY_ENVIRONMENT: z.string().optional(),
  SENTRY_RELEASE: z.string().optional(),
  SENTRY_TRACES_SAMPLE_RATE: z.string().optional(),
  SENTRY_SERVER_NAME: z.string().optional(),
  /** SENTRY-PROD: report from a non-production process on purpose (testing the wiring). */
  SENTRY_FORCE: z.string().optional(),

  // Admin → Analytics: read-only access to the analytics tools, so the owner
  // sees countries, feature usage, funnels and health inside the admin panel.
  // Each source is optional; the page says "not connected" for any that is
  // missing. See docs/setup/Admin_Analytics_Setup.md.
  GA4_PROPERTY_ID: z.string().optional(),
  // The service-account key: the JSON itself, or a path to the .json file.
  GA4_SERVICE_ACCOUNT_JSON: z.string().optional(),
  POSTHOG_HOST: z.string().optional(),
  POSTHOG_PROJECT_ID: z.string().optional(),
  POSTHOG_PERSONAL_API_KEY: z.string().optional(),
  SENTRY_API_URL: z.string().optional(),
  SENTRY_API_TOKEN: z.string().optional(),
  SENTRY_ORG: z.string().optional(),
  SENTRY_PROJECT_API: z.string().optional(),
  SENTRY_PROJECT_WEB: z.string().optional(),
  // PageSpeed Insights (Admin → Analytics → Health). Works without a key at
  // low volume; a key raises the quota. URL defaults to FRONTEND_URL.
  PAGESPEED_API_KEY: z.string().optional(),
  PAGESPEED_URL: z.string().optional(),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  console.error('❌  Invalid environment variables:')
  for (const [key, issues] of Object.entries(parsed.error.flatten().fieldErrors)) {
    console.error(`   ${key}: ${issues?.join(', ')}`)
  }
  process.exit(1)
}

// Refuse to boot with the two JWT keys set to the same value — the whole point
// of separate access/refresh secrets is that they fail independently.
if (parsed.data.JWT_ACCESS_SECRET === parsed.data.JWT_REFRESH_SECRET) {
  console.error('❌  JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values.')
  console.error('   Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"')
  process.exit(1)
}

/** Hostnames that mean "this is a developer's machine, not a real site". */
const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * A production server must never mail localhost links.
 *
 * FRONTEND_URL is the base for every absolute URL in an email: the
 * set-password button, the reset link, the club invite, the guardian view and
 * the logo in the header. Left unset, the default quietly sent real coaches a
 * `http://localhost:5280/reset-password?token=…` they could not use and a logo
 * that rendered as a broken image — nothing failed, nothing logged, and the
 * only way to find out was for someone to open the mail.
 *
 * So it is checked at boot, where it is loud and cheap, instead of at send
 * time, where it is invisible.
 */
if (parsed.data.NODE_ENV === 'production') {
  let host = ''
  try {
    host = new URL(parsed.data.FRONTEND_URL).hostname
  } catch {
    console.error(`❌  FRONTEND_URL is not a valid URL: ${parsed.data.FRONTEND_URL}`)
    process.exit(1)
  }
  if (LOCALHOST_HOSTNAMES.has(host)) {
    console.error(`❌  FRONTEND_URL is ${parsed.data.FRONTEND_URL} in production.`)
    console.error('   Every link and image in every email would point at localhost.')
    console.error('   Set it in .env, e.g. FRONTEND_URL=https://tacticoach.co.uk')
    process.exit(1)
  }
}

export const env = parsed.data

export const corsOrigins = env.CORS_ORIGINS.split(',')
  .map((o) => o.trim())
  .filter(Boolean)


export function isAllowedCorsOrigin(origin: string | undefined) {
  if (!origin) {
    return true
  }

  if (corsOrigins.includes(origin)) {
    return true
  }

  if (env.NODE_ENV !== 'production') {
    try {
      const parsedOrigin = new URL(origin)
      return LOCALHOST_HOSTNAMES.has(parsedOrigin.hostname)
    } catch {
      return false
    }
  }

  return false
}
