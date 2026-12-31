/**
 * Customers staff create for a payout of a mandate from before the platform
 * (launch task 110, migration 0129). Their cases have claims.payout_only:
 * no intake, order, filing or client updates. services/payout-customers.
 */

import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { lawFirmLetters } from './law-firm-letters';
import { payoutReleases } from './payout';
import { statementLines } from './payout-queue';
import { users } from './shared';

const staff = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

export const payoutCustomers = claims.table(
  'payout_customers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    startedFrom: varchar('started_from', { length: 10 })
      .$type<'letter' | 'credit'>()
      .notNull(),
    /** What it was created from; a credit that comes later is added. */
    letterId: uuid('letter_id').references(() => lawFirmLetters.id, {
      onDelete: 'set null',
    }),
    statementLineId: uuid('statement_line_id').references(
      () => statementLines.id,
      { onDelete: 'set null' }
    ),
    mandateRef: varchar('mandate_ref', { length: 100 }),
    /** For the statistics. NULL: staff said that it is unknown. */
    originalSubmissionDate: date('original_submission_date'),
    citizenship: varchar('citizenship', { length: 2 }),
    residence: varchar('residence', { length: 2 }),
    account: varchar('account', { length: 10 })
      .$type<'new' | 'existing'>()
      .notNull(),
    /** Why the existing account is this person's. */
    accountReason: text('account_reason'),
    /** What was found and shown when staff decided on a new record. */
    matches: jsonb('matches')
      .$type<{ claimId: string; reasons: string[] }[]>()
      .notNull()
      .default([]),
    matchReason: text('match_reason'),
    /**
     * Migration 0130: the letter or credit was entered for the wrong person
     * and never booked; a manager freed it for somebody else.
     */
    itemReleasedAt: timestamp('item_released_at', { withTimezone: true }),
    itemReleasedBy: staff('item_released_by'),
    itemReleaseReason: text('item_release_reason'),
    createdBy: staff('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimUq: uniqueIndex('payout_customers_claim_uq').on(t.claimId),
    letterUq: uniqueIndex('payout_customers_letter_uq')
      .on(t.letterId)
      .where(sql`${t.letterId} is not null`),
    lineUq: uniqueIndex('payout_customers_line_uq')
      .on(t.statementLineId)
      .where(sql`${t.statementLineId} is not null`),
  })
);
export type PayoutCustomerRow = typeof payoutCustomers.$inferSelect;

/** Terms of a mandate as staff verified them against the agreement. */
export interface MandateTerms {
  /** 0.0975 */
  rate: number;
  capEur: number;
  /** Where the agreement is; null: none was found (a manager decided). */
  agreement: string | null;
  /** The agreement names a minimum fee (a manager decided what applies). */
  minimumFee: boolean;
  /** Service fees charged on this mandate before the platform. */
  prior: { feeEur: number; deregistration: boolean; note: string } | null;
  /** Agreed, documented and unpaid EUR 50 service: what shows it. */
  deregistration: string | null;
  /** The manager's documented decision on an exception. */
  exceptionReason: string | null;
}

/**
 * One row per booking of a first credit, written in its transaction: the
 * terms and the payout whose fee they fixed. Never changed.
 */
export const mandateTerms = claims.table(
  'mandate_terms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    statementLineId: uuid('statement_line_id').references(
      () => statementLines.id,
      { onDelete: 'set null' }
    ),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    terms: jsonb('terms').$type<MandateTerms>().notNull(),
    exception: boolean('exception').notNull().default(false),
    verifiedBy: staff('verified_by'),
    verifiedAt: timestamp('verified_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    releaseUq: uniqueIndex('mandate_terms_release_uq').on(t.releaseId),
    claimIdx: index('mandate_terms_claim_idx').on(t.claimId),
  })
);
export type MandateTermsRow = typeof mandateTerms.$inferSelect;
