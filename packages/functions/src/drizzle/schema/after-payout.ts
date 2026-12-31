/**
 * After the payout (migration 0112, launch handover ch. 08 and 09):
 *
 *  - `review_invitations`: the one review invitation of a claim, with the
 *    destination chosen when it was first tried. Only `sent` counts as an
 *    invitation; `sending` that never ended is not tried again, because the
 *    mail may have left.
 *  - `review_opt_outs`: clients who asked for no review request.
 *  - `refund_confirmations`: the confirmation document per payout, every
 *    version kept, one in force.
 */

import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { payoutReleases } from './payout';
import { documents, users } from './shared';

export type ReviewDestination = 'google' | 'provenexpert';
export type ReviewOpening = 'confirmed' | 'unconfirmed';

export const reviewInvitations = claims.table(
  'review_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id').references(() => payoutReleases.id, {
      onDelete: 'set null',
    }),
    destination: varchar('destination', { length: 20 })
      .$type<ReviewDestination>()
      .notNull(),
    url: varchar('url', { length: 500 }).notNull(),
    bcc: varchar('bcc', { length: 255 }),
    opening: varchar('opening', { length: 12 })
      .$type<ReviewOpening>()
      .notNull(),
    status: varchar('status', { length: 10 })
      .$type<'sending' | 'sent' | 'failed'>()
      .notNull(),
    attempts: integer('attempts').notNull().default(1),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimUq: uniqueIndex('review_invitations_claim_uq').on(t.claimId),
  })
);
export type ReviewInvitation = typeof reviewInvitations.$inferSelect;

export const reviewOptOuts = claims.table('review_opt_outs', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  note: text('note').notNull(),
  createdBy: uuid('created_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const refundConfirmations = claims.table(
  'refund_confirmations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => payoutReleases.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    templateVersion: varchar('template_version', { length: 40 }).notNull(),
    /** What the document states; a correction makes a new version. */
    facts: jsonb('facts').$type<Record<string, unknown>>(),
    status: varchar('status', { length: 10 })
      .$type<'pending' | 'ready' | 'failed' | 'withdrawn'>()
      .notNull(),
    error: text('error'),
    documentId: uuid('document_id').references(() => documents.id),
    fileName: varchar('file_name', { length: 120 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
    withdrawnBy: uuid('withdrawn_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    withdrawnReason: varchar('withdrawn_reason', { length: 300 }),
  },
  (t) => ({
    versionUq: uniqueIndex('refund_confirmations_version_uq').on(
      t.releaseId,
      t.version
    ),
    liveUq: uniqueIndex('refund_confirmations_live_uq')
      .on(t.releaseId)
      .where(sql`${t.status} <> 'withdrawn'`),
    claimIdx: index('refund_confirmations_claim_idx').on(t.claimId),
  })
);
export type RefundConfirmation = typeof refundConfirmations.$inferSelect;
