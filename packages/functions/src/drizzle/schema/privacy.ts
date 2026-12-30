import {
  date,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { shared, users } from './shared';
import { claimsTable } from './claims';
import { leads } from './leads';
import type { PeriodUnit } from '../../utils/privacy-periods';
import type { Records } from '../../utils/retention-rules';

const at = (name: string) => timestamp(name, { withTimezone: true });
const person = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/** The period of each class when a trial run was prepared. */
export type RuleSnapshot = Record<
  string,
  { amount: number; unit: PeriodUnit; confirmed: boolean }
>;

/**
 * The periods of the privacy rules (migration 0093). No row: the default of
 * utils/privacy-periods.ts, not confirmed.
 */
export const privacyPeriods = shared.table('privacy_periods', {
  key: varchar('key', { length: 40 }).primaryKey(),
  amount: integer('amount').notNull(),
  // Set by the server only; a new amount clears it.
  confirmedAt: at('confirmed_at'),
  confirmedBy: person('confirmed_by'),
  confirmedNote: text('confirmed_note'),
  updatedBy: person('updated_by'),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

/**
 * Privacy requests of one person (migration 0093, handover v1.2 ch. 03).
 * Written through services/privacy/requests.ts only. The owner is the owner
 * of its staff task. Nothing here deletes or sends anything.
 */
export const privacyRequests = shared.table(
  'privacy_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    kind: varchar('kind', { length: 30 }).notNull(),
    status: varchar('status', { length: 30 }).notNull().default('new'),
    // The record it was created from; null for people without one.
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'set null',
    }),
    leadId: uuid('lead_id').references(() => leads.id, {
      onDelete: 'set null',
    }),
    userId: person('user_id'), // the client's account, if there is one
    personName: varchar('person_name', { length: 255 }),
    personEmail: varchar('person_email', { length: 255 }),
    receivedOn: date('received_on').notNull(),
    receivedVia: varchar('received_via', { length: 20 }).notNull(),
    detail: text('detail'),
    identityStatus: varchar('identity_status', { length: 20 })
      .notNull()
      .default('pending'),
    identityNote: text('identity_note'),
    identityCheckedBy: person('identity_checked_by'),
    identityCheckedAt: at('identity_checked_at'),
    responseDueOn: date('response_due_on').notNull(),
    actionTaken: text('action_taken'),
    exceptions: text('exceptions'),
    outstandingWork: text('outstanding_work'),
    completionEvidence: text('completion_evidence'),
    // What was answered, as recorded by staff.
    responseText: text('response_text'),
    responseSentOn: date('response_sent_on'),
    responseChannel: varchar('response_channel', { length: 20 }),
    outcome: varchar('outcome', { length: 30 }),
    deletionAuthorisedAt: at('deletion_authorised_at'),
    deletionAuthorisedBy: person('deletion_authorised_by'),
    deletionAuthorisedNote: text('deletion_authorised_note'),
    completedAt: at('completed_at'),
    completedBy: person('completed_by'),
    createdBy: person('created_by'),
    // One record per submitted form.
    requestKey: varchar('request_key', { length: 100 }),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    requestKeyUq: uniqueIndex('privacy_requests_request_key_uq').on(
      t.requestKey
    ),
    claimIdx: index('privacy_requests_claim_idx').on(t.claimId),
    leadIdx: index('privacy_requests_lead_idx').on(t.leadId),
    userIdx: index('privacy_requests_user_idx').on(t.userId),
    statusIdx: index('privacy_requests_status_idx').on(
      t.status,
      t.responseDueOn
    ),
  })
);

/** Append-only history, with the notes and the contact with the person. */
export const privacyRequestEvents = shared.table(
  'privacy_request_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requestId: uuid('request_id')
      .notNull()
      .references(() => privacyRequests.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 40 }).notNull(),
    actorId: person('actor_id'),
    detail: text('detail'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    requestIdx: index('privacy_request_events_request_idx').on(
      t.requestId,
      t.createdAt
    ),
  })
);

/**
 * When a client last signed in (migration 0094). `recorded_since`: the first
 * day on which a missing sign-in means anything.
 */
export const accountSignIns = shared.table('account_sign_ins', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  lastSignInAt: at('last_sign_in_at'),
  // A session that went on without a new sign-in, once a day at most.
  lastSessionAt: at('last_session_at'),
  recordedSince: at('recorded_since').notNull().defaultNow(),
});

/**
 * Actual end of a contract, for retention. The newest entry counts, unless
 * it was withdrawn or the claim does not show it.
 */
