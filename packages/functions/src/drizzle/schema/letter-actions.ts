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
import type {
  LetterActionKind,
  LetterActionStatus,
  LetterLinkRole,
} from '../../utils/letter-actions';
import { claims, claimsTable } from './claims';
import { clientContactLog } from './client-updates';
import { clientRequests } from './client-requests';
import { lawFirmLetters } from './law-firm-letters';
import { users } from './shared';

const at = (name: string) => timestamp(name, { withTimezone: true });
const by = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * What follows from a DRV letter (migration 0115, handover v1.2 ch. 05).
 * Written through services/letter-actions only. Owner and internal date are
 * those of its staff task (`letter_action:<id>`).
 */
export const letterActions = claims.table(
  'letter_actions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    letterId: uuid('letter_id')
      .notNull()
      .references(() => lawFirmLetters.id, { onDelete: 'cascade' }),
    /** The claim of the letter; moves with it. */
    claimId: uuid('claim_id').references(() => claimsTable.id, {
      onDelete: 'cascade',
    }),
    kind: varchar('kind', { length: 30 }).notNull().$type<LetterActionKind>(),
    /** Only required actions keep the letter open. */
    required: boolean('required').notNull().default(true),
    title: varchar('title', { length: 160 }).notNull(),
    /** Whom it is about; see REQUEST_PERSONS. */
    person: varchar('person', { length: 20 }),
    period: varchar('period', { length: 120 }),
    instructions: text('instructions'),
    /** As first set by the office. A reminder keeps its own date (links). */
    officeDeadline: date('office_deadline'),
    status: varchar('status', { length: 12 })
      .notNull()
      .default('open')
      .$type<LetterActionStatus>(),
    /** What was done, or why nothing has to be done. */
    outcome: text('outcome'),
    /** Proof: what was sent when, a tracking number. */
    evidence: text('evidence'),
    /** Settled with this request to the client. */
    clientRequestId: uuid('client_request_id').references(
      () => clientRequests.id,
      { onDelete: 'set null' }
    ),
    /** The transfer in the contact log. */
    contactLogId: uuid('contact_log_id').references(() => clientContactLog.id, {
      onDelete: 'set null',
    }),
    createdBy: by('created_by'),
    createdAt: at('created_at').notNull().defaultNow(),
    settledBy: by('settled_by'),
    settledAt: at('settled_at'),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    letterIdx: index('letter_actions_letter_idx').on(t.letterId, t.createdAt),
    claimIdx: index('letter_actions_claim_idx').on(t.claimId),
    requestUq: uniqueIndex('letter_actions_request_uq').on(t.clientRequestId),
  })
);
export type LetterActionRow = typeof letterActions.$inferSelect;

/** Append-only. */
export const letterActionEvents = claims.table(
  'letter_action_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actionId: uuid('action_id')
      .notNull()
      .references(() => letterActions.id, { onDelete: 'cascade' }),
    event: varchar('event', { length: 20 }).notNull(),
    actorId: by('actor_id'),
    text: text('text'),
    details: jsonb('details').$type<Record<string, unknown>>(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    actionIdx: index('letter_action_events_action_idx').on(
      t.actionId,
      t.createdAt
    ),
  })
);

/** Another letter about the same action: a reminder, or the original. */
export const letterActionLinks = claims.table(
  'letter_action_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actionId: uuid('action_id')
      .notNull()
      .references(() => letterActions.id, { onDelete: 'cascade' }),
    letterId: uuid('letter_id')
      .notNull()
      .references(() => lawFirmLetters.id, { onDelete: 'cascade' }),
    role: varchar('role', { length: 10 }).notNull().$type<LetterLinkRole>(),
    /** The date that letter gives. */
    deadline: date('deadline'),
    note: text('note'),
    createdBy: by('created_by'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => ({
    uq: uniqueIndex('letter_action_links_uq').on(t.actionId, t.letterId),
    letterIdx: index('letter_action_links_letter_idx').on(t.letterId),
  })
);

/** Reviewed, while actions of the letter are still open. */
export const letterReviews = claims.table('letter_reviews', {
  letterId: uuid('letter_id')
    .primaryKey()
    .references(() => lawFirmLetters.id, { onDelete: 'cascade' }),
  reviewedBy: by('reviewed_by'),
  note: text('note').notNull(),
  reviewedAt: at('reviewed_at').notNull().defaultNow(),
});
