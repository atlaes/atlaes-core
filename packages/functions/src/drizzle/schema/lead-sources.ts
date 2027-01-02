import { sql } from 'drizzle-orm';
import {
  check,
  index,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claimsTable } from './claims';
import { gpr } from './gpr';
import { leads } from './leads';
import { users } from './shared';

/** What the visitor used to start the claim. */
export const CLAIM_START_KINDS = [
  'button',
  'calculator',
  'eligibility',
  'widget',
] as const;
export type ClaimStartKind = (typeof CLAIM_START_KINDS)[number];

/** Result of the calculator or the eligibility check. */
export const LEAD_OUTCOMES = [
  'eligible',
  'waiting',
  'review',
  'ineligible',
] as const;
export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];

/**
 * Where a lead or a claim came from (migration 0169; Johannes, 30 Dec
 * 2026). Written once by services/lead-sources.ts, never overwritten; only
 * `user_id` is filled in later. One row belongs to one lead (`lead_id`) or
 * to one claim (`claim_id`).
 *
 * From a lead to its money: `user_id` (or `first_lead_id`) → the claim's row
 * → `claim_id` → claims.payout_decisions, claims.payout_releases and
 * claims.invoices (`status` 'paid': the service fee was collected).
 *
 * It does not decide who is paid a commission: see
 * services/partner-attribution.ts.
 */
export const leadSources = gpr.table(
  'lead_sources',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    leadId: uuid('lead_id').references(() => leads.id, {
      onDelete: 'cascade',
    }),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'cascade',
    }),
    /** The account; empty on a lead until its person signs in. */
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** On a claim: the first lead of this person. */
    firstLeadId: uuid('first_lead_id').references(() => leads.id, {
      onDelete: 'set null',
    }),

    // The first visit, as the site recorded it with consent. On a claim: the
    // earliest one known for the person.
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }),
    landingPage: varchar('landing_page', { length: 500 }),
    /** Hostname only. */
    referrer: varchar('referrer', { length: 255 }),
    utmSource: varchar('utm_source', { length: 255 }),
    utmMedium: varchar('utm_medium', { length: 255 }),
    utmCampaign: varchar('utm_campaign', { length: 255 }),
    utmTerm: varchar('utm_term', { length: 255 }),
    utmContent: varchar('utm_content', { length: 255 }),
    utmId: varchar('utm_id', { length: 255 }),
    via: varchar('via', { length: 100 }),
    /** Partner route (`/Simple_Germany`) and partner widget of that visit. */
    entryPath: varchar('entry_path', { length: 200 }),
    widgetPlacement: varchar('widget_placement', { length: 100 }),
    /** Which ad click mark the visit had (`gclid` …), not its value. */
    paidClick: varchar('paid_click', { length: 20 }),

    // What started the claim.
    lastContentPage: varchar('last_content_page', { length: 200 }),
    startKind: varchar('start_kind', { length: 20 }).$type<ClaimStartKind>(),
    startPlacement: varchar('start_placement', { length: 255 }),
    startedAt: timestamp('started_at', { withTimezone: true }),

    outcome: varchar('outcome', { length: 20 }).$type<LeadOutcome>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    leadUq: uniqueIndex('lead_sources_lead_uq').on(t.leadId),
    claimUq: uniqueIndex('lead_sources_claim_uq').on(t.claimId),
    userIdx: index('lead_sources_user_idx').on(t.userId),
    firstLeadIdx: index('lead_sources_first_lead_idx').on(t.firstLeadId),
    oneOwner: check(
      'lead_sources_owner_check',
      sql`num_nonnulls(${t.leadId}, ${t.claimId}) = 1`
    ),
  })
);

export type LeadSource = typeof leadSources.$inferSelect;
export type NewLeadSource = typeof leadSources.$inferInsert;
