/** What the queue refuses. The portal shows its own German texts for them. */

/** Mark paid on a case ATLAES has put on payout hold (route: 409). */
export class PayoutOnHoldError extends Error {
  constructor(
    /** German, for the law firm; null = not looked up. */
    readonly firmReason: string | null = null
  ) {
    super(
      'This case is on hold at ATLAES. Do not transfer; if the transfer already went out, contact ATLAES.'
    );
    this.name = 'PayoutOnHoldError';
  }
}

/** A queue action the current state does not allow (route: 409). */
export class PayoutQueueError extends Error {
  constructor(
    message: string,
    readonly code: 'over_limit' | 'conflict' = 'conflict',
    /** over_limit: by how much. */
    readonly overBy = 0
  ) {
    super(message);
    this.name = 'PayoutQueueError';
  }
}

/** The right to the transfers was taken away since the request began (403). */
export class PayoutRightError extends Error {
  constructor() {
    super('You do not have access to this area');
    this.name = 'PayoutRightError';
  }
}

/** The portal shows its own German text for it (apps/admin portal/errors). */
export const TRANSFER_CHANGED =
  'This transfer has changed since you opened the page. Check the amount in the refreshed queue before you record it.';

/** Settings hold another account than the queued one; portal text as above. */
export const ACCOUNT_CHANGED =
  'The account of this transfer was changed after it was queued. Check the new account and confirm it before you record the transfer.';
