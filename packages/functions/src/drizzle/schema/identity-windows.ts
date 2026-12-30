import {
  boolean,
  date,
  jsonb,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { IdentityChanges } from '../../utils/identity-window-rules';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * The identity step of an order (migration 0097): one row per claim, written
 * with the order. A claim without a row was ordered before that and keeps
 * the step as it was. Read and written through services/identity-window.
 */
export const identityWindows = claims.table('identity_windows', {
  claimId: uuid('claim_id')
    .primaryKey()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  /** The step was still closed at the order, or at a new filing date. */
  waited: boolean('waited').notNull().default(false),
  /** "It's time to prepare …" went out, and the filing date it named. */
  invitedAt: timestamp('invited_at', { withTimezone: true }),
  invitedFileFrom: date('invited_file_from', { mode: 'string' }),
  /** "Has anything changed?", and the filing date at that time. */
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  answeredFileFrom: date('answered_file_from', { mode: 'string' }),
  /** Wording the client saw. */
  answersVersion: varchar('answers_version', { length: 40 }),
  /** What the client reported; NULL: nothing changed. */
  changes: jsonb('changes').$type<IdentityChanges>(),
  /** Staff checked the reported change. */
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  checkedBy: uuid('checked_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  checkNote: text('check_note'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type IdentityWindow = typeof identityWindows.$inferSelect;
