/**
 * What staff read when a paid deregistration has no charge (handover v1.2
 * ch. 05 and 07). Pure; tested in
 * packages/functions/src/services/deregistration-charge.db.test.ts.
 */

/** As the server says (services/deregistration-charge.ts). */
export type DeregistrationCharge =
  | 'ok'
  | 'ordered_not_charged'
  | 'done_not_charged'
  | 'absorbed';

export function chargeNotice(
  charge: DeregistrationCharge | undefined
): { tone: 'warn' | 'info'; text: string } | null {
  switch (charge) {
    case 'ordered_not_charged':
      return {
        tone: 'warn',
        text: 'The client ordered the deregistration service, but the €50 is not added. Add the surcharge before the funds are recorded. Check first that it was not charged already.',
      };
    case 'done_not_charged':
      return {
        tone: 'warn',
        text: 'The paid deregistration is done, but the €50 is missing. If the client agreed to it, add the surcharge now: after the funds are recorded it can no longer be added.',
      };
    case 'absorbed':
      return {
        tone: 'info',
        text: 'The deregistration was not charged before the funds were recorded. ATLAES absorbs the €50. Nothing to do: do not delay the payment, change the signed instruction or send a separate invoice.',
      };
    default:
      return null;
  }
}
