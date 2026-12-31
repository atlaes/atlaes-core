import { timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';

/**
 * Intake checks of a GPR claim (migration 0118, services/intake-checks.ts).
 * No row: the claim was started before the checks existed, and they do not
 * apply to it.
 */
export const intakeChecks = claims.table('intake_checks', {
  claimId: uuid('claim_id')
    .primaryKey()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  /** "Do you pay into the state pension system of …?" */
  localPension: varchar('local_pension', { length: 20 }).$type<
    'no' | 'yes-currently' | 'not-any-more'
  >(),
  /** The country the question was about (ISO 3166-1 alpha-2). */
  localPensionCountry: varchar('local_pension_country', { length: 2 }),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
