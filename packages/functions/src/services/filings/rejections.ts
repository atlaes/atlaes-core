/**
 * Which rejection is about which application, and which of them a new
 * application may not go around because of an objection.
 */

import type { DrvRejectionRow } from '../../drizzle/schema/drv-rejections';
import type { IsoDate } from '../payout-flow/deadlines';
import type { Disposition } from '../../utils/rejections';

/**
 * What the rejection says about an objection, when that keeps the
 * application from being filed again, and why. The only list of it: a state
 * taken out here stops nothing any more. Whether "under review" stops it is
 * a question to the client; until then it does.
 */
export const BLOCKING_OBJECTIONS: Partial<Record<Disposition, string>> = {
  objection_submitted: 'An objection is pending: wait for its outcome',
  under_review:
    'Whether to object is still under review: decide that in the rejection first',
};

/**
 * MERGE SEAM, lane X7 (objections), which knows the outcome: for
 * 'objection_submitted' answer null once
 * `(await objectionOf(r.id, exec))?.state === 'resolved'`
 * (services/objections/state.ts), the rule of its `hasPendingObjection`,
 * which does not count 'under_review'. Until then a filed objection counts
 * as pending for good.
 */
export async function blockingObjection(
  r: DrvRejectionRow,
  _exec: any
): Promise<string | null> {
  return (r.disposition && BLOCKING_OBJECTIONS[r.disposition]) || null;
}

/**
 * The number of the application a rejection is about: the one whose date it
 * names; else, since dates get corrected, the last one before its decision.
 */
export function filingOf(
  r: Pick<DrvRejectionRow, 'filedOn' | 'decisionDate'>,
  filings: { number: number; filedOn: IsoDate }[]
): number {
  const named = filings.filter((f) => f.filedOn === r.filedOn).at(-1);
  const before = filings
    .filter((f) => !!r.decisionDate && f.filedOn < r.decisionDate)
    .at(-1);
  return (named ?? before ?? filings[0])?.number ?? 1;
}
