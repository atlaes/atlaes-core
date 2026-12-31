import { decimal, index, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { claims, claimsTable } from './claims';
import { users } from './shared';

/**
 * What a manager expects a refund to be, for the pipeline figures only
 * (migration 0156, handover v1.2 ch. 12). Append-only: the last row of a
 * claim counts, and one without an amount takes the staff value back. It is
 * never shown to the client and changes no fee, decision or payout. Written
 * through services/management-figures/estimates.ts only.
 */
export const refundEstimates = claims.table(
  'refund_estimates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    /** The whole gross refund of the case, not only what is outstanding. */
    amountEur: decimal('amount_eur', { precision: 12, scale: 2 }),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    claimIdx: index('refund_estimates_claim_idx').on(t.claimId, t.createdAt),
  })
);
