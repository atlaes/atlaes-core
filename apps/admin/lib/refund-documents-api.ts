import apiClient from './api';

// Client for /api/admin/payout/outstanding: one side of an approved GPR
// refund (Bescheid or payment) is there without the other. Staff only.

export interface RefundFollowUp {
  id: string;
  action: string | null;
  owner: string | null;
  nextFollowUpOn: string | null;
  by: string | null;
  at: string;
}

export interface OutstandingRefund {
  key: string;
  /** What is missing; 'reconcile' = both are there and do not match. */
  kind: 'decision' | 'payment' | 'reconcile';
  phase: 'waiting' | 'due' | 'escalated' | 'reconcile';
  claimId: string;
  client: string;
  reference: string;
  receivedOn: string;
  amountEur: number | null;
  otherAmountEur: number | null;
  /** The amounts agree now, but a manager has to match them: why. */
  managerReason?: string | null;
  /** A newer decision ended the match: a manager matches it again. */
  rematch?: string | null;
  workingDay: number;
  alertOn: string;
  escalateOn: string;
  owner: string | null;
  unverifiedUpload: boolean;
  /** A newer decision than the published one waits for its check. */
  uncheckedNewer?: boolean;
  lastFollowUp: RefundFollowUp | null;
  nextFollowUpOn: string | null;
  dueToday: boolean;
  history: RefundFollowUp[];
}

export const OUTSTANDING_KEY = ['admin-outstanding-refunds'];
export const OUTSTANDING_COUNT_KEY = ['admin-outstanding-refunds-count'];

export async function getOutstandingRefunds(): Promise<{
  today: string;
  items: OutstandingRefund[];
}> {
  const { data } = await apiClient.get('/admin/payout/outstanding');
  return { today: data.today, items: data.items };
}

/** Less arrived than the decision pays out, and no task follows the rest. */
export interface PartialPayment {
  claimId: string;
  releaseId: string;
  client: string;
  reference: string;
  payableEur: string;
  receivedEur: string;
  missingEur: string;
  credits: number;
  lastOn: string;
}

export const PARTIAL_KEY = ['admin-partial-payments'];

export async function getPartialPayments(): Promise<PartialPayment[]> {
  const { data } = await apiClient.get('/admin/payout/outstanding/partial');
  return data.items;
}

export async function followUpPartialPayment(p: PartialPayment): Promise<void> {
  await apiClient.post(
    `/admin/payout/outstanding/partial/${p.claimId}/${p.releaseId}/task`,
    {}
  );
}

export async function getOutstandingRefundCount(): Promise<number> {
  const { data } = await apiClient.get('/admin/payout/outstanding/count');
  return data.due;
}

export async function recordRefundFollowUp(
  claimId: string,
  input: {
    key: string;
    action?: string;
    owner?: string;
    nextFollowUpOn?: string;
  }
): Promise<void> {
  await apiClient.post(`/admin/payout/outstanding/${claimId}/follow-up`, input);
}
