/**
 * What staff read about the review invitation of a claim. Tested in
 * packages/functions/src/services/payout-emails/review-invitation-rules.test.ts,
 * so import types only.
 */
import type { ReviewInvitationView } from './after-payout-api';

const DESTINATIONS = { google: 'Google', provenexpert: 'ProvenExpert' };

/** "Invitation sent" is said for a mail that really went out, only. */
export function reviewInvitationText(
  v: ReviewInvitationView,
  date: (iso: string, time?: boolean) => string
): string {
  const where = v.destination ? ` (${DESTINATIONS[v.destination]})` : '';
  if (v.state === 'sent')
    return v.sentAt
      ? `Invitation sent ${date(v.sentAt, true)}${where}`
      : 'Invitation sent earlier';
  if (v.state === 'sending')
    return 'Not certain whether the invitation went out. It is not sent again.';
  const failed =
    v.state === 'failed' ? 'The last attempt to send it failed. ' : '';
  switch (v.block) {
    case 'off':
      return `${failed}Not sent: review invitations are switched off`;
    case 'opted_out':
      return `${failed}Not sent: the client wants no review requests`;
    case 'privacy':
      return `${failed}Not sent: the client asked for deletion or withdrew a consent`;
    case 'thanked':
      return `${failed}Not sent: the client was thanked for the confirmation without a review request`;
    case 'ended':
      return `${failed}Not sent: the claim is rejected or withdrawn`;
    case 'dispute':
      return `${failed}Not now: the client’s report on the decision is open`;
    case 'payment_problem':
      return `${failed}Not now: the payout is on hold or a payment problem is open`;
    case 'contact_paused':
      return `${failed}Not now: contact with the client is paused`;
    case 'before_start':
      return `${failed}Not sent: this payout is from before the start date`;
    case 'not_due':
      return v.dueOn
        ? `${failed}Planned for ${date(v.dueOn)}`
        : `${failed}Sent once the client confirms the receipt or the payout completes`;
    default:
      return `${failed}Goes out with the next run`;
  }
}
