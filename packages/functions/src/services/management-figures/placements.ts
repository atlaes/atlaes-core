/**
 * Where an order of the pipeline stands, by the place of its claim in the
 * Claims list. The management dashboard groups the open cases by the same
 * place (services/management), so "future eligibility" is the same set of
 * cases on both parts of the page.
 */

import {
  placeClaim,
  sentAgain,
  type ClaimFacts,
  type Placement,
} from '../claims-list/rule';
import { placedClaims } from '../claims-list';
import { postedOf } from '../document-signing/pack-current';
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
  const refunds = (await placedClaims(today)).filter(
    (c) => c.facts.caseType === 'drv_refund'
  );
  // The posted rule of the platform, as on the dashboard: a date recorded by
  // staff counts, not against the firm's "not posted".
  const withFirm = refunds.filter(
    ({ facts: f }) =>
      f.route === 'law_firm' && !f.ended && (f.postedOn || f.stopped)
  );
  const posted = await postedOf(withFirm);
  const checked = new Set(withFirm.map((c) => c.id));
  const out = new Map<string, PlacedOrder>();
  for (const c of refunds) {
    let { facts } = c;
    let view = c.view;
    if (checked.has(c.id) && posted.has(c.id) !== !!facts.postedOn) {
      facts = posted.has(c.id)
        ? { ...facts, sentUndated: true }
        : { ...facts, postedOn: null };
      view = placeClaim(facts).view;
    }
    const place = orderPlace({ view }, facts);
    if (place) out.set(c.id, place);
  }
  return out;
}
