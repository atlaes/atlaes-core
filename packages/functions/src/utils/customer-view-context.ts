import { AsyncLocalStorage } from 'node:async_hooks';
import { eq, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

/**
 * Set while a request of "View as customer" is served (handover v1.2 ch. 02):
 * a staff member reads one claim the way its client sees it. While it is set
 *  - `db` (utils/db.ts) uses a connection on which PostgreSQL refuses writes;
 *  - the client's lookups find this claim only (`onlyViewedClaim`).
 * A read route that also records something about the client has to skip that
 * (`if (currentCustomerView()) …`); otherwise it fails in the view.
 */
export interface CustomerViewContext {
  claimId: string;
  viewerId: string;
}

/** The answer for a file with the full account number (see the gate). */
export const BANK_DETAILS_ONLY = {
  error:
    'This file shows the full account number. Open it from the payout in the admin app with "Show bank details".',
  code: 'staff_view_bank_details',
} as const;

const storage = new AsyncLocalStorage<CustomerViewContext>();

export const withCustomerView = <T>(
  view: CustomerViewContext,
  fn: () => T
): T => storage.run(view, fn);

export const currentCustomerView = (): CustomerViewContext | undefined =>
  storage.getStore();

/** Extra condition for a client's own claims; none outside the view. */
export function onlyViewedClaim(claimId: PgColumn): SQL | undefined {
  const view = currentCustomerView();
  return view ? eq(claimId, view.claimId) : undefined;
}
