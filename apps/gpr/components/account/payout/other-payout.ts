import type { PayoutState } from '@/lib/payout-api';

type State = Pick<PayoutState, 'claimId' | 'choose' | 'otherPayout'>;

/** The second open payout to tell the client about; not where they choose. */
export const openOtherPayout = (state: State | undefined) =>
  !state?.choose && state?.otherPayout?.open ? state.otherPayout : null;

/**
 * The claim to stay on in this tab. The server decided which one is shown
 * and would decide again at the next load: after signing, for the other one.
 */
export const claimToKeep = (
  state: State | undefined,
  /** The claim the client already looks at (`usePayoutClaim`). */
  looked: string | null
): string | null =>
  !looked && !state?.choose && state?.otherPayout ? state.claimId : null;
