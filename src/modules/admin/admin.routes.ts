// Owner-only admin API — blog CMS + CRM. Everything here sits behind
// authGuard + requireOwner (role checked against the DB per request).

import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { subIsActive } from '../../lib/entitlements.js'
import { Prisma } from '@prisma/client'
import { authGuard } from '../../middleware/auth-guard.js'
import { requireOwner } from '../../middleware/owner-guard.js'
import { db } from '../../config/database.js'
import { refineVideoBlock } from '../../lib/video-link.js'
import { uploadToS3, deleteFromS3, presignUrl } from '../../config/s3.js'
import { readUpload } from '../../lib/multipart.js'
import { presignUrl as presign } from '../../config/s3.js'
import { env } from '../../config/env.js'
import crypto from 'node:crypto'
import bcrypt from 'bcryptjs'
import {
  sendClubPageApprovedEmail, sendClubPageRejectedEmail, sendAccountSetupEmail,
  sendPasswordResetEmail, sendArticleApprovedEmail, sendArticleReturnedEmail,
} from '../../lib/emails.js'
import { isMailConfigured } from '../../config/mailer.js'
import { AUDIENCES, BULK_MAX, audienceCount, sendTeamUpdate } from '../../lib/team-updates.js'
import { storedLocale } from '../../lib/email-i18n.js'
import { onboardingRoutes } from './onboarding.routes.js'
import { stripe, stripeConfigured } from '../../config/stripe.js'
import { stripeMode } from '../membership/stripe-catalog.js'
import { bookCheckoutProvider } from '../ebooks/payment-provider.js'
import { billingProvider, paddleConfigured } from '../../config/paddle.js'
import { cancelSubscription as paddleCancelSubscription, completedTransactions, refundTransaction } from '../membership/paddle-billing.js'
import { inboxOf } from '../../lib/email-checks.js'
import { SHOWCASE_MAX } from '../share/share.routes.js'
import { PAYEE_METHODS, RoyaltyError, monthCsv, payoutRoster, payoutsFor, recordPayout, savePayee, voidPayout } from '../ebooks/royalties.service.js'
import { grantBook, refundPurchase, listOrders, PurchaseError } from '../ebooks/purchases.service.js'
import { boxWhere, CONTACT_TOPICS, SUPPORT_TOPICS, type ContactBox } from '../contact/topics.js'
import { createAccountSetupToken, createPasswordResetTokenFor } from '../auth/auth.service.js'
import { latinOnly } from '../../lib/latin-only.js'
import { parseDob } from '../../lib/age.js'
import { isClubPlan } from '../../lib/capabilities.js'
import { getAcceptance, latestAcceptances } from '../../lib/agreements.js'
import { renderSignedAgreement } from '../../lib/agreement-pdf.js'
import { COLLABORATION_AGREEMENT } from '../collaborations/collaboration-agreement.js'
import { REFERRAL_AGREEMENT, REFERRAL_AGREEMENT_VERSION } from '../referrals/referral-agreement.js'
import {
  adminList as adminListEbooks, adminGet as adminGetEbook, uniqueSlug as uniqueEbookSlug,
  ebookDelegate, replaceChapters, type ChapterInput,
  ebookDb,
  CATEGORIES as EBOOK_CATEGORIES, AGE_BANDS as EBOOK_AGE_BANDS, BLOCK_KINDS as EBOOK_BLOCK_KINDS,
  FORMATS as EBOOK_FORMATS, COUNTRIES as EBOOK_COUNTRIES, TOPICS as EBOOK_TOPICS, encodeTopics,
} from '../ebooks/ebooks.service.js'
// One state machine for both callers — the author's PATCH and this review
// action. See ebook-review.ts for why they must not each have their own.
import { sentOnly } from '../../lib/sent-only.js'
import { analyticsRoutes } from './analytics/analytics.routes.js'
import { financeRoutes } from './finance/finance.routes.js'
import { crmRoutes, accountsFor, logActivity, endOfToday, LEAD_STAGES, STAGE_LABEL, type LeadStage } from './crm.js'
import { emailIssuesFor, usersWhoseLastEmailFailed } from './email-issues.js'
import { forgetGate } from '../../lib/email-verify-gate.js'
import { transition as transitionEbook, type EbookStatus as EbookStatusValue } from '../ebooks/ebook-review.js'
import { inviteCollaborator, endCollaborator } from '../collaborations/collaborations.service.js'
import {
  listApplications,
  approveApplication,
  rejectApplication,
  type ApplicationStatus,
} from '../collaborations/applications.service.js'
import { LEAD_CHANNELS, normaliseChannel } from './lead-channels.js'
import { UserFilters, userWhere, trialEndingSoon, trialEndsAt, trialEndsWithin } from './user-filters.js'
import { sendCollaborationInviteEmail, sendAdminMessage, sendVerificationEmail, sendTrialReminderEmail } from '../../lib/emails.js'

// ---- TEMPORARY: remove once `prisma generate` has run against migration 23 --
// The generated client has no `emailLog` delegate until then. Narrow on
// purpose so it cannot mask a mistake elsewhere in this file.
interface EmailLogRow {
  id: number
  to: string
  kind: string
  subject: string
  status: string
  error: string | null
  createdAt: Date
}
const emailLogDb = () =>
  (db as unknown as {
    emailLog: { findMany(args: unknown): Promise<EmailLogRow[]> }
  }).emailLog

// ---- TEMPORARY: remove once `prisma generate` has run against migration 24 --
// Same situation one migration later: the generated ContactMessage type has no
// `source`, `kind` or `note` yet, and `message` is still non-nullable there.
//
// Narrow on purpose: only the calls that touch the new columns go through it.
// `db.contactMessage.count()` and the delete still use the real client, so a
// genuine mistake in those still fails the build.
interface LeadRow {
  id: number
  firstName: string
  lastName: string
  email: string
  source: 'web' | 'direct' | 'import'
  kind: 'unknown' | 'coach' | 'club'
  /** Where they heard about us — lead-channels.ts. Null = not known. */
  channel: string | null
  topic: string | null
  message: string | null
  note: string | null
  status: 'new' | 'replied' | 'closed'
  /** How many times this person has written (LEAD-ONCE). */
  times: number
  createdAt: Date
  updatedAt: Date
}
const leadDb = () =>
  (db as unknown as {
    contactMessage: {
      findMany(args?: unknown): Promise<LeadRow[]>
      findFirst(args?: unknown): Promise<LeadRow | null>
      create(args: unknown): Promise<LeadRow>
      createMany(args: unknown): Promise<{ count: number }>
      update(args: unknown): Promise<LeadRow>
      groupBy(args: unknown): Promise<{ _count: { _all: number } }[]>
    }
  }).contactMessage

// ---- Schemas -----------------------------------------------------------------

const PostSchema = z.object({
  title: z.string().min(1).max(255),
  slug: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase letters, numbers and hyphens only')
    .optional(),
  excerpt: z.string().max(500).optional().nullable(),
  content: z.string().max(200_000).default(''),
  tags: z.array(z.string().max(40)).max(10).default([]),
  status: z.enum(['draft', 'published']).default('draft'),
  // BLOG-SCHEDULE (27 Nov 2026): when a published post goes live. A future
  // time schedules it; null or a past time means now.
  publishAt: z.string().datetime({ offset: true, message: 'Choose a date and time' }).optional().nullable(),
  seoTitle: z.string().max(255).optional().nullable(),
  seoDescription: z.string().max(320).optional().nullable(),
  // COACH-ARTICLES: the admin's search keywords (meta keywords + related posts).
  seoKeywords: KeywordsSchema.optional().nullable(),
  // BLOG-V4: age label, formats and the practice box (all optional).
  ...BlogDetailsSchema,
})

/**
 * BLOG-SCHEDULE: when a published post goes live.
 *   a future `publishAt`           → then (scheduled)
 *   `publishAt` null / in the past → now if it was only scheduled or never
 *                                    published; otherwise its first publish date stays
 *   `publishAt` not sent           → what it had, or now
 */
export function goesLiveAt(publishAt: string | null | undefined, existing: Date | null, now: Date = new Date()): Date {
  if (publishAt) {
    const at = new Date(publishAt)
    if (at.getTime() > now.getTime()) return at
  }
  if (publishAt === undefined) return existing ?? now
  return existing && existing.getTime() <= now.getTime() ? existing : now
}

// Slugs, reading time, covers: shared with the coach articles module.
import { BlogDetailsSchema, COVER_MAX, COVER_TYPES, KeywordsSchema, authorsFor, cleanPractice, bylineOf, readMinutes, slugify, uniqueSlug, withCover } from '../blog/blog.shared.js'