export const retentionClosures = shared.table(
  'retention_closures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 30 }).notNull(),
    closedOn: date('closed_on').notNull(),
    evidence: text('evidence').notNull(),
    recordedBy: person('recorded_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    withdrawnAt: at('withdrawn_at'),
    withdrawnBy: person('withdrawn_by'),
    withdrawReason: text('withdraw_reason'),
  },
  (t) => ({
    claimIdx: index('retention_closures_claim_idx').on(t.claimId, t.createdAt),
  })
);

/** Keeps the records of one claim, account or lead out of every batch. */
export const retentionHolds = shared.table(
  'retention_holds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'cascade',
    }),
    userId: uuid('user_id').references(() => users.id, {
      onDelete: 'cascade',
    }),
    leadId: uuid('lead_id').references(() => leads.id, {
      onDelete: 'cascade',
    }),
    // Null: every class.
    class: varchar('class', { length: 40 }),
    kind: varchar('kind', { length: 20 }).notNull(),
    reason: text('reason').notNull(),
    placedBy: person('placed_by'),
    placedAt: at('placed_at').notNull().defaultNow(),
    releasedAt: at('released_at'),
    releasedBy: person('released_by'),
    releaseReason: text('release_reason'),
  },
  (t) => ({
    claimIdx: index('retention_holds_claim_idx').on(t.claimId),
    userIdx: index('retention_holds_user_idx').on(t.userId),
    leadIdx: index('retention_holds_lead_idx').on(t.leadId),
  })
);

/** One trial run: what would be affected on `as_of` under `rules`. */
export const retentionBatches = shared.table(
  'retention_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cadence: varchar('cadence', { length: 10 }).notNull(), // quarterly | annual
    periodKey: varchar('period_key', { length: 10 }).notNull(), // 2027-Q1 | 2027
    trigger: varchar('trigger', { length: 10 }).notNull(), // automatic | manual
    status: varchar('status', { length: 10 }).notNull().default('prepared'),
    asOf: date('as_of').notNull(),
    rules: jsonb('rules').notNull().$type<RuleSnapshot>(),
    preparedBy: person('prepared_by'),
    preparedAt: at('prepared_at').notNull().defaultNow(),
    decidedBy: person('decided_by'),
    decidedAt: at('decided_at'),
    decisionNote: text('decision_note'),
    recheckedAt: at('rechecked_at'),
  },
  (t) => ({
    automaticUq: uniqueIndex('retention_batches_automatic_uq')
      .on(t.cadence, t.periodKey)
      .where(sql`${t.trigger} = 'automatic'`),
  })
);

/** Ids only: names are read from the records while they exist. */
export const retentionBatchItems = shared.table(
  'retention_batch_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => retentionBatches.id, { onDelete: 'cascade' }),
    itemKey: varchar('item_key', { length: 150 }).notNull(),
    class: varchar('class', { length: 40 }).notNull(),
    subjectType: varchar('subject_type', { length: 10 }).notNull(), // claim | user | lead
    subjectId: uuid('subject_id').notNull(),
    clockBasis: varchar('clock_basis', { length: 40 }).notNull(),
    clockOn: date('clock_on'),
    keepUntil: date('keep_until'),
    records: jsonb('records').notNull().$type<Records[]>(),
    state: varchar('state', { length: 10 }).notNull(), // eligible | excluded | set_aside | approved
    reasons: jsonb('reasons').notNull().$type<string[]>(),
    setAsideReason: text('set_aside_reason'),
    setAsideBy: person('set_aside_by'),
    setAsideAt: at('set_aside_at'),
    // Result of the last check of an approved item.
    recheck: jsonb('recheck').$type<{ ok: boolean; reasons: string[] }>(),
  },
  (t) => ({
    keyUq: uniqueIndex('retention_batch_items_key_uq').on(t.batchId, t.itemKey),
  })
);

export type PrivacyPeriodRow = typeof privacyPeriods.$inferSelect;
export type PrivacyRequestRow = typeof privacyRequests.$inferSelect;
export type PrivacyRequestEventRow = typeof privacyRequestEvents.$inferSelect;
export type RetentionClosureRow = typeof retentionClosures.$inferSelect;
export type RetentionHoldRow = typeof retentionHolds.$inferSelect;
export type RetentionBatchRow = typeof retentionBatches.$inferSelect;
export type RetentionBatchItemRow = typeof retentionBatchItems.$inferSelect;
