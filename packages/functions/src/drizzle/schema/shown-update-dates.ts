import { date, uuid } from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';

/**
 * The next-update dates clients saw in their account before only promised
 * dates were shown. Filled once by migration 0103, never written after.
 */
export const shownUpdateDates = claims.table('shown_update_dates', {
  claimId: uuid('claim_id')
    .primaryKey()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  nextUpdateDate: date('next_update_date').notNull(),
});
