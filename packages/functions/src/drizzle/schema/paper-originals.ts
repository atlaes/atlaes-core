/**
 * Two paper originals (migrations 0126 and 0127, launch handover ch. 03):
 * the power of attorney and the payment declaration, signed by hand and
 * posted by the client to the law firm.
 *
 *  - `paper_originals`: per claim whether they are needed and where each
 *    paper stands. The physical receipt date is kept apart from the time it
 *    was recorded, and receipt apart from a problem with a paper.
 *  - `paper_original_events`: what happened, also a receipt recorded by
 *    reference that belongs to no known claim.
 *  - `paper_original_guides`: the approved guide, one in force.
 */
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type {
  DecisionFacts,
  PaperKey,
  PaperState,
} from '../../utils/paper-originals-rules';
import { claims, claimsTable } from './claims';
import { lawFirms, users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });

export const paperOriginals = claims.table('paper_originals', {
  claimId: uuid('claim_id')
    .primaryKey()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  needed: boolean('needed').notNull(),
  source: varchar('source', { length: 10 }).$type<'rule' | 'staff'>().notNull(),
  reason: text('reason'),
  decidedBy: uuid('decided_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  decidedAt: at('decided_at').notNull().defaultNow(),
  /** The office and the details the decision was made for. */
  decidedFor: jsonb('decided_for').$type<DecisionFacts>(),
  poaState: varchar('poa_state', { length: 10 })
    .$type<PaperState>()
    .notNull()
    .default('awaited'),
  poaReceivedOn: date('poa_received_on'),
  poaRecordedAt: at('poa_recorded_at'),
  /** Hash of the details the received paper prints (state.ts). */
  poaPrint: varchar('poa_print', { length: 64 }),
  paymentState: varchar('payment_state', { length: 10 })
    .$type<PaperState>()
    .notNull()
    .default('awaited'),
  paymentReceivedOn: date('payment_received_on'),
  paymentRecordedAt: at('payment_recorded_at'),
  paymentPrint: varchar('payment_print', { length: 64 }),
  problemNote: text('problem_note'),
  /** The client was last sent the guide and the list of papers. */
  askedAt: at('asked_at'),
  /** Hashes of the papers as the client last got them: asked for or printed. */
  clientPrints:
    jsonb('client_prints').$type<Partial<Record<PaperKey, string>>>(),
  /** First receipt of both; never changed afterwards. */
  completedOn: date('completed_on'),
  completedAt: at('completed_at'),
  completedBy: uuid('completed_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  /** Of the latest request: a new one clears 'sent' (askClient). */
  receiptMailStatus: varchar('receipt_mail_status', { length: 10 }).$type<
    'sending' | 'sent' | 'failed'
  >(),
  receiptMailAttempts: integer('receipt_mail_attempts').notNull().default(0),
  /** When it was taken for sending; one that stays there is shown. */
  receiptMailTakenAt: at('receipt_mail_taken_at'),
  receiptMailSentAt: at('receipt_mail_sent_at'),
  updatedAt: at('updated_at').notNull().defaultNow(),
});
export type PaperOriginalsRow = typeof paperOriginals.$inferSelect;

export type PaperOriginalEvent =
  | 'needed'
  | 'not_needed'
  | 'asked'
  | 'received'
  | 'problem'
  | 'early_receipt'
  | 'receipt_mail';

export const paperOriginalEvents = claims.table(
  'paper_original_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'cascade',
    }),
    lawFirmId: uuid('law_firm_id').references(() => lawFirms.id, {
      onDelete: 'set null',
    }),
    event: varchar('event', { length: 20 })
      .$type<PaperOriginalEvent>()
      .notNull(),
    papers: jsonb('papers').$type<PaperKey[]>().notNull().default([]),
    receivedOn: date('received_on'),
    reference: varchar('reference', { length: 40 }),
    note: text('note'),
    actorId: uuid('actor_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({ claimIdx: index('paper_original_events_claim_idx').on(t.claimId) })
);

export const paperOriginalGuides = claims.table('paper_original_guides', {
  id: uuid('id').defaultRandom().primaryKey(),
  s3Key: varchar('s3_key', { length: 300 }).notNull(),
  fileName: varchar('file_name', { length: 120 }).notNull(),
  /** Who approved it and when, in words. */
  approval: varchar('approval', { length: 300 }).notNull(),
  uploadedBy: uuid('uploaded_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: at('created_at').notNull().defaultNow(),
  withdrawnAt: at('withdrawn_at'),
  withdrawnBy: uuid('withdrawn_by').references(() => users.id, {
    onDelete: 'set null',
  }),
});
export type PaperOriginalGuide = typeof paperOriginalGuides.$inferSelect;
