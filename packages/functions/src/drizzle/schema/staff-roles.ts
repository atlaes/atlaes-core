import { timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { shared, users } from './shared';

/**
 * What an admin user may do (migration 0066). No row = the default role of
 * utils/staff-roles.ts. Read through services/staff-roles.ts only.
 */
export const staffRoles = shared.table('staff_roles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  // manager | case_manager | caller (CHECK constraint)
  role: varchar('role', { length: 20 }).notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
