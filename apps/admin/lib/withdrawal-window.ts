/**
 * What staff read about the 14-day window of a withdrawal. Tested in
 * packages/functions/src/services/withdrawal-old-mandate.db.test.ts, so
 * import types only.
 */
import type { ClaimWithdrawal } from './admin-api';

export function withdrawalWindowText(
  w: Pick<ClaimWithdrawal, 'days' | 'withinWindow' | 'oldMandate'>
): string {
  if (w.oldMandate)
    return 'The client came with a mandate from before the platform. Check its date and the 14-day window by hand.';
  return w.days === null
    ? 'The contract date is unknown; check the 14-day window by hand.'
    : `${w.days} days after the contract, ${w.withinWindow ? 'within' : 'outside'} the 14-day window.`;
}
