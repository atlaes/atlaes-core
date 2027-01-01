import { sql } from 'drizzle-orm';
import {
  date,
  decimal,
  index,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { MatchType, PartnerTerms } from '../../services/partner-register';
import { claims, claimsTable } from './claims';
import { shared, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * Referral partners (migration 0153, launch handover ch. 12), edited by
 * managers. The id is stored on leads, accounts and claims: it never
 * changes and a partner is never deleted, only made inactive.
 */
export const partners = shared.table('partners', {
  id: varchar('id', { length: 40 }).primaryKey(),
  label: varchar('label', { length: 100 }).notNull(),
  kind: varchar('kind', { length: 10 }).$type<PartnerTerms>().notNull(),
  /** Visits from here on are not credited; what was credited stays. */
  inactiveSince: at('inactive_since'),
  note: text('note'),
  createdBy: staff('created_by'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedBy: staff('updated_by'),
  updatedAt: at('updated_at').notNull().defaultNow(),
});
export type PartnerRow = typeof partners.$inferSelect;

/** Which link, placement, source or website belongs to which partner. */
export const partnerLinks = shared.table(
  'partner_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: varchar('kind', { length: 20 }).$type<MatchType>().notNull(),
    /** Normalised (services/partner-register.ts linkValue). */
    value: varchar('value', { length: 255 }).notNull(),
    /** Only for utm_source_medium; else ''. */
    medium: varchar('medium', { length: 255 }).notNull().default(''),
    partner: varchar('partner', { length: 40 })
      .notNull()
      .references(() => partners.id),
    placement: varchar('placement', { length: 100 }).notNull(),
    review: varchar('review', { length: 300 }),
    /** Never deleted: a repeated migration must not bring it back. */
    removedAt: at('removed_at'),
    updatedBy: staff('updated_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    valueUq: uniqueIndex('partner_links_value_uq').on(
      t.kind,
      t.value,
      t.medium
    ),
  })
);
export type PartnerLinkRow = typeof partnerLinks.$inferSelect;

export const COUNTED_EVENTS = [
  'qualified_lead',
  'order',
  'refund_completed',
] as const;
export type CountedEvent = (typeof COUNTED_EVENTS)[number];

/**
 * What was agreed with a partner, for all its placements or for one. A
 * change is a new row that counts from its start date; an earlier row
 * stays, so that older introductions keep their terms. Nothing is filled in
 * by the platform.
 */
export const partnerTerms = shared.table(
  'partner_terms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    partner: varchar('partner', { length: 40 })
      .notNull()
      .references(() => partners.id),
    /** Null: every placement without terms of its own. */
    placement: varchar('placement', { length: 100 }),
    /** One of the two at most. */
    ratePercent: decimal('rate_percent', { precision: 5, scale: 2 }),
    rateEur: decimal('rate_eur', { precision: 10, scale: 2 }),
    countedEvent: varchar('counted_event', {
      length: 20,
    }).$type<CountedEvent>(),
    startsOn: date('starts_on'),
    note: text('note'),
    /** Entered after its start date: why (migration 0155). */
    backdatedReason: text('backdated_reason'),
    createdBy: staff('created_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    withdrawnAt: at('withdrawn_at'),
    withdrawnBy: staff('withdrawn_by'),
    withdrawnReason: text('withdrawn_reason'),
  },
  (t) => ({
    partnerIdx: index('partner_terms_partner_idx').on(t.partner),
  })
);
export type PartnerTermsRow = typeof partnerTerms.$inferSelect;

export type PartnerHoldSource = 'staff' | 'system';

/**
 * The introduction of a claim is disputed: it does not count for the
 * partner until a manager has decided. The claim itself goes on.
 */
export type ConflictWinner = 'partner' | 'friend';

export const partnerHolds = claims.table(
  'partner_holds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** One line per cause. */
    reason: text('reason').notNull(),
    source: varchar('source', { length: 10 })
      .$type<PartnerHoldSource>()
      .notNull(),
    openedBy: staff('opened_by'),
    openedAt: at('opened_at').notNull().defaultNow(),
    resolvedBy: staff('resolved_by'),
    resolvedAt: at('resolved_at'),
    resolution: text('resolution'),
    /** Who counts, when a friend's referral was on record too. */
    counts: varchar('counts', { length: 10 }).$type<ConflictWinner>(),
  },
  (t) => ({
    openUq: uniqueIndex('partner_holds_open_uq')
      .on(t.claimId)
      .where(sql`${t.resolvedAt} is null`),
    claimIdx: index('partner_holds_claim_idx').on(t.claimId),
  })
);
export type PartnerHoldRow = typeof partnerHolds.$inferSelect;