// ---- Routes ------------------------------------------------------------------

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authGuard)
  app.addHook('preHandler', requireOwner)

  // ===== Analytics (countries, features, funnels, health) ======================
  await app.register(analyticsRoutes)

  // ===== Finance: Stripe ledger, expenses, profit & loss (FINANCE, 28 Oct 2026) =====
  await app.register(financeRoutes)

  // ===== CRM pipeline: stages, follow-ups, timeline (CRM-PIPELINE, 28 Oct 2026) =====
  await app.register(crmRoutes)

  // ===== Onboarding: bulk resend, personal welcome (ONBOARDING-EMAIL) ===========
  await app.register(onboardingRoutes)

  // ===== Error tracking check ===================================================
  //
  // POST /admin/monitoring/test — throws on purpose, so the owner can prove the
  // whole chain works after a deploy: the 500 should appear in Sentry within a
  // minute, tagged with this request's ID, route and the owner's account ID.
  // Owner-only (hooks above), and a POST so no crawler or prefetch can fire it.
  app.post('/monitoring/test', async () => {
    throw new Error('Sentry test error — thrown on purpose from /api/admin/monitoring/test')
  })

  // ===== Blog CMS ===============================================================

  // GET /admin/blog — every post, drafts included; coach articles carry their
  // author and the review trail (COACH-ARTICLES). Pending first, then by update.
  app.get('/blog', async (_request, reply) => {
    const posts = await db.blogPost.findMany({
      orderBy: [{ updatedAt: 'desc' }],
      select: {
        id: true, slug: true, title: true, excerpt: true, status: true, authorKind: true, authorId: true,
        publishedAt: true, updatedAt: true, submittedAt: true, tags: true, coverImageKey: true,
      },
    })
    const authors = await authorsFor(posts)
    const rows = await Promise.all(posts.map(async (p) => ({ ...(await withCover(p)), author: bylineOf(p, authors) })))
    rows.sort((a, b) => (a.status === 'pending' ? -1 : 0) - (b.status === 'pending' ? -1 : 0))
    return reply.send(rows)
  })

  // GET /admin/blog/:id — full post for editing
  app.get('/blog/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const post = await db.blogPost.findUnique({ where: { id } })
    if (!post) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Post not found' })
    const authors = await authorsFor([post])
    return reply.send({ ...(await withCover(post)), author: bylineOf(post, authors) })
  })

  // PATCH /admin/blog/:id/review { action, note?, seoKeywords? } — the review
  // step for a coach's article (COACH-ARTICLES). Approve publishes it and keeps
  // its first publish date; "changes" and "reject" need a note, because the
  // coach has to know why. Works on a team post too (approve = publish).
  app.patch('/blog/:id/review', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { action, note, seoKeywords } = z
      .object({
        action: z.enum(['approve', 'changes', 'reject']),
        note: z.string().trim().max(500).optional(),
        seoKeywords: KeywordsSchema.optional(),
      })
      .parse(request.body)
    const existing = await db.blogPost.findUnique({ where: { id } })
    if (!existing) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Post not found' })
    if (action !== 'approve' && !note) {
      return reply.status(422).send({ statusCode: 422, error: 'Unprocessable Entity', message: 'A note is required — the coach needs to know what to change' })
    }
    const status = action === 'approve' ? 'published' : action === 'changes' ? 'changes_requested' : 'rejected'
    const post = await db.blogPost.update({
      where: { id },
      data: {
        status,
        reviewedAt: new Date(),
        reviewNote: action === 'approve' ? null : note!,
        ...(seoKeywords !== undefined && { seoKeywords: seoKeywords as Prisma.InputJsonValue }),
        ...(action === 'approve' && { publishedAt: existing.publishedAt ?? new Date() }),
      },
    })
    if (existing.authorKind === 'coach') {
      const author = await db.user.findUnique({ where: { id: existing.authorId }, select: { name: true, email: true } })
      if (author) {
        const url = `${env.FRONTEND_URL}/blog/${post.slug}`
        if (action === 'approve') void sendArticleApprovedEmail(author, post.title, url)
        else void sendArticleReturnedEmail(author, post.title, note!, action === 'reject', `${env.FRONTEND_URL}/articles/mine`)
      }
    }
    return reply.send({ id: post.id, status: post.status })
  })

  // POST /admin/blog — create (draft by default)
  app.post('/blog', async (request, reply) => {
    const userId = (request.user as { sub: number }).sub
    const input = PostSchema.parse(request.body)
    const slug = await uniqueSlug(input.slug ?? slugify(input.title))
    const post = await db.blogPost.create({
      data: {
        title: input.title,
        slug,
        excerpt: input.excerpt ?? null,
        content: input.content,
        tags: input.tags as Prisma.InputJsonValue,
        status: input.status,
        publishedAt: input.status === 'published' ? goesLiveAt(input.publishAt, null) : null,
        seoTitle: input.seoTitle ?? null,
        seoDescription: input.seoDescription ?? null,
        seoKeywords: (input.seoKeywords ?? []) as Prisma.InputJsonValue,
        readMinutes: readMinutes(input.content),
        ageGroup: input.ageGroup || null,
        formats: input.formats?.length ? (input.formats as Prisma.InputJsonValue) : Prisma.DbNull,
        practice: (cleanPractice(input.practice) ?? Prisma.DbNull) as Prisma.InputJsonValue,
        authorId: userId,
        authorKind: 'team',
      },
    })
    return reply.status(201).send(await withCover(post))
  })

  // PATCH /admin/blog/:id — update; stamps publishedAt on first publish
  app.patch('/blog/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const existing = await db.blogPost.findUnique({ where: { id } })
    if (!existing) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Post not found' })

    // BLOG-PATCH-DEFAULTS (27 Nov 2026): only what was sent. `.partial()` keeps
    // the create defaults, so saving just the SEO fields (the Approve flow does)
    // emptied the content and tags and pulled the post back to draft.
    const input = sentOnly(PostSchema.partial().parse(request.body), request.body)
    const post = await db.blogPost.update({
      where: { id },
      data: {
        ...(input.title !== undefined && { title: input.title }),
        ...(input.slug !== undefined && { slug: await uniqueSlug(input.slug, id) }),
        ...(input.excerpt !== undefined && { excerpt: input.excerpt }),
        ...(input.content !== undefined && {
          content: input.content,
          readMinutes: readMinutes(input.content),
        }),
        ...(input.tags !== undefined && { tags: input.tags as Prisma.InputJsonValue }),
        ...(input.seoTitle !== undefined && { seoTitle: input.seoTitle }),
        ...(input.seoDescription !== undefined && { seoDescription: input.seoDescription }),
        ...(input.seoKeywords !== undefined && { seoKeywords: (input.seoKeywords ?? []) as Prisma.InputJsonValue }),
        ...(input.ageGroup !== undefined && { ageGroup: input.ageGroup || null }),
        ...(input.formats !== undefined && { formats: input.formats?.length ? (input.formats as Prisma.InputJsonValue) : Prisma.DbNull }),
        ...(input.practice !== undefined && { practice: (cleanPractice(input.practice) ?? Prisma.DbNull) as Prisma.InputJsonValue }),
        ...(input.status !== undefined && {
          status: input.status,
          publishedAt:
            input.status === 'published' ? goesLiveAt(input.publishAt, existing.publishedAt) : existing.publishedAt,
        }),
        // Rescheduling (or publishing now) a post that is already "published".
        ...(input.status === undefined && input.publishAt !== undefined && existing.status === 'published' && {
          publishedAt: goesLiveAt(input.publishAt, existing.publishedAt),
        }),
      },
    })
    return reply.send(await withCover(post))
  })

  // POST /admin/blog/:id/cover — cover image upload
  app.post('/blog/:id/cover', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const post = await db.blogPost.findUnique({ where: { id }, select: { id: true, coverImageKey: true } })
    if (!post) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Post not found' })

    const file = await readUpload(request, { maxBytes: COVER_MAX, allowedTypes: COVER_TYPES })
    if (post.coverImageKey) await deleteFromS3(post.coverImageKey).catch(() => {})
    const ext = file.mimetype === 'image/webp' ? 'webp' : file.mimetype === 'image/png' ? 'png' : 'jpg'
    const key = `blog/${id}/cover-${Date.now()}.${ext}`
    await uploadToS3(key, file.buffer, file.mimetype)
    await db.blogPost.update({ where: { id }, data: { coverImageKey: key } })
    return reply.send({ coverUrl: await presignUrl(key) })
  })

  // DELETE /admin/blog/:id
  app.delete('/blog/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const post = await db.blogPost.findUnique({ where: { id }, select: { coverImageKey: true } })
    if (!post) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Post not found' })
    if (post.coverImageKey) await deleteFromS3(post.coverImageKey).catch(() => {})
    await db.blogPost.delete({ where: { id } })
    return reply.status(204).send()
  })

  // ===== CRM ====================================================================

  // GET /admin/stats — overview dashboard numbers
  app.get('/stats', async (_request, reply) => {
    const now = new Date()
    const eightWeeksAgo = new Date(now.getTime() - 8 * 7 * 86400_000)

    const [totalUsers, verifiedUsers, activeTrials, expiringTrials, paidSubs, newLeads, recentUsers] =
      await Promise.all([
        db.user.count(),
        db.user.count({ where: { emailVerifiedAt: { not: null } } }),
        // Both kinds of trial — the free 14-day one on the user as well as a
        // trial subscription row (it used to count only the latter, which
        // missed every coach who joined after 1 Oct 2026). Same definition as
        // the Users filter, so the card and the list agree.
        db.user.count({ where: trialEndsWithin(now) }),
        db.user.count({ where: trialEndingSoon(now) }),
        db.userSubscription.findMany({
          where: { status: 'active', paymentProvider: 'stripe' },
          include: { plan: { select: { monthlyPrice: true, annualPrice: true } } },
        }),
        db.contactMessage.count({ where: { status: 'new', ...boxWhere('leads') } }),
        db.user.findMany({
          where: { createdAt: { gte: eightWeeksAgo } },
          select: { createdAt: true },
        }),
      ])

    // Estimated MRR from active Stripe subscriptions.
    let mrr = 0
    for (const sub of paidSubs) {
      if (sub.billingCycle === 'annual' && sub.plan.annualPrice) mrr += Number(sub.plan.annualPrice) / 12
      else if (sub.plan.monthlyPrice) mrr += Number(sub.plan.monthlyPrice)
    }

    // Signups per ISO week (last 8 weeks), oldest first.
    const weeks: { week: string; count: number }[] = []
    for (let i = 7; i >= 0; i--) {
      const start = new Date(now.getTime() - (i + 1) * 7 * 86400_000)
      const end = new Date(now.getTime() - i * 7 * 86400_000)
      weeks.push({
        week: end.toISOString().slice(0, 10),
        count: recentUsers.filter((u) => u.createdAt >= start && u.createdAt < end).length,
      })
    }

    return reply.send({
      totalUsers,
      verifiedUsers,
      activeTrials,
      expiringTrials,
      payingSubscribers: paidSubs.length,
      mrr: Math.round(mrr * 100) / 100,
      newLeads,
      // Support, apart from sales: the complaints are the ones to answer first.
      newSupport: await db.contactMessage.count({ where: { status: 'new', topic: { in: [...SUPPORT_TOPICS] } } }),
      openComplaints: await db.contactMessage.count({ where: { status: { not: 'closed' }, topic: 'complaint' } }),
      // CRM-PIPELINE: sales follow-ups due today or overdue.
      followUpsDue: await db.contactMessage.count({ where: { AND: [boxWhere('leads'), { followUpAt: { lte: endOfToday(now) }, stage: { notIn: ['won', 'lost'] } }] } }),
      signupsByWeek: weeks,
    })
  })

  // GET /admin/users?search=&type=&plan=&verified=&joined=&content=&sort=&page=
  // The customer list. Filters live in user-filters.ts; every unknown value
  // is ignored rather than refused, so an old bookmark still opens the list.
  app.get('/users', async (request, reply) => {
    const f = UserFilters.parse(request.query ?? {})
    const take = 25
    const now = new Date()
    let where = userWhere(f, now)
    if (f.email === 'problem') {
      // EMAIL-FAIL: the last email failed, or the address has no "@" at all
      // (the deeper format check runs per row below, for the badge).
      const failing = await usersWhoseLastEmailFailed()
      where = { AND: [where, { OR: [{ id: { in: failing } }, { NOT: { email: { contains: '@' } } }] }] }
    }
    const select = {
      id: true, name: true, surname: true, email: true, clubName: true,
      emailVerifiedAt: true, createdAt: true, role: true, accountType: true, aiDrills: true,
      freeTrialEndsAt: true,
      // WHATSAPP (4 Nov 2026): the number a coach gave at sign-up, for the tap-to-chat link.
      phone: true,
      // ONBOARDING-EMAIL: language, invitation and personal-welcome state.
      locale: true, setupInvitedAt: true, setupRemindersSent: true, welcomedAt: true,
      // SIGN-IN: has this person ever signed in, and did they finish their invitation?
      firstLoginAt: true, lastLoginAt: true, setupCompletedAt: true,
      // An under-13 has no login of their own: Admin says so instead of
      // "never signed in · not verified" (E2E 23 Oct 2026).
      canLogin: true,
      // The derived reality next to the declared type: someone who picked
      // "club" at signup and never took the plan has no Club row, which
      // makes them a sales lead rather than a club.
      ownedClub: { select: { id: true } },
      clubMembership: { select: { id: true } },
      subscription: { select: { status: true, expiresAt: true, paymentProvider: true, plan: { select: { name: true, slug: true } } } },
      _count: { select: { boards: true, drillSheets: true } },
    } satisfies Prisma.UserSelect

    // "Soonest trial end first": the date sits in one of two columns, so the
    // database cannot sort it. Only offered on trial filters, which are short.
    const byTrialEnd = f.sort === 'trial_end' && (f.plan === 'trial' || f.plan === 'trial_ending')
    const [rows, total, trialEnding] = await Promise.all([
      byTrialEnd
        ? db.user.findMany({ where, select, take: 2000 })
        : db.user.findMany({
            where,
            select,
            orderBy: { createdAt: f.sort === 'oldest' ? 'asc' : 'desc' },
            skip: (f.page - 1) * take,
            take,
          }),
      db.user.count({ where }),
      // The number on the "Trial ends ≤ 7 days" chip — across everyone, not
      // just this page, so it is the to-do list.
      db.user.count({ where: trialEndingSoon(now) }),
    ])
    let users = rows.map(({ clubMembership, ...u }) => {
      const ends = trialEndsAt({ ...u, clubMembership }, now)
      return { ...u, trialEndsAt: ends ? ends.toISOString() : null }
    })
    if (byTrialEnd) {
      users = users
        .sort((x, y) => (x.trialEndsAt ?? '9').localeCompare(y.trialEndsAt ?? '9'))
        .slice((f.page - 1) * take, f.page * take)
    }
    // EMAIL-FAIL: say next to the person when we cannot reach them by email.
    const issues = await emailIssuesFor(users)
    const withIssues = users.map((u) => ({ ...u, emailIssue: issues.get(u.id) ?? null }))
    return reply.send({ users: withIssues, total, page: f.page, limit: take, counts: { trialEnding } })
  })

  /**
   * Put a complimentary subscription on an account, replacing whatever was
   * there (trial, paid, nothing). No Stripe involved. `months` null = no
   * expiry. Granting the Club plan also creates the Club so seats can be
   * invited straight away, exactly as a paid activation does.
   *
   * Shared by "give plan" on an existing user and by the create-user route, so
   * an account made by an admin lands in precisely the same state as one that
   * was upgraded by hand afterwards.
   */
  async function grantPlan(
    userId: number,
    plan: { id: number; slug: string; name: string },
    months: number | null,
    user: { name: string; clubName: string | null },
  ) {
    const expiresAt = months ? new Date(new Date().setMonth(new Date().getMonth() + months)) : null
    const data = {
      planId: plan.id,
      status: 'active' as const,
      billingCycle: null,
      startedAt: new Date(),
      expiresAt,
      cancelledAt: null,
      trialReminderSentAt: null,
      paymentProvider: 'complimentary',
      providerSubscriptionId: null,
    }
    const sub = await db.userSubscription.upsert({
      where: { userId },
      update: data,
      create: { userId, ...data },
    })
    if (isClubPlan(plan.slug)) {
      await db.club.upsert({
        where: { ownerId: userId },
        update: {},
        create: { ownerId: userId, name: user.clubName || `${user.name}'s Club` },
      })
    }
    return sub
  }

  // POST /admin/users — create an account on someone's behalf.
  //
  // For comping a partner, setting a club up on a call, or migrating a coach
  // across. Deliberately NO password field: the account is created with a
  // random hash nobody has ever seen, and the person chooses their own via a
  // set-password link. An admin who can type a customer's password is an admin
  // who knows it, which is not a thing we want to be true when a club asks.
  app.post('/users', async (request, reply) => {
    const input = z
      .object({
        name: latinOnly(z.string().min(1).max(100)),
        surname: latinOnly(z.string().min(1).max(100)),
        email: z.string().email().max(191),
        accountType: z.enum(['coach', 'club', 'player']).default('coach'),
        clubName: latinOnly(z.string().max(150)).optional().nullable(),
        /// Grant a plan immediately. Omit for an account with no access yet.
        planSlug: z.string().min(1).max(50).optional().nullable(),
        /// null with a planSlug = comped forever.
        months: z.number().int().min(1).max(120).optional().nullable(),
        /// Send the set-password email. False = the admin passes the returned
        /// link on themselves (on a call, in a DM).
        sendEmail: z.boolean().default(true),
        /// FAMILY (12 Oct 2026): a player's date of birth. Without one a player
        /// counts as a child (no prices, no switching to coach) — see lib/age.ts.
        dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
        /// ONBOARDING-EMAIL: the language their emails go out in. Omitted =
        /// the language of their early-access request, if they sent one.
        locale: z.string().trim().max(10).optional().nullable(),
      })
      .parse(request.body)

    const dob = input.accountType === 'player' && input.dateOfBirth ? parseDob(input.dateOfBirth) : null
    if (input.accountType === 'player' && input.dateOfBirth && (!dob || dob > new Date())) {
      return reply.status(422).send({ statusCode: 422, error: 'Unprocessable Entity', message: 'Enter a real date of birth' })
    }

    const email = input.email.trim().toLowerCase()
    if (await db.user.findUnique({ where: { email }, select: { id: true } })) {
      return reply.status(409).send({ statusCode: 409, error: 'Conflict', message: 'That email already has an account' })
    }
    const lead = input.locale ? null : await db.contactMessage.findFirst({ where: { email, locale: { not: null } }, orderBy: { createdAt: 'desc' }, select: { locale: true } })
    const locale = storedLocale(input.locale ?? lead?.locale ?? null)

    const plan = input.planSlug
      ? await db.membershipPlan.findUnique({ where: { slug: input.planSlug }, select: { id: true, slug: true, name: true } })
      : null
    if (input.planSlug && !plan) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Plan not found' })
    }

    const user = await db.user.create({
      data: {
        name: input.name,
        surname: input.surname,
        email,
        // SAME-INBOX: the owner may create any account; this only lets a later self sign-up see it.
        emailInbox: inboxOf(email),
        accountType: input.accountType,
        clubName: input.clubName ?? null,
        ...(dob ? { dateOfBirth: dob } : {}),
        // Unguessable and never transmitted: the only way in is the setup link.
        passwordHash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12),
        // NOT verified yet. The mailbox is proven the moment the setup link is
        // redeemed (resetPasswordWithToken stamps it), not when the admin
        // types the address — until then the ✓ in the admin list would claim
        // something nobody has checked, and the list could not tell an
        // activated account from an invitation still sitting in an inbox.
        emailVerifiedAt: null,
        locale,
        // ONBOARDING-EMAIL: the invitation clock (reminders on day 2 and 6).
        ...(input.sendEmail ? { setupInvitedAt: new Date(), setupRemindersSent: 0 } : {}),
      },
      select: { id: true, name: true, surname: true, email: true, accountType: true, clubName: true, locale: true },
    })

    if (plan) await grantPlan(user.id, plan, input.months ?? null, user)

    const token = await createAccountSetupToken(user.id)
    const setupUrl = `${env.FRONTEND_URL}/reset-password?token=${token}`
    if (input.sendEmail) void sendAccountSetupEmail(user, setupUrl)

    // The link comes back either way: email is slow, lands in spam, or the
    // admin is on a call with the person right now.
    return reply.status(201).send({ user, setupUrl, emailSent: input.sendEmail })
  })

  // PATCH /admin/users/:id/email { email } — correct a typo'd address.
  //
  // Email IS the login identity here, so this is not an ordinary field edit.
  // Two things must happen with it, or the account is left in a state nobody
  // would predict:
  //
  //   - outstanding password-reset / set-password tokens are voided. They were
  //     issued to reach the OLD address; whoever holds that inbox must not be
  //     able to finish setting a password on this account.
  //   - the address is unverified again. It has never been proven.
  //
  // Live sessions are deliberately NOT killed: the person may be mid-task and
  // the change is usually an admin fixing a typo on their behalf.
  app.patch('/users/:id/email', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { email } = z.object({ email: z.string().trim().email().max(191) }).parse(request.body)
    const next = email.toLowerCase()

    const user = await db.user.findUnique({ where: { id }, select: { id: true, email: true } })
    if (!user) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'User not found' })
    }
    if (user.email.toLowerCase() === next) {
      return reply.send({ id, email: next, unchanged: true })
    }

    const clash = await db.user.findUnique({ where: { email: next }, select: { id: true } })
    if (clash) {
      return reply.status(409).send({
        statusCode: 409,
        error: 'Conflict',
        message: 'Another account already uses that email',
      })
    }

    const [updated] = await db.$transaction([
      db.user.update({
        where: { id },
        data: { email: next, emailVerifiedAt: null },
        select: { id: true, name: true, surname: true, email: true },
      }),
      // Anything already issued pointed at the old inbox.
      db.passwordResetToken.deleteMany({ where: { userId: id, usedAt: null } }),
    ])
    forgetGate(id) // VERIFY-GATE: the new address needs verifying
    return reply.send(updated)
  })

  // POST /admin/users/:id/email/:kind — send this user a mail, now.
  //
  // `setup` mints a FRESH token rather than resending the old one: the old one
  // may have expired, and a link that looks resent but is already dead is
  // worse than no link. The URL comes back either way, so an admin on a call
  // can read it out.
  app.post('/users/:id/email/:kind', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { kind } = z
      .object({ kind: z.enum(['setup', 'reset', 'verify', 'trial_reminder']) })
      .parse(request.params)

    const user = await db.user.findUnique({
      where: { id },
      select: { id: true, name: true, surname: true, email: true, emailVerifiedAt: true, locale: true },
    })
    if (!user) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'User not found' })
    }

    const actorId = (request.user as { sub?: number } | undefined)?.sub

    // Resend the verification link — the same 24h signed link signup sends.
    if (kind === 'verify') {
      if (user.emailVerifiedAt) {
        return reply.status(409).send({ statusCode: 409, error: 'already_verified', message: 'This address is already verified.' })
      }
      const token = app.jwt.sign({ sub: user.id, email: user.email, type: 'verify-email' }, { expiresIn: '24h' })
      const url = `${env.FRONTEND_URL}/verify-email?token=${token}`
      await sendVerificationEmail(user, url)
      return reply.send({ sent: true, url, mailConfigured: isMailConfigured() })
    }

    // The "your trial ends soon" mail, now — only while they are on a trial.
    if (kind === 'trial_reminder') {
      const sub = await db.userSubscription.findUnique({ where: { userId: id }, select: { status: true, expiresAt: true } })
      if (sub?.status !== 'trial' || !sub.expiresAt || sub.expiresAt < new Date()) {
        return reply.status(409).send({ statusCode: 409, error: 'no_trial', message: 'They are not on a running trial.' })
      }
      await sendTrialReminderEmail(user, sub.expiresAt)
      return reply.send({ sent: true, mailConfigured: isMailConfigured() })
    }
    const token =
      kind === 'setup'
        ? await createAccountSetupToken(user.id)
        : await createPasswordResetTokenFor(user.id)
    const url = `${env.FRONTEND_URL}/reset-password?token=${token}`

    // Awaited, not fire-and-forget: the admin is watching, and "sent" needs to
    // mean it. sendSafely swallows provider failures, and the email_log row
    // records which of the two it was.
    if (kind === 'setup') {
      await sendAccountSetupEmail(user, url, actorId)
      // A resent invitation restarts its reminder clock.
      if (!user.emailVerifiedAt) await db.user.update({ where: { id }, data: { setupInvitedAt: new Date(), setupRemindersSent: 0 } })
    } else await sendPasswordResetEmail(user, url, actorId)

    return reply.send({ sent: true, url, mailConfigured: isMailConfigured() })
  })

  // POST /admin/users/:id/message { subject, body } — a message written here,
  // sent in the branded layout. Awaited: the admin sees whether it went.
  const MessageInput = z.object({
    subject: z.string().trim().min(2).max(200),
    body: z.string().trim().min(2).max(10_000),
  })
  app.post('/users/:id/message', { config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const input = MessageInput.parse(request.body)
    const user = await db.user.findUnique({ where: { id }, select: { id: true, name: true, email: true } })
    if (!user) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'User not found' })
    }
    const status = await sendAdminMessage({
      to: user.email, name: user.name, subject: input.subject, body: input.body,
      kind: 'admin_message', userId: user.id,
      actorId: (request.user as { sub?: number } | undefined)?.sub,
    })
    return reply.send({ status })
  })

  // BULK-MAIL (4 Nov 2026): one message from the team to coaches and clubs.
  //   GET  /admin/users/bulk-message/count?audience=all|signed_in|set_up
  //   POST /admin/users/bulk-message { audience, subject, body }
  // Each copy is a separate email with the person's first name and a one-click
  // opt-out; players and parents are never included (lib/team-updates.ts).
  // Awaited, so the admin sees the real counts; capped at BULK_MAX a go.
  app.get('/users/bulk-message/count', async (request, reply) => {
    const q = z.object({ audience: z.enum(AUDIENCES) }).safeParse(request.query ?? {})
    if (!q.success) return reply.status(422).send({ statusCode: 422, message: 'Pick an audience', issues: q.error.issues })
    return reply.send({ audience: q.data.audience, ...(await audienceCount(q.data.audience)), max: BULK_MAX })
  })
  const BulkInput = z.object({
    audience: z.enum(AUDIENCES),
    subject: z.string().trim().min(2).max(200),
    body: z.string().trim().min(2).max(10_000),
  })
  app.post('/users/bulk-message', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (request, reply) => {
    const input = BulkInput.parse(request.body)
    if (!isMailConfigured()) {
      return reply.status(503).send({ statusCode: 503, error: 'mail_unconfigured', message: "Email isn't configured on the server — nothing went out." })
    }
    const result = await sendTeamUpdate({ ...input, actorId: (request.user as { sub?: number } | undefined)?.sub })
    return reply.send(result)
  })

  // GET /admin/users/:id/emails — what this account has been sent.
  app.get('/users/:id/emails', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const rows = await emailLogDb().findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true, to: true, kind: true, subject: true,
        status: true, error: true, createdAt: true,
      },
    })
    return reply.send(rows)
  })

  // PATCH /admin/users/:id/trial { days } — extend (or start) a trial
  app.patch('/users/:id/trial', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { days } = z.object({ days: z.number().int().min(1).max(90) }).parse(request.body)

    const sub = await db.userSubscription.findUnique({ where: { userId: id } })
    // No live subscription → the coach is on the free plan, whose trial lives
    // on the user (lib/free-trial.ts). Extend that, from its end or from now.
    if (!sub || !subIsActive(sub)) {
      const u = await db.user.findUnique({ where: { id }, select: { freeTrialEndsAt: true } })
      const current = u?.freeTrialEndsAt ?? null
      const base = current && current > new Date() ? current : new Date()
      const updated = await db.user.update({
        where: { id },
        data: { freeTrialEndsAt: new Date(base.getTime() + days * 86400_000), freeTrialReminderSentAt: null },
        select: { id: true, freeTrialEndsAt: true },
      })
      // `expiresAt` too, so the admin screen's existing field shows the new date.
      return reply.send({ ...updated, expiresAt: updated.freeTrialEndsAt })
    }

    const base = sub.expiresAt && sub.expiresAt > new Date() ? sub.expiresAt : new Date()
    const updated = await db.userSubscription.update({
      where: { userId: id },
      data: {
        status: 'trial',
        expiresAt: new Date(base.getTime() + days * 86400_000),
        // Re-arm the trial reminder for the new expiry window.
        trialReminderSentAt: null,
      },
    })
    return reply.send(updated)
  })

  // PATCH /admin/users/:id/trial-end { endsAt } — set the free-trial end
  // exactly; a past date ends it. For support (a duplicate account) and for
  // the live test suite, which needs a coach whose trial is over.
  app.patch('/users/:id/trial-end', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { endsAt } = z.object({ endsAt: z.coerce.date() }).parse(request.body)
    const updated = await db.user.update({
      where: { id },
      data: { freeTrialEndsAt: endsAt, freeTrialReminderSentAt: null },
      select: { id: true, freeTrialEndsAt: true },
    })
    return reply.send(updated)
  })

  // ===== Complimentary plans ===================================================

  // GET /admin/plans — the plans an owner can grant (active, in display order)
  app.get('/plans', async (_request, reply) => {
    const plans = await db.membershipPlan.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: { id: true, name: true, slug: true, monthlyPrice: true },
    })
    return reply.send({ plans })
  })

  // PATCH /admin/users/:id/plan { planSlug, months } — grant a complimentary
  // plan. Replaces whatever the user has (trial, paid, nothing) with an
  // active subscription on that plan, no Stripe involved. `months` null =
  // no expiry. Granting the Club plan also creates the user's Club so they
  // can invite seats, exactly as a paid activation does.
  app.patch('/users/:id/plan', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { planSlug, months } = z
      .object({ planSlug: z.string().min(1).max(50), months: z.number().int().min(1).max(120).nullable() })
      .parse(request.body)

    const plan = await db.membershipPlan.findUnique({ where: { slug: planSlug }, select: { id: true, slug: true, name: true } })
    if (!plan) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Plan not found' })
    const user = await db.user.findUnique({ where: { id }, select: { id: true, name: true, clubName: true } })
    if (!user) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'User not found' })

    return reply.send(await grantPlan(id, plan, months, user))
  })

  // PATCH /admin/users/:id/ai { on } — AI-SWITCH (owner, 19 Dec 2026): switch
  // AI drills on or off for one user. Off by default for everyone; only the
  // users switched on here see the AI button (and they still need a plan or
  // the trial). Never for players or parents.
  app.patch('/users/:id/ai', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { on } = z.object({ on: z.boolean() }).parse(request.body)
    const user = await db.user.findUnique({ where: { id }, select: { id: true, accountType: true } })
    if (!user) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'User not found' })
    if (on && (user.accountType === 'player' || user.accountType === 'parent')) {
      return reply.status(422).send({ statusCode: 422, error: 'Unprocessable Entity', message: 'AI drills are for coach and club accounts only.' })
    }
    await db.user.update({ where: { id }, data: { aiDrills: on } })
    return reply.send({ id, aiDrills: on })
  })

  // DELETE /admin/users/:id/plan — revoke a complimentary plan (marks the
  // subscription expired; Stripe-managed subscriptions are left alone).
  app.delete('/users/:id/plan', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const sub = await db.userSubscription.findUnique({ where: { userId: id }, select: { paymentProvider: true } })
    if (!sub) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'No subscription' })
    if (sub.paymentProvider === 'stripe' || sub.paymentProvider === 'paddle') {
      const where = sub.paymentProvider === 'paddle' ? 'Paddle' : 'Stripe'
      return reply.status(409).send({ statusCode: 409, error: 'Conflict', message: `This is a paid subscription — cancel it in ${where}` })
    }
    await db.userSubscription.update({ where: { userId: id }, data: { status: 'expired', expiresAt: new Date(), cancelledAt: new Date() } })
    return reply.status(204).send()
  })

  // ===== Billing (20 Oct 2026) ==================================================

  // GET /admin/billing/status — is Stripe connected, in which mode, and is the
  // shop open? What the owner checks after pasting the keys.
  app.get('/billing/status', async (_request, reply) => {
    return reply.send({
      stripe: {
        configured: stripeConfigured(),
        mode: stripeMode(),
        webhookSecret: !!env.STRIPE_WEBHOOK_SECRET,
        webhookUrl: `${env.FRONTEND_URL}/api/webhooks/stripe`,
      },
      // PADDLE (25 Nov 2026): once its key is set Paddle takes new payments.
      paddle: {
        configured: paddleConfigured(),
        env: env.PADDLE_ENV,
        webhookSecret: !!env.PADDLE_WEBHOOK_SECRET,
        webhookUrl: `${env.FRONTEND_URL}/api/webhooks/paddle`,
      },
      provider: billingProvider(),
      books: { live: !!bookCheckoutProvider(), switch: env.BOOK_SALES, provider: bookCheckoutProvider()?.name ?? null },
      email: {
        configured: isMailConfigured(),
        from: env.MAIL_FROM,
        bounceWebhook: !!env.EMAIL_WEBHOOK_TOKEN,
      },
    })
  })

  // POST /admin/users/:id/refund-subscription { note?, force? } — the refund
  // rule (Terms §11): a full refund on request within 14 days of the FIRST
  // payment, none after. The money goes back in Stripe, the subscription ends
  // now, and the webhooks expire access and reverse referral commission.
  // `force` lets the owner refund outside the window as a goodwill gesture.
  app.post('/users/:id/refund-subscription', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { force, note } = z.object({ note: z.string().max(255).optional(), force: z.boolean().default(false) }).parse(request.body ?? {})
    // PADDLE (25 Nov 2026): a Paddle plan is refunded through Paddle — a refund
    // adjustment on the latest payment (Paddle approves it, then the webhook
    // reverses referral and commission) and the subscription ends now.
    const paddleSub = await db.userSubscription.findUnique({ where: { userId: id } })
    if (paddleSub?.paymentProvider === 'paddle' && paddleSub.providerSubscriptionId) {
      if (!paddleConfigured()) {
        return reply.status(503).send({ statusCode: 503, error: 'Service Unavailable', message: 'Billing is not configured on this server' })
      }
      const paid = await completedTransactions(paddleSub.providerSubscriptionId)
      if (!paid.length) {
        return reply.status(409).send({ statusCode: 409, error: 'no_payment', message: 'No completed payment found for this subscription.' })
      }
      const firstAt = new Date(paid[0].billed_at ?? paid[0].created_at).getTime()
      const withinWindow = Date.now() - firstAt <= 14 * 86_400_000
      if (!withinWindow && !force) {
        return reply.status(409).send({ statusCode: 409, error: 'outside_window', message: 'The first payment was more than 14 days ago, so the refund rule does not apply. Refund anyway only as goodwill.' })
      }
      // REFUND-PADDLE (26 Nov 2026): with plan changes charged at once (P4), a
      // coach can pay twice in the first 14 days (first payment + an upgrade).
      // The policy promises back what was paid in that window, so every
      // payment in it is refunded; outside it (goodwill, or a UK yearly
      // renewal) only the latest. A £0 payment (covered by credit) is skipped.
      const windowEnd = firstAt + 14 * 86_400_000
      const amountOf = (t: (typeof paid)[number]) => Number(t.details?.totals?.total ?? 0)
      const toRefund = (withinWindow
        ? paid.filter((t) => new Date(t.billed_at ?? t.created_at).getTime() <= windowEnd)
        : [paid[paid.length - 1]]).filter((t) => amountOf(t) > 0)
      if (!toRefund.length) {
        return reply.status(409).send({ statusCode: 409, error: 'no_payment', message: 'Nothing was paid that can be refunded.' })
      }
      const adjustments = []
      for (const t of toRefund) adjustments.push(await refundTransaction(t.id, note || 'Refund on request (Refund Policy)'))
      await paddleCancelSubscription(paddleSub.providerSubscriptionId, 'immediately')
      await db.userSubscription.update({ where: { userId: id }, data: { status: 'expired', expiresAt: new Date(), cancelledAt: new Date() } })
      return reply.send({
        refunded: true, refundId: adjustments[0].id, status: adjustments[0].status, payments: toRefund.length,
        amount: toRefund.reduce((sum, t) => sum + amountOf(t), 0), currency: toRefund[0].currency_code.toLowerCase(), withinWindow,
      })
    }
    if (!stripeConfigured()) {
      return reply.status(503).send({ statusCode: 503, error: 'Service Unavailable', message: 'Billing is not configured on this server' })
    }
    const sub = await db.userSubscription.findUnique({ where: { userId: id } })
    if (!sub || sub.paymentProvider !== 'stripe' || !sub.providerSubscriptionId) {
      return reply.status(409).send({ statusCode: 409, error: 'no_card_plan', message: 'This account has no card subscription to refund.' })
    }
    const invoices = await stripe().invoices.list({ subscription: sub.providerSubscriptionId, status: 'paid', limit: 100, expand: ['data.payments'] })
    if (!invoices.data.length) {
      return reply.status(409).send({ statusCode: 409, error: 'no_payment', message: 'No paid invoice found for this subscription.' })
    }
    const first = invoices.data.reduce((a, b) => (a.created <= b.created ? a : b))
    const withinWindow = Date.now() - first.created * 1000 <= 14 * 86_400_000
    if (!withinWindow && !force) {
      return reply.status(409).send({ statusCode: 409, error: 'outside_window', message: 'The first payment was more than 14 days ago, so the refund rule does not apply. Refund anyway only as goodwill.' })
    }
    const latest = invoices.data.reduce((a, b) => (a.created >= b.created ? a : b))
    const pay = latest.payments?.data.find((p) => p.payment.payment_intent)
    const intent = pay ? (typeof pay.payment.payment_intent === 'string' ? pay.payment.payment_intent : pay.payment.payment_intent?.id) : null
    if (!intent) {
      return reply.status(409).send({ statusCode: 409, error: 'no_payment', message: 'Could not find the payment on the latest invoice. Refund it in the Stripe dashboard.' })
    }
    const refund = await stripe().refunds.create({ payment_intent: intent, metadata: { kind: 'subscription', userId: String(id) } })
    await stripe().subscriptions.cancel(sub.providerSubscriptionId)
    await db.userSubscription.update({ where: { userId: id }, data: { status: 'expired', expiresAt: new Date(), cancelledAt: new Date() } })
    return reply.send({ refunded: true, refundId: refund.id, amount: refund.amount, currency: refund.currency, withinWindow })
  })

  // ===== Club page approvals ====================================================

  // GET /admin/club-pages?status= — review queue (default: pending)
  app.get('/club-pages', async (request, reply) => {
    const { status = 'pending' } = request.query as Record<string, string>
    const where =
      status === 'all'
        ? { pageStatus: { not: 'none' as const } }
        : { pageStatus: (['pending', 'approved', 'rejected', 'suspended'].includes(status) ? status : 'pending') as 'pending' | 'approved' | 'rejected' | 'suspended' }
    const clubs = await db.club.findMany({
      where,
      orderBy: { pageSubmittedAt: 'desc' },
      include: {
        owner: { select: { id: true, name: true, surname: true, email: true } },
        members: { select: { userId: true } },
      },
    })
    const rows = await Promise.all(
      clubs.map(async (c) => {
        const coachIds = [c.ownerId, ...c.members.map((m) => m.userId)]
        const [boards, sheets] = await Promise.all([
          db.canvasBoard.count({ where: { userId: { in: coachIds }, published: true } }),
          db.drillSheet.count({ where: { userId: { in: coachIds }, published: true } }),
        ])
        return {
          id: c.id,
          name: c.name,
          slug: c.slug,
          bio: c.bio,
          badgeUrl: c.badgeKey ? await presign(c.badgeKey) : null,
          pageStatus: c.pageStatus,
          pageSubmittedAt: c.pageSubmittedAt,
          pageReviewNote: c.pageReviewNote,
          owner: c.owner,
          publishedBoards: boards,
          publishedSheets: sheets,
        }
      }),
    )
    return reply.send(rows)
  })

  // PATCH /admin/club-pages/:id { action, note? } — approve / reject / suspend
  app.patch('/club-pages/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { action, note } = z
      .object({ action: z.enum(['approve', 'reject', 'suspend']), note: z.string().max(500).optional() })
      .parse(request.body)

    const club = await db.club.findUnique({
      where: { id },
      include: { owner: { select: { name: true, email: true } } },
    })
    if (!club) return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Club not found' })
    if (action === 'reject' && !note) {
      return reply.status(422).send({ statusCode: 422, error: 'Unprocessable Entity', message: 'A note is required when rejecting — the owner needs to know why' })
    }

    const status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'suspended'
    const updated = await db.club.update({
      where: { id },
      data: { pageStatus: status, pageReviewNote: note ?? null },
    })

    // Notify the owner (fire-and-forget).
    if (action === 'approve' && club.slug) {
      void sendClubPageApprovedEmail(club.owner, club.name, `${env.FRONTEND_URL}/club/${club.slug}`)
    } else if (action === 'reject') {
      void sendClubPageRejectedEmail(club.owner, club.name, note!)
    }

    return reply.send({ id: updated.id, pageStatus: updated.pageStatus })
  })

  // ---- Leads ----------------------------------------------------------------
  //
  // One list, three ways in: the website's contact form (source `web`), typed
  // in by an admin (`direct`), or a spreadsheet (`import`). See migration 24
  // for why this is one table rather than two.

  const LeadStatus = z.enum(['new', 'replied', 'closed'])
  const LeadSource = z.enum(['web', 'direct', 'import'])
  const LeadKind = z.enum(['unknown', 'coach', 'club'])

  /** One row as it arrives from a form or a spreadsheet, before it is trusted. */
  const LeadInput = z.object({
    firstName: latinOnly(z.string().min(1).max(100)),
    lastName: latinOnly(z.string().max(100)).default(''),
    // `.trim()` BEFORE `.email()`, which is not cosmetic: an address with a
    // trailing space fails email validation outright. Every address in this
    // feature is pasted from somewhere — a DM, a spreadsheet cell — and
    // rejecting "hiksel@hotmail.com " as malformed is both wrong and
    // impossible for the person to see.
    email: z.string().trim().toLowerCase().email().max(255),
    kind: LeadKind.default('unknown'),
    note: z.string().max(500).optional().nullable(),
    // Where they heard about us. Lenient — "Insta", "FB" — see lead-channels.ts.
    channel: z.unknown().optional().transform(normaliseChannel),
  })

  // GET /admin/leads?status=&source=&kind=&q=
  // `box` = leads (default) | support — which inbox; `topic` narrows within it.
  app.get('/leads', async (request, reply) => {
    const { status, source, kind, q, box, topic, channel, stage, due } = request.query as Record<string, string>
    const inbox: ContactBox = box === 'support' ? 'support' : 'leads'
    const leads = await leadDb().findMany({
      where: {
        AND: [
          boxWhere(inbox),
          ...((CONTACT_TOPICS as readonly string[]).includes(topic) ? [{ topic }] : []),
        ],
        ...(LeadStatus.safeParse(status).success ? { status: status as 'new' } : {}),
        ...(LeadSource.safeParse(source).success ? { source: source as 'web' } : {}),
        ...(LeadKind.safeParse(kind).success ? { kind: kind as 'coach' } : {}),
        // CRM-PIPELINE: a stage, and "follow-ups due" (today or overdue, still open).
        ...((LEAD_STAGES as readonly string[]).includes(stage) ? { stage: stage as LeadStage } : {}),
        ...(due === '1' ? { followUpAt: { lte: endOfToday() }, stage: { notIn: ['won', 'lost'] as LeadStage[] } } : {}),
        // `none` = not recorded yet, so the gaps can be filled in.
        ...(channel === 'none'
          ? { channel: null }
          : (LEAD_CHANNELS as readonly string[]).includes(channel) ? { channel } : {}),
        // Name or email. Trimmed, because a search box picks up stray spaces
        // and " " would otherwise match every row via contains.
        ...(q?.trim()
          ? {
              OR: [
                { email: { contains: q.trim() } },
                { firstName: { contains: q.trim() } },
                { lastName: { contains: q.trim() } },
              ],
            }
          : {}),
      },
      orderBy: due === '1' ? { followUpAt: 'asc' } : { createdAt: 'desc' },
      take: 500,
    })
    // CRM-PIPELINE: the account each lead became (matched by email), so a trial
    // or a paying customer is visible from the lead.
    const accounts = await accountsFor(leads.map((l) => l.email))
    return reply.send(leads.map((l) => ({ ...l, account: accounts.get(l.email.toLowerCase()) ?? null })))
  })

  // GET /admin/leads/stats — the counts the list header shows.
  app.get('/leads/stats', async (request, reply) => {
    const inbox: ContactBox = (request.query as Record<string, string>).box === 'support' ? 'support' : 'leads'
    const where = boxWhere(inbox)
    const [total, bySource, byKind, byTopic, byChannel] = await Promise.all([
      db.contactMessage.count({ where }),
      leadDb().groupBy({ by: ['source'], where, _count: { _all: true } }),
      leadDb().groupBy({ by: ['kind'], where, _count: { _all: true } }),
      leadDb().groupBy({ by: ['topic'], where: { ...where, status: 'new' }, _count: { _all: true } }),
      leadDb().groupBy({ by: ['channel'], where, _count: { _all: true } }),
    ])
    const tally = (rows: { _count: { _all: number } }[], key: string) =>
      Object.fromEntries(
        (rows as unknown as Record<string, unknown>[]).map((r) => [r[key], (r._count as { _all: number })._all]),
      )
    return reply.send({
      total,
      source: tally(bySource, 'source'),
      kind: tally(byKind, 'kind'),
      /** NEW messages per topic — the badge on each topic filter. */
      newByTopic: tally(byTopic, 'topic'),
      /** Per channel; the `null` key ("null") is leads with none recorded. */
      channel: tally(byChannel, 'channel'),
    })
  })

  // POST /admin/leads — add one by hand.
  app.post('/leads', async (request, reply) => {
    const input = LeadInput.parse(request.body)
    const email = input.email.trim().toLowerCase()

    // Warn rather than refuse. The same person legitimately appears twice —
    // they filled the form in March and you met them in September — and
    // throwing away the second record because of the first loses the newer,
    // better context. The response says so and the UI shows it.
    const existing = await leadDb().findFirst({
      where: { email },
      select: { id: true, source: true, createdAt: true },
    })

    const lead = await leadDb().create({
      data: {
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        email,
        source: 'direct',
        kind: input.kind,
        channel: input.channel,
        // Null, not ''. They have not written to us — see the schema comment.
        message: null,
        note: input.note?.trim() || null,
      },
    })
    return reply.status(201).send({ lead, duplicateOf: existing })
  })

  // POST /admin/leads/import { rows } — a spreadsheet, already parsed.
  //
  // The file is parsed in the BROWSER and posted as JSON. The alternative —
  // uploading .xlsx and parsing it here — means a spreadsheet parser running
  // on untrusted input inside the API process, which is a genuinely nasty
  // class of vulnerability for a feature used a handful of times a year.
  app.post('/leads/import', async (request, reply) => {
    const { rows } = z
      .object({
        // Capped. An import is a list a human assembled; anything larger is a
        // mistake, and the honest failure is "that file is too big" rather
        // than a request that times out half-applied.
        rows: z.array(z.unknown()).min(1).max(5000),
      })
      .parse(request.body)

    const seen = new Set<string>()
    const valid: { firstName: string; lastName: string; email: string; kind: 'unknown' | 'coach' | 'club'; note: string | null; channel: string | null }[] = []
    const invalid: { row: number; reason: string }[] = []
    const duplicateInFile: string[] = []

    rows.forEach((raw, i) => {
      const parsed = LeadInput.safeParse(raw)
      if (!parsed.success) {
        // The spreadsheet row number the person is looking at: +2 for the
        // header row and for 1-based counting. Telling them "row 0" when
        // their screen says row 2 is how an import becomes unusable.
        invalid.push({ row: i + 2, reason: parsed.error.issues[0]?.message ?? 'invalid' })
        return
      }
      const email = parsed.data.email.trim().toLowerCase()
      if (seen.has(email)) {
        duplicateInFile.push(email)
        return
      }
      seen.add(email)
      valid.push({
        firstName: parsed.data.firstName.trim(),
        lastName: parsed.data.lastName.trim(),
        email,
        kind: parsed.data.kind,
        note: parsed.data.note?.trim() || null,
        channel: parsed.data.channel,
      })
    })

    // Already on file — skipped, and named so the person can see who.
    const existing = valid.length
      ? await leadDb().findMany({
          where: { email: { in: valid.map((v) => v.email) } },
          select: { email: true },
        })
      : []
    const known = new Set(existing.map((e) => e.email))
    const toCreate = valid.filter((v) => !known.has(v.email))

    if (toCreate.length > 0) {
      await leadDb().createMany({
        data: toCreate.map((v) => ({ ...v, source: 'import' as const, message: null })),
      })
    }

    // Every row is accounted for: imported + already on file + duplicated
    // inside the file + rejected == what they sent. An import that silently
    // drops rows is one nobody trusts twice.
    return reply.send({
      received: rows.length,
      imported: toCreate.length,
      alreadyOnFile: [...known],
      duplicateInFile,
      invalid,
    })
  })

  // PATCH /admin/leads/:id { status?, kind?, note?, channel? }
  app.patch('/leads/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const input = z
      .object({
        status: LeadStatus.optional(),
        kind: LeadKind.optional(),
        note: z.string().max(500).optional().nullable(),
        // Moving a message between Leads and Support: the person picked the
        // wrong topic, or a complaint turned out to be a sales question.
        topic: z.enum(CONTACT_TOPICS).optional(),
        // Strict here (a picker, not a spreadsheet); null clears it.
        channel: z.enum(LEAD_CHANNELS).nullable().optional(),
        // CRM-PIPELINE
        stage: z.enum(LEAD_STAGES).optional(),
        followUpAt: z.string().datetime({ offset: true, message: 'Use a date and time' }).nullable().optional(),
        dealValuePence: z.number().int().min(0).max(100_000_000).nullable().optional(),
        lostReason: z.string().trim().max(160).nullable().optional(),
      })
      .parse(request.body)
    if (Object.keys(input).length === 0) {
      return reply.status(422).send({ statusCode: 422, error: 'Unprocessable Entity', message: 'Nothing to change' })
    }
    // Only a stage or follow-up change needs the row as it was (for the timeline).
    const before = input.stage !== undefined || input.followUpAt !== undefined
      ? await db.contactMessage.findUnique({ where: { id }, select: { stage: true, followUpAt: true } })
      : null
    if ((input.stage !== undefined || input.followUpAt !== undefined) && !before) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Lead not found' })
    }
    const actor = (request.user as { sub?: number } | undefined)?.sub
    const stageMoved = !!before && !!input.stage && input.stage !== before.stage
    const lead = await leadDb().update({
      where: { id },
      data: {
        ...(stageMoved ? { stage: input.stage, stageChangedAt: new Date() } : {}),
        ...(input.followUpAt !== undefined ? { followUpAt: input.followUpAt ? new Date(input.followUpAt) : null } : {}),
        ...(input.dealValuePence !== undefined ? { dealValuePence: input.dealValuePence } : {}),
        ...(input.lostReason !== undefined ? { lostReason: input.lostReason || null } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.note !== undefined ? { note: input.note?.trim() || null } : {}),
        ...(input.topic ? { topic: input.topic } : {}),
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
      },
    })
    if (stageMoved) {
      const why = input.stage === 'lost' && input.lostReason ? ` — ${input.lostReason}` : ''
      await logActivity(id, 'stage', `${STAGE_LABEL[before!.stage as LeadStage]} → ${STAGE_LABEL[input.stage!]}${why}`, actor)
    }
    if (before && input.followUpAt !== undefined && (input.followUpAt ? new Date(input.followUpAt).getTime() : null) !== (before.followUpAt?.getTime() ?? null)) {
      await logActivity(id, 'followup', input.followUpAt ? `Follow up on ${input.followUpAt.slice(0, 10)}` : 'Follow-up cleared', actor)
    }
    return reply.send(lead)
  })

  // POST /admin/leads/:id/reply { subject, body } — answer them by email.
  //
  // Their own message is quoted underneath, replies come back to the support
  // inbox, and a `new` lead becomes `replied` — the status the team was
  // setting by hand after answering from Gmail.
  app.post('/leads/:id/reply', { config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const input = MessageInput.parse(request.body)
    const lead = await leadDb().findFirst({ where: { id } })
    if (!lead) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Lead not found' })
    }
    const status = await sendAdminMessage({
      to: lead.email, name: lead.firstName, subject: input.subject, body: input.body,
      kind: 'lead_reply', quote: lead.message,
      actorId: (request.user as { sub?: number } | undefined)?.sub,
    })
    // Only a mail that actually left changes the status: `skipped` (no SMTP)
    // and `failed` mean they have not heard from us.
    const updated = status !== 'sent' || lead.status !== 'new'
      ? lead
      : await leadDb().update({ where: { id }, data: { status: 'replied' } })
    if (status === 'sent') {
      // CRM-PIPELINE: the reply is on the timeline, and a new lead is now contacted.
      await logActivity(id, 'reply', `Emailed: ${input.subject}`, (request.user as { sub?: number } | undefined)?.sub)
      const stageNow = (lead as unknown as { stage?: string }).stage
      if (stageNow === 'new') await db.contactMessage.update({ where: { id }, data: { stage: 'contacted', stageChangedAt: new Date() } })
    }
    return reply.send({ status, lead: updated })
  })

  // GET /admin/leads/:id/replies — what we have sent this person from here.
  app.get('/leads/:id/replies', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const lead = await leadDb().findFirst({ where: { id } })
    if (!lead) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Lead not found' })
    }
    const rows = await emailLogDb().findMany({
      where: { to: lead.email, kind: 'lead_reply' },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, to: true, kind: true, subject: true, status: true, error: true, createdAt: true },
    })
    return reply.send(rows)
  })

  // ---- Website showcase (SHOWCASE, 25 Nov 2026) --------------------------------
  // The owner picks up to six PUBLISHED boards for the home page's "Press play
  // on a real session". Players' names are taken out when a board is played
  // (share.routes withoutPlayerNames); titles and text on the board are the
  // owner's check (Admin says so).

  // GET /admin/showcase — the boards on the website now, in order.
  app.get('/showcase', async (_request, reply) => {
    const rows = await db.canvasBoard.findMany({
      where: { showcaseRank: { not: null } },
      orderBy: { showcaseRank: 'asc' },
      select: { id: true, title: true, published: true, ageGroup: true, hasAnimation: true, showcaseRank: true, user: { select: { name: true, surname: true, email: true } } },
    })
    return reply.send(rows)
  })

  // PUT /admin/showcase { boardIds: [12, 7, 30] } — the whole list, in order.
  app.put('/showcase', async (request, reply) => {
    const { boardIds } = z.object({
      boardIds: z.array(z.number().int().positive()).max(SHOWCASE_MAX, `The website shows at most ${SHOWCASE_MAX} sessions.`)
        .refine((ids) => new Set(ids).size === ids.length, 'Each board can be in the list once.'),
    }).parse(request.body)
    if (boardIds.length) {
      const found = await db.canvasBoard.findMany({ where: { id: { in: boardIds } }, select: { id: true, published: true } })
      const missing = boardIds.filter((id) => !found.some((b) => b.id === id))
      if (missing.length) return reply.status(404).send({ statusCode: 404, error: 'not_found', message: `No board with id ${missing.join(', ')}.` })
      const privateOnes = found.filter((b) => !b.published).map((b) => b.id)
      if (privateOnes.length) return reply.status(409).send({ statusCode: 409, error: 'not_public', message: `Board ${privateOnes.join(', ')} is private — only public boards can go on the website.` })
    }
    await db.$transaction([
      db.canvasBoard.updateMany({ where: { showcaseRank: { not: null }, id: { notIn: boardIds } }, data: { showcaseRank: null } }),
      ...boardIds.map((id, i) => db.canvasBoard.update({ where: { id }, data: { showcaseRank: i + 1 } })),
    ])
    return reply.send({ boardIds })
  })

  // ---- Author payouts (ROYALTIES, 25 Nov 2026) ---------------------------------
  // TactiCoach is paid 100% of each book sale and pays the author side from
  // its bank. These routes keep the ledger; none of them moves money.

  const royaltyError = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (err instanceof RoyaltyError) return reply.status(err.statusCode).send({ statusCode: err.statusCode, error: err.code, message: err.message })
    throw err
  }

  // GET /admin/author-payouts — who is owed what (co-author split applied).
  app.get('/author-payouts', async (_request, reply) => reply.send(await payoutRoster()))

  // GET /admin/author-payouts/user/:userId — one payee's recorded payouts.
  app.get('/author-payouts/user/:userId', async (request, reply) => {
    const userId = Number((request.params as { userId: string }).userId)
    return reply.send(await payoutsFor(userId))
  })

  // POST /admin/author-payouts { userId, amountPence, reference, paidAt?, note? }
  app.post('/author-payouts', async (request, reply) => {
    const input = z.object({
      userId: z.number().int().positive(),
      amountPence: z.number().int().positive().max(10_000_000),
      reference: z.string().trim().min(1, 'Add the bank or PayPal reference.').max(120),
      paidAt: z.coerce.date().optional(),
      note: z.string().max(255).optional().nullable(),
    }).parse(request.body)
    const adminId = (request.user as { sub: number }).sub
    try {
      return reply.status(201).send(await recordPayout(adminId, input))
    } catch (err) {
      return royaltyError(reply, err)
    }
  })

  // POST /admin/author-payouts/:id/void — a payout recorded by mistake.
  app.post('/author-payouts/:id/void', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    try {
      return reply.send(await voidPayout(id))
    } catch (err) {
      return royaltyError(reply, err)
    }
  })

  // PUT /admin/author-payees/:userId { legalName, country, method, taxFormReceived, note? }
  // Who they are for payment and tax. Never bank account numbers.
  app.put('/author-payees/:userId', async (request, reply) => {
    const userId = Number((request.params as { userId: string }).userId)
    const input = z.object({
      legalName: z.string().trim().min(2, 'Add their legal name.').max(150),
      country: z.string().trim().length(2, 'Use the two-letter country code, e.g. GB.'),
      method: z.enum(PAYEE_METHODS),
      taxFormReceived: z.boolean().default(false),
      note: z.string().max(255).optional().nullable(),
    }).parse(request.body)
    try {
      return reply.send(await savePayee(userId, input))
    } catch (err) {
      return royaltyError(reply, err)
    }
  })

  // GET /admin/author-payouts/export.csv?month=2026-11 — for the accountant.
  app.get('/author-payouts/export.csv', async (request, reply) => {
    const { month } = request.query as { month?: string }
    try {
      const csv = await monthCsv(month ?? new Date().toISOString().slice(0, 7))
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="author-payouts-${(month ?? '').replace(/[^0-9-]/g, '') || 'month'}.csv"`)
        .send(csv)
    } catch (err) {
      return royaltyError(reply, err)
    }
  })

  // ---- Book orders ----------------------------------------------------------

  const orderError = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (err instanceof PurchaseError) return reply.status(err.statusCode).send({ statusCode: err.statusCode, error: err.code, message: err.message })
    throw err
  }

  // GET /admin/book-orders?status=&q=&page= — purchases, with real-sales totals.
  app.get('/book-orders', async (request, reply) => {
    const { status, q, page } = request.query as Record<string, string>
    return reply.send(await listOrders({ status, q, page: Number(page) || 1 }))
  })

  // POST /admin/book-orders/grant { slug, email, note? } — give a book free.
  app.post('/book-orders/grant', async (request, reply) => {
    const input = z.object({
      slug: z.string().min(1).max(180),
      email: z.string().trim().email().max(255),
      note: z.string().max(255).optional().nullable(),
    }).parse(request.body)
    try {
      const actor = (request.user as { sub: number }).sub
      return reply.send(await grantBook(actor, input))
    } catch (err) {
      return orderError(reply, err)
    }
  })

  // POST /admin/book-orders/:id/refund { note? } — access stops at once.
  app.post('/book-orders/:id/refund', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { note } = z.object({ note: z.string().max(255).optional().nullable() }).parse(request.body ?? {})
    try {
      return reply.send(await refundPurchase(id, note))
    } catch (err) {
      return orderError(reply, err)
    }
  })

  // DELETE /admin/leads/:id — for a typo'd import or a row added twice.
  app.delete('/leads/:id', async (request, reply) => {
    const { count } = await db.contactMessage.deleteMany({
      where: { id: Number((request.params as { id: string }).id) },
    })
    return count > 0
      ? reply.status(204).send()
      : reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Lead not found' })
  })

  // ---- Ebooks (authoring) ----------------------------------------------------
  //
  // Phase 1: WE write the books, through here, and give them away free. No
  // author editor for coaches yet — that is deliberate, because the whole
  // marketplace rests on an unproven assumption (that coaches will write), and
  // this is the cheap way to find out whether players read at all first.

  const Cover = z.object({
    template: z.enum(['ball', 'goal', 'boot', 'pitch', 'stand', 'gloves', 'corner', 'kit']),
    bg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    art: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    font: z.enum(['sans', 'serif', 'cond', 'mono']),
    weight: z.enum(['300', '500', '700', '900']),
    style: z.enum(['normal', 'italic', 'upper']),
    size: z.string().max(6),
  })

  const BookInput = z.object({
    title: latinOnly(z.string().trim().min(1).max(160)),
    subtitle: latinOnly(z.string().trim().max(200)).optional().nullable(),
    blurb: z.string().max(4000).optional().nullable(),
    outcomes: z.array(z.string().trim().max(140)).max(6).optional(),
    category: z.enum(EBOOK_CATEGORIES),
    ageBand: z.enum(EBOOK_AGE_BANDS),
    cover: Cover,
    status: z.enum(['draft', 'published', 'archived']).default('draft'),
    // Pence. Free is 0 and is the only value Phase 1 uses, but the column and
    // the validation exist so that adding payment later is not a migration.
    pricePence: z.number().int().min(0).max(100_000).default(0),
    language: z.string().min(2).max(8).default('en'),
    isCourse: z.boolean().optional(),
    studyMinutes: z.number().int().min(0).max(6000).nullable().optional(),
    format: z.enum(EBOOK_FORMATS).nullable().optional(),
    country: z.enum(EBOOK_COUNTRIES).nullable().optional(),
    topics: z.array(z.enum(EBOOK_TOPICS)).max(3).transform(encodeTopics).optional(),
  })

  // The owner sees EVERY author's books. `adminList()` with no argument is
  // now the explicit way to say that — it used to be the only way it worked.
  app.get('/ebooks', async (_request, reply) => reply.send(await adminListEbooks()))

  // PATCH /admin/ebooks/:id/review { status, note } — approve, reject or
  // unpublish. The decisions only an owner can make; the author's own moves
  // go through /api/my-books. One state machine serves both (ebook-review).
  app.patch('/ebooks/:id/review', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const { status, note } = z
      .object({
        status: z.enum(['published', 'rejected', 'draft', 'archived']),
        note: z.string().trim().max(500).optional(),
      })
      .parse(request.body)

    const existing = await adminGetEbook(id)
    if (!existing) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Book not found' })
    }

    const move = transitionEbook({
      from: existing.status as EbookStatusValue,
      to: status,
      isOwner: true,
      firstPublishAt: existing.publishedAt ?? null,
      note,
      // An owner reviewing is not bound by the AUTHOR's plan: the question
      // "may this be published" was answered when the author submitted it.
      canPublish: true,
      hasContent: true,
    })
    if (!move.ok) {
      return reply.status(422).send({ statusCode: 422, error: 'Unprocessable Entity', message: move.reason })
    }

    const book = await ebookDelegate().update({ where: { id }, data: move.patch ?? {} })
    return reply.send({ id: book.id, status: book.status, reviewNote: book.reviewNote ?? null })
  })

  // GET /admin/ebooks/review — what is waiting on us. Static segment, so it
  // is matched before /ebooks/:id.
  app.get('/ebooks/review', async (_request, reply) =>
    reply.send(await adminListEbooks(undefined, { status: 'in_review', queue: true })))

  app.get('/ebooks/:id', async (request, reply) => {
    const book = await adminGetEbook(Number((request.params as { id: string }).id))
    return book
      ? reply.send(book)
      : reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Book not found' })
  })

  app.post('/ebooks', async (request, reply) => {
    const input = BookInput.parse(request.body)
    const book = await ebookDb().create({
      data: {
        ...input,
        subtitle: input.subtitle || null,
        blurb: input.blurb || null,
        slug: await uniqueEbookSlug(input.title),
        authorId: (request.user as { sub: number }).sub,
        publishedAt: input.status === 'published' ? new Date() : null,
      },
    })
    return reply.status(201).send(book)
  })

  app.patch('/ebooks/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    // Only the fields the request carried. Without this, the schema's own
    // defaults ride along on every PATCH: a request that edits the blurb would
    // also set status back to 'draft' — quietly pulling a published book out
    // of the shop — and reset language and price. See sent-only.ts.
    const input = sentOnly(BookInput.partial().parse(request.body), request.body)
    const existing = await adminGetEbook(id)
    if (!existing) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Book not found' })
    }
    const book = await ebookDb().update({
      where: { id },
      data: {
        ...input,
        ...(input.title ? { slug: await uniqueEbookSlug(input.title, id) } : {}),
        // Stamped on FIRST publish and never moved. Re-publishing an edited
        // book must not make it look new in the shop.
        ...(input.status === 'published' && !existing.publishedAt ? { publishedAt: new Date() } : {}),
      },
    })
    return reply.send(book)
  })

  // PUT /admin/ebooks/:id/chapters — the whole chapter tree, replaced.
  //
  // One call rather than per-block CRUD. An editor holds the entire book in
  // memory and saves it; incremental block endpoints would mean reconciling
  // order, insertions and deletions across a dozen requests, each able to fail
  // separately and leave a half-saved chapter on screen.
  app.put('/ebooks/:id/chapters', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)

    // Board drawings live INSIDE a block's data now, so a chapter carries its
    // own diagrams rather than pointing at boards elsewhere. That is the right
    // model — a book is self-contained — but it means block data is no longer
    // a few hundred bytes of text, and an unbounded JSON column is how a
    // single runaway request fills a disk. A real illustrated chapter is tens
    // of KB; this is a wide bound on obvious abuse, not a content limit.
    const size = Buffer.byteLength(JSON.stringify(request.body ?? {}))
    if (size > 4 * 1024 * 1024) {
      return reply.status(413).send({
        statusCode: 413,
        error: 'Payload Too Large',
        message: 'This chapter is too large to save. Split it, or simplify its drawings.',
      })
    }

    const { chapters } = z
      .object({
        chapters: z.array(z.object({
          key: z.string().max(24).optional(),
          title: latinOnly(z.string().trim().min(1).max(200)),
          isSample: z.boolean().default(false),
          blocks: z.array(z.object({
            kind: z.enum(EBOOK_BLOCK_KINDS),
            data: z.record(z.string(), z.unknown()),
          }).superRefine(refineVideoBlock)).max(200),
        })).max(60),
      })
      .parse(request.body)

    const existing = await adminGetEbook(id)
    if (!existing) {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Book not found' })
    }

    // Replace wholesale — the same function the coach route uses, so chapter
    // keys and quiz question ids (course progress hangs off them) are kept the
    // same way here. Notes reference chapters and blocks with ON DELETE SET
    // NULL, so a reader's note survives its anchor being rewritten.
    await replaceChapters(id, chapters as ChapterInput[])
    return reply.send(await adminGetEbook(id))
  })

  // ---- Who has signed the referral terms -------------------------------------

  // GET /admin/referrals/signatures — the overview.
  //
  // Per-user agreement records already existed, but only one account at a
  // time: you had to know who to look at before you could find out. Chasing
  // signatures is the opposite job — you want the list of people who have not
  // signed, and you want it to stop being a list.
  //
  // THREE STATES, NOT TWO. "Signed" and "not signed" is the obvious split and
  // it is wrong, because the gate is version-specific: somebody who accepted
  // 1.0 has not accepted 2.0 and is back behind it. Collapsing those two into
  // "signed" would show a green tick next to a coach who currently cannot see
  // their own link, which is precisely the question this screen exists to
  // answer.
  app.get('/referrals/signatures', async (request, reply) => {
    const { search = '', page = '1', state = 'all' } = request.query as Record<string, string>
    const take = 25
    const skip = (Math.max(1, Number(page) || 1) - 1) * take

    // Players are excluded, not filtered out afterwards. The player plan is
    // retired and they cannot refer anybody, so listing them would pad the
    // "not signed" count with accounts that are never going to sign.
    const eligible: Prisma.UserWhereInput = { accountType: { not: 'player' } }

    // The state filter runs IN THE QUERY, not over the page.
    //
    // Filtering the 25 rows we happened to fetch would give a page of eight
    // and a pager that still claimed nine pages — and "show me everyone who
    // hasn't signed" is the whole reason somebody opens this screen, so it is
    // the one path that must not be subtly wrong. Expressed against the
    // acceptance relation, each state is exact and pages properly.
    const signedCurrent = { kind: 'referral' as const, version: REFERRAL_AGREEMENT_VERSION }
    const byState: Record<string, Prisma.UserWhereInput> = {
      all: {},
      current: { agreements: { some: signedCurrent } },
      // Signed something, but not the version the gate is asking for.
      outdated: {
        agreements: { some: { kind: 'referral' } },
        NOT: { agreements: { some: signedCurrent } },
      },
      none: { NOT: { agreements: { some: { kind: 'referral' } } } },
    }

    const where: Prisma.UserWhereInput = {
      ...eligible,
      ...(byState[state] ?? {}),
      ...(search
        ? {
            OR: [
              { email: { contains: search } },
              { name: { contains: search } },
              { surname: { contains: search } },
              { clubName: { contains: search } },
            ],
          }
        : {}),
    }

    const [users, total, everyone] = await Promise.all([
      db.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true, name: true, surname: true, email: true, clubName: true,
          createdAt: true, referralCode: true,
          subscription: { select: { plan: { select: { name: true, slug: true } } } },
          collaborator: { select: { status: true } },
          _count: { select: { referralsMade: true } },
        },
      }),
      db.user.count({ where }),
      // The counts are over EVERYONE, not the page and not the search or the
      // state filter. A header that changed when you typed in the search box
      // would be answering a different question from the one it appears to
      // answer — and a "not signed: 175" that became "not signed: 2" because
      // you searched for a name is worse than no number at all.
      db.user.findMany({ where: eligible, select: { id: true } }),
    ])

    const [onPage, all] = await Promise.all([
      latestAcceptances(users.map((u) => u.id), 'referral'),
      latestAcceptances(everyone.map((u) => u.id), 'referral'),
    ])

    const classify = (signed: { version: string } | undefined, collaboratorStatus?: string) => {
      // Active collaborators are exempt from the referral terms — their own
      // agreement covers referrals in far more detail and they signed that to
      // become one. Showing them as "not signed" would put a permanent row on
      // a list whose whole purpose is to get shorter.
      if (collaboratorStatus === 'active') return 'exempt' as const
      if (!signed) return 'none' as const
      return signed.version === REFERRAL_AGREEMENT_VERSION ? 'current' : 'outdated' as const
    }

    const activeCollaborators = await db.collaborator.findMany({
      where: { userId: { in: everyone.map((u) => u.id) }, status: 'active' },
      select: { userId: true },
    })
    const exempt = new Set(activeCollaborators.map((c) => c.userId))

    const counts = { current: 0, outdated: 0, none: 0, exempt: 0 }
    for (const u of everyone) {
      counts[classify(all.get(u.id), exempt.has(u.id) ? 'active' : undefined)]++
    }

    const rows = users.map((u) => {
      const signed = onPage.get(u.id)
      const status = classify(signed, u.collaborator?.status)
      return {
        id: u.id,
        name: [u.name, u.surname].filter(Boolean).join(' '),
        email: u.email,
        clubName: u.clubName,
        plan: u.subscription?.plan.name ?? 'Free',
        joinedAt: u.createdAt,
        status,
        version: signed?.version ?? null,
        signerName: signed?.signerName ?? null,
        signedAt: signed?.signedAt ?? null,
        /** Only minted at acceptance, so this is the gate's own answer. */
        hasCode: !!u.referralCode,
        referralsMade: u._count.referralsMade,
      }
    })

    return reply.send({
      rows,
      total,
      page: Number(page) || 1,
      limit: take,
      counts,
      currentVersion: REFERRAL_AGREEMENT_VERSION,
    })
  })

  // ---- Signed agreements ----------------------------------------------------

  // GET /admin/users/:id/agreements — what this account has signed.
  app.get('/users/:id/agreements', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const rows = await Promise.all(
      (['referral', 'collaboration'] as const).map(async (kind) => {
        const rec = await getAcceptance(id, kind)
        return rec
          ? {
              kind,
              version: rec.version,
              signerName: rec.signerName,
              signedAt: rec.signedAt,
              ip: rec.ip,
              // Never the image itself. This list is rendered in a table;
              // shipping a few hundred kilobytes of base64 per row to draw a
              // date is wasteful, and the PDF is where the signature belongs.
              hasSignature: !!rec.signature,
            }
          : null
      }),
    )
    return reply.send(rows.filter(Boolean))
  })

  // GET /admin/users/:id/agreements/:kind/pdf — their signed copy.
  //
  // The same renderer the signer's own download uses, from the same record —
  // so what an admin pulls for a dispute is byte-for-byte what the other side
  // has, rather than a second implementation that might disagree.
  app.get('/users/:id/agreements/:kind/pdf', async (request, reply) => {
    const { id, kind } = request.params as { id: string; kind: string }
    if (kind !== 'referral' && kind !== 'collaboration') {
      return reply.status(404).send({ statusCode: 404, error: 'Not Found', message: 'Unknown agreement' })
    }
    const record = await getAcceptance(Number(id), kind)
    if (!record) {
      return reply.status(404).send({
        statusCode: 404, error: 'Not Found', message: 'Nothing signed on this account',
      })
    }
    const user = await db.user.findUnique({
      where: { id: Number(id) },
      select: { name: true, surname: true },
    })
    const doc = kind === 'collaboration' ? COLLABORATION_AGREEMENT : REFERRAL_AGREEMENT
    const pdf = await renderSignedAgreement(doc, record)
    const who = [user?.name, user?.surname].filter(Boolean).join('-') || id
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${who}-${kind}-agreement.pdf"`)
      .send(pdf)
  })

  // ---- Collaboration programme -----------------------------------------------
  // Two ways in: an application from the public /collaborate form (reviewed
  // below), or a direct invitation from here. Both land the person in
  // `invited`, and only signing the agreement makes them active.

  // GET /admin/collaborations — the roster with what each is owed.
  app.get('/collaborations', async (_request, reply) => {
    const collaborators = await db.collaborator.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, surname: true, email: true, referralCode: true } },
        commissions: { select: { commissionAmount: true, reversedAt: true, paidOutAt: true } },
      },
    })

    return reply.send(
      collaborators.map((c) => {
        const live = (c.commissions ?? []).filter((line) => !line.reversedAt)
        return {
          id: c.id,
          status: c.status,
          coachRate: Number(c.coachRate),
          clubRate: Number(c.clubRate),
          companyName: c.companyName,
          agreementSignedAt: c.agreementSignedAt,
          agreementVersion: c.agreementVersion,
          startedAt: c.startedAt,
          endedAt: c.endedAt,
          user: c.user,
          owedPence: live
            .filter((line) => !line.paidOutAt)
            .reduce((sum, line) => sum + line.commissionAmount, 0),
          lifetimePence: live.reduce((sum, line) => sum + line.commissionAmount, 0),
        }
      }),
    )
  })

  // POST /admin/collaborations { email, coachRate?, clubRate?, companyName?, notes? }
  // Sends the invitation. They are NOT a collaborator until they accept in the app.
  app.post('/collaborations', async (request, reply) => {
    const body = z
      .object({
        email: z.string().email(),
        // Stored as fractions: 0.2 is 20%. Capped at 100% so a typo of "20"
        // meaning percent cannot commit us to twenty times the revenue.
        coachRate: z.number().min(0).max(1).optional(),
        clubRate: z.number().min(0).max(1).optional(),
        companyName: z.string().max(150).optional(),
        notes: z.string().max(2000).optional(),
      })
      .parse(request.body)

    const user = await db.user.findUnique({ where: { email: body.email }, select: { id: true } })
    if (!user) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'No account with that email — they need to sign up first, or approve their application instead',
      })
    }

    const { code } = await inviteCollaborator({
      userId: user.id,
      coachRate: body.coachRate,
      clubRate: body.clubRate,
      companyName: body.companyName ?? null,
      notes: body.notes ?? null,
    })
    const invitee = await db.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { name: true, email: true },
    })
    // Fire-and-forget: a mail outage must not make the invite look like it
    // failed when the collaborator row was created perfectly well.
    void sendCollaborationInviteEmail(invitee, `${env.FRONTEND_URL}/profile#collaborate`)

    return reply.send({ userId: user.id, code, status: 'invited' })
  })

  // PATCH /admin/collaborations/:id { status?, coachRate?, clubRate? }
  app.patch('/collaborations/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const body = z
      .object({
        status: z.enum(['invited', 'active', 'suspended', 'ended']).optional(),
        coachRate: z.number().min(0).max(1).optional(),
        clubRate: z.number().min(0).max(1).optional(),
      })
      .parse(request.body)

    const collaborator = await db.collaborator.findUnique({ where: { id }, select: { userId: true } })
    if (!collaborator) {
      return reply
        .status(404)
        .send({ statusCode: 404, error: 'Not Found', message: 'Collaborator not found' })
    }

    if (body.status === 'ended') {
      await endCollaborator(collaborator.userId)
    } else if (body.status) {
      await db.collaborator.update({ where: { id }, data: { status: body.status, endedAt: null } })
    }
    // A rate change applies forwards only; past commission lines keep the rate
    // copied onto them at the time.
    const rates: Record<string, number> = {}
    if (body.coachRate !== undefined) rates.coachRate = body.coachRate
    if (body.clubRate !== undefined) rates.clubRate = body.clubRate
    if (Object.keys(rates).length > 0) {
      await db.collaborator.update({ where: { id }, data: rates })
    }

    const updated = await db.collaborator.findUniqueOrThrow({ where: { id } })
    return reply.send({
      id: updated.id,
      status: updated.status,
      coachRate: Number(updated.coachRate),
      clubRate: Number(updated.clubRate),
    })
  })

  // ---- Applications from the public form -------------------------------------

  // GET /admin/collaboration-applications?status=submitted
  app.get('/collaboration-applications', async (request, reply) => {
    const { status = 'submitted', page = '1' } = request.query as Record<string, string>
    return reply.send(
      await listApplications({
        status: (status === 'all' ? 'all' : status) as ApplicationStatus | 'all',
        page: Number(page) || 1,
      }),
    )
  })

  // POST /admin/collaboration-applications/:id/approve { note? }
  //
  // Two outcomes, and the caller has to know which: somebody with an account
  // is invited outright, somebody without one gets a signup link. Returning
  // the token here rather than emailing it silently means the admin can see
  // what was sent and re-send it if the mail bounced.
  app.post('/collaboration-applications/:id/approve', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const body = z.object({ note: z.string().max(1000).optional() }).parse(request.body ?? {})
    const result = await approveApplication(id, body.note ?? null)
    if (!result) {
      return reply
        .status(404)
        .send({ statusCode: 404, error: 'Not Found', message: 'No such application' })
    }

    if (result.outcome === 'invited') {
      void sendCollaborationInviteEmail(
        { name: result.name, email: result.email },
        `${env.FRONTEND_URL}/profile#collaborate`,
      )
    } else if (result.outcome === 'token' && result.inviteToken) {
      void sendCollaborationInviteEmail(
        { name: result.name, email: result.email },
        `${env.FRONTEND_URL}/signup?collab=${encodeURIComponent(result.inviteToken)}`,
      )
    }
    // 'already' sends nothing. Approving twice must not send a second link,
    // because the second one would invalidate the first and strand anybody
    // who had already clicked it.

    return reply.send(result)
  })

  // POST /admin/collaboration-applications/:id/reject { note? }
  app.post('/collaboration-applications/:id/reject', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const body = z.object({ note: z.string().max(1000).optional() }).parse(request.body ?? {})
    const done = await rejectApplication(id, body.note ?? null)
    // No email. A rejection that arrives unasked is worse than silence, and
    // whoever wants to send one can write it themselves.
    return reply.send({ rejected: done })
  })

  // ---- Directory moderation ---------------------------------------------------

  // PATCH /admin/collaborations/:id/profile
  //
  // `profileApproved` is set HERE and nowhere else. The collaborator can edit
  // their own profile, and doing so clears it — moderation must never approve
  // one version and publish another.
  app.patch('/collaborations/:id/profile', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const body = z
      .object({
        profileApproved: z.boolean().optional(),
        listed: z.boolean().optional(),
        displayName: z.string().trim().max(160).nullable().optional(),
        roleTitle: z.string().trim().max(120).nullable().optional(),
        organisation: z.string().trim().max(160).nullable().optional(),
        location: z.string().trim().max(120).nullable().optional(),
        bio: z.string().trim().max(600).nullable().optional(),
        links: z.string().trim().max(1000).nullable().optional(),
        slug: z
          .string()
          .trim()
          .regex(/^[a-z0-9-]+$/, 'A slug is lowercase letters, numbers and hyphens')
          .max(80)
          .nullable()
          .optional(),
      })
      .parse(request.body ?? {})

    const existing = await db.collaborator.findUnique({ where: { id }, select: { id: true } })
    if (!existing) {
      return reply
        .status(404)
        .send({ statusCode: 404, error: 'Not Found', message: 'Collaborator not found' })
    }

    await db.collaborator.update({ where: { id }, data: body })
    return reply.send({ id, ...body })
  })

  // POST /admin/collaborations/:id/mark-paid — stamp the open lines as settled
  // after paying. Amounts are never edited, only marked.
  app.post('/collaborations/:id/mark-paid', async (request, reply) => {
    const id = Number((request.params as { id: string }).id)
    const result = await db.collaboratorCommission.updateMany({
      where: { collaboratorId: id, paidOutAt: null, reversedAt: null },
      data: { paidOutAt: new Date() },
    })
    return reply.send({ marked: result.count })
  })
}
