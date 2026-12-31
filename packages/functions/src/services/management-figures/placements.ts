/**
 * Where an order of the pipeline stands, by the place of its claim in the
 * Claims list. The management dashboard groups the open cases by the same
 * place (services/management), so "future eligibility" is the same set of
 * cases on both parts of the page.
 */

import {
  sentAgain,
  type ClaimFacts,
  type Placement,
} from '../claims-list/rule';
import { claimsByPosting } from '../management';
import type { IsoDate } from '../payout-flow/deadlines';

/** `rejected`: by the pension office, and no new application is planned. */
export type OrderPlace = 'active' | 'future' | 'rejected';

export interface PlacedOrder {
  place: OrderPlace;
  /** `future`: the day it can first be filed. */
  from: IsoDate | null;
}

/** null: closed. */
export function orderPlace(
  p: Pick<Placement, 'view'>,
  f: ClaimFacts
): PlacedOrder | null {
  const rejection = f.rejection?.state === 'recorded' ? f.rejection : null;
  switch (p.view) {
    case 'closed':
      return null;
    case 'eligibility':
      return { place: 'future', from: rejection?.resubmitFrom ?? f.fileFrom };
    // Filed again, with the firm again, or paid: the views before this one.
    case 'office':
      return {
        place: rejection && !sentAgain(f, rejection) ? 'rejected' : 'active',
        from: null,
      };
    default:
      return { place: 'active', from: null };
  }
}

export async function placedOrders(
  today: IsoDate
): Promise<Map<string, PlacedOrder>> {
  const out = new Map<string, PlacedOrder>();
  for (const c of await claimsByPosting(today)) {
    const place =
      c.facts.caseType === 'drv_refund' ? orderPlace(c, c.facts) : null;
    if (place) out.set(c.id, place);
  }
  return out;
}