export type IntroductionOrigin =
  /** The visits the site recorded, or the enquiry they led to. */
  | 'visit'
  /** Documented by staff (shared.partner_introductions). */
  | 'introduction'
  /** An imported row of the old sheets. */
  | 'import'
  /** A manager's correction. */
  | 'staff';

export interface IntroductionFacts {
  partner: string | null;
  placement: string | null;
  /** ISO time; null: not known. */
  introducedAt: string | null;
  origin: IntroductionOrigin;
  matchedBy: string | null;
  /** Shared reference (AAB-E-001) or the evidence of a correction. */
  reference: string | null;
}

/** Something that named a partner for this refund, and what came of it. */
export interface IntroductionSignal extends IntroductionFacts {
  /** The same signal again changes nothing. */
  key: string;
  result: string;
  seenAt: string;
}

/**
 * The one introduction of a refund (migration 0154, task 139), kept through
 * long waits, later visits and changes of the partner. `claims.partner` and
 * `claims.placement` always say the same. Claims from before have no row
 * until something changes; services/refund-introductions.ts reads those
 * from what is stored on the claim and the account.
 */
export const refundIntroductions = claims.table('refund_introductions', {
  claimId: uuid('claim_id')
    .primaryKey()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  partner: varchar('partner', { length: 40 }),
  placement: varchar('placement', { length: 100 }),
  introducedAt: at('introduced_at'),
  origin: varchar('origin', { length: 20 })
    .$type<IntroductionOrigin>()
    .notNull(),
  matchedBy: varchar('matched_by', { length: 30 }),
  reference: varchar('reference', { length: 500 }),
  signals: jsonb('signals').$type<IntroductionSignal[]>().notNull().default([]),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
});
export type RefundIntroductionRow = typeof refundIntroductions.$inferSelect;

/** Every change of it, with what it was before. Never changed. */
export const refundIntroductionChanges = claims.table(
  'refund_introduction_changes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    previous: jsonb('previous').$type<IntroductionFacts>().notNull(),
    next: jsonb('next').$type<IntroductionFacts>().notNull(),
    reason: text('reason').notNull(),
    evidence: text('evidence'),
    /** Null: the platform. */
    actorId: staff('actor_id'),
    at: at('at').notNull().defaultNow(),
  },
  (t) => ({
    claimIdx: index('refund_introduction_changes_claim_idx').on(t.claimId),
  })
);
export type RefundIntroductionChange =
  typeof refundIntroductionChanges.$inferSelect;

export const MILESTONES = [
  'enquiry',
  'account',
  'order',
  'certified_id',
  'file_complete',
  'filed',
  'outcome',
  'client_receipt',
] as const;
export type Milestone = (typeof MILESTONES)[number];

/**
 * The first day each step of a refund was reached. Written once and never
 * changed, whatever is replaced or corrected in the case afterwards.
 */
export const refundMilestones = claims.table(
  'refund_milestones',
  {
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    milestone: varchar('milestone', { length: 20 })
      .$type<Milestone>()
      .notNull(),
    /** Berlin day. */
    reachedOn: date('reached_on').notNull(),
    /** The record it comes from, e.g. "lead:<id>". */
    reference: varchar('reference', { length: 200 }),
    /** Only for the outcome: the refund awarded, before our fee. */
    grossEur: decimal('gross_eur', { precision: 12, scale: 2 }),
    recordedAt: at('recorded_at').notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.claimId, t.milestone] }),
  })
);
export type RefundMilestoneRow = typeof refundMilestones.$inferSelect;
