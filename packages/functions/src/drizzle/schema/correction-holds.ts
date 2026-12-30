import {
  boolean,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './shared';
import { claims, claimsTable } from './claims';

export type HoldFilingState = 'released' | 'downloaded' | 'posted';
export type FirmAnswer = 'not_posted' | 'posted';
export type HoldCause =
  /** Set by staff, or with a correction of the client's data. */
  | 'correction'
  /** Stopped for another reason after the firm downloaded the pack. */
  | 'stopped';
export type HoldEnd =
  /** The firm may download a new pack and file. */
  | 'resumed'
  /** The application was posted; a manager recorded what was done. */
  | 'settled'
  /** Not posted; the case left the law-firm route. */
  | 'route_changed';

const by = (name: string) =>
  uuid(name).references(() => users.id, { onDelete: 'set null' });

/**
 * Holds of a released case for a correction (migration 0101, launch
 * handover ch. 03). At most one open row per claim. Written through
 * services/correction-holds.ts only.
 */
export const correctionHolds = claims.table(
  'correction_holds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    cause: varchar('cause', { length: 20 })
      .notNull()
      .default('correction')
      .$type<HoldCause>(),
    reason: text('reason').notNull(),
    // Where the case stood when the hold was set.
    filingState: varchar('filing_state', { length: 20 })
      .notNull()
      .$type<HoldFilingState>(),
    // The last pack version the firm had then; null: it never had one.
    downloadedVersion: integer('downloaded_version'),
    openedBy: by('opened_by'),
    openedAt: timestamp('opened_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // What the firm told ATLAES; earlier answers are in the audit log.
    firmAnswer: varchar('firm_answer', { length: 20 }).$type<FirmAnswer>(),
    copiesSetAside: boolean('copies_set_aside').notNull().default(false),
    postedVersion: integer('posted_version'),
    firmAnswerNote: text('firm_answer_note'),
    firmAnsweredBy: by('firm_answered_by'),
    firmAnsweredAt: timestamp('firm_answered_at', { withTimezone: true }),
    endKind: varchar('end_kind', { length: 20 }).$type<HoldEnd>(),
    endNote: text('end_note'),
    endedBy: by('ended_by'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    openUq: uniqueIndex('correction_holds_open_uq')
      .on(t.claimId)
      .where(sql`${t.endedAt} is null`),
    claimIdx: index('correction_holds_claim_idx').on(t.claimId, t.openedAt),
  })
);

export type CorrectionHoldRow = typeof correctionHolds.$inferSelect;
