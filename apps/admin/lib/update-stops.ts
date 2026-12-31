/** Why the routine client updates of a claim stopped, for staff. */
const STOPS: Record<string, string> = {
  office_rejection: 'the pension office rejected the application',
  decision: 'the refund decision arrived',
  funds: 'the refund arrived',
  payout_invitation: 'the client was invited to the payout',
  rejected: 'the claim was closed',
  completed: 'the claim is completed',
  client_stopped: 'the client stopped the claim',
  withdrawal: 'the client withdrew the order',
};

export const stopText = (reason: string | null): string =>
  reason ? `: ${STOPS[reason] ?? reason.replace(/_/g, ' ')}` : '';
