import { timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { shared, users } from './shared';

/**
 * Home of the staff admin, one row per person (migration 0072). No row:
 * Home opens on My Work and nothing counts as new. Written through
 * services/staff-tasks/home-state.ts only.
 */
export const staffHomeState = shared.table('staff_home_state', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  // my_work | team | management (CHECK constraint)
  landingTab: varchar('landing_tab', { length: 20 })
    .notNull()
    .default('my_work'),
  // The last time Home was opened, or looked at again.
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  // End of the visit before the current one: "new" is what came after it.
  previousVisitAt: timestamp('previous_visit_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
