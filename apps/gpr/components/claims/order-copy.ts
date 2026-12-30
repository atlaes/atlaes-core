/**
 * "Confirm your order" (handover v1.2 ch. 03). The button wording is
 * required by law for an order with costs: do not reword it. The fee lines
 * are the ones shown before the claim starts (app/claims/new).
 */

/**
 * WORDING NOT YET APPROVED BY THE CLIENT. The Service Terms tick; the link
 * stands between the two parts. The version is stored with the order: give
 * it a new id with every change of the text.
 */
export const SERVICE_TERMS_TICK = {
  version: '2026-12-30-draft',
  before: 'I accept the ',
  link: 'Service Terms',
  after:
    ' and authorise ATLAES GmbH to place my signature on the power of attorney, the payment declaration and, if my case needs it, the Reply to Refund of Contributions. The payment declaration concerns the transfer from the pension office to the escrow account; I authorise the payment out of escrow separately, later.',
};

/**
 * WORDING NOT YET APPROVED BY THE CLIENT for this step. The sentence of the
 * website (content/articles/brexit.ts). The version is stored with the
 * order: give it a new id with every change of the text.
 */
export const PENSION_CONSEQUENCES = {
  version: '2026-12-30-draft',
  text: 'A German pension refund covers the entire refundable balance in your account and dissolves the German insurance relationship — all or nothing, never a partial payout.',
};

/** Sent with the order: the wording this client saw. */
export const ORDER_TEXT_VERSIONS = {
  termsTextVersion: SERVICE_TERMS_TICK.version,
  consequencesTextVersion: PENSION_CONSEQUENCES.version,
};

export const ORDER_COPY = {
  title: 'Confirm your order',
  description:
    'Please check what you are ordering. With your order your online application is complete.',
  fee: [
    'Service fee: 9.75%, success-based — no refund, no fee',
    'Maximum fee: €2,500, even for large refunds',
    'No upfront payments — fee is deducted after your refund is paid',
  ],
  deregistration: 'Deregistration service requested (+€50)',
  earlyStart: 'Start work before the 14-day withdrawal period ends (optional)',
  button: 'Order refund service with obligation to pay',
  placing: 'Placing your order...',
};

export interface OrderTicks {
  accuracy: boolean;
  authorization: boolean;
  terms: boolean;
}

/** The optional early start never decides whether the order can be placed. */
export const canOrder = (t: OrderTicks, orderFirst: boolean): boolean =>
  t.accuracy && t.authorization && (!orderFirst || t.terms);
