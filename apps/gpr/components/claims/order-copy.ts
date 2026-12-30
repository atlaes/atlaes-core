/**
 * "Confirm your order" (handover v1.2 ch. 04). The button wording is
 * required by law for an order with costs: do not reword it. The fee lines
 * are the ones shown before the claim starts (app/claims/new).
 */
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
  // As on the website (content/articles/brexit.ts).
  consequences:
    'A German pension refund covers the entire refundable balance in your account and dissolves the German insurance relationship — all or nothing, never a partial payout.',
  // Rendered around the link to the terms.
  acceptBefore: 'I accept the ',
  acceptLink: 'Service Terms',
  acceptAfter:
    ' and authorise ATLAES GmbH to place my signature on the power of attorney, the payment declaration and, if my case needs it, the Reply to Refund of Contributions. The payment declaration concerns the transfer from the pension office to the escrow account; I authorise the payment out of escrow separately, later.',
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
