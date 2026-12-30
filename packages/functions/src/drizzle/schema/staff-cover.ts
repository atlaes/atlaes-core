import { sql } from 'drizzle-orm';
import { date, index, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { shared, users } from './shared';

/**
 * Absence and cover (migration 0073, handover v1.2 ch. 02 and 04). Who a
 * task is shown to is worked out from these on every read
 * (utils/staff-cover.ts); a task's owner_id is never changed by cover.
 */

/** Who usually covers for this person. */
export const staffSubstitutes = shared.table('staff_substitutes', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  substituteId: uuid('substitute_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const staffAbsences = shared.table(
  'staff_absences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // For this absence only; null = the usual substitute.
    substituteId: uuid('substitute_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    // 'all' = away; 'calls' = a manager had the calls covered.
    scope: varchar('scope', { length: 10 }).notNull().default('all'),
    // Berlin calendar dates, both included.
    startsOn: date('starts_on').notNull(),
    // Null for 'calls' only: until a manager ends it.
    endsOn: date('ends_on'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedBy: uuid('ended_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Ended or cancelled by a manager; counts at once.
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => ({
    openIdx: index('staff_absences_open_idx')
      .on(t.userId)
      .where(sql`${t.endedAt} is null`),
  })
);

export type StaffAbsenceRow = typeof staffAbsences.$inferSelect;
