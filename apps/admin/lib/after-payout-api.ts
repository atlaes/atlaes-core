import apiClient from './api';

// Client for routes/after-payout-admin.ts (handover ch. 08 and 09).

export interface ReviewInvitationView {
  state: 'sent' | 'sending' | 'failed' | 'due' | 'none';
  sentAt: string | null;
  destination: 'google' | 'provenexpert' | null;
  block:
    | 'off'
    | 'opted_out'
    | 'privacy'
    | 'ended'
    | 'dispute'
    | 'payment_problem'
    | 'contact_paused'
    | 'not_due'
    | 'before_start'
    | 'thanked'
    | null;
  dueOn: string | null;
  /** `byClient`: by the link, so staff cannot take it back. */
  optOut: { note: string; at: string; byClient: boolean } | null;
}

export async function getReviewInvitation(
  claimId: string
): Promise<ReviewInvitationView | null> {
  const { data } = await apiClient.get(
    `/admin/payout/claims/${claimId}/review-invitation`
  );
  return data.invitation;
}

export interface RefundConfirmationVersion {
  id: string;
  version: number;
  status: 'pending' | 'ready' | 'failed' | 'withdrawn';
  error: string | null;
  at: string;
  withdrawnReason: string | null;
  url: string | null;
}

const confirmationPath = (claimId: string, releaseId: string) =>
  `/admin/payout/claims/${claimId}/releases/${releaseId}/refund-confirmation`;

/** The "Vividius Confirmation …" of one payout, newest first (ch. 08). */
export async function getRefundConfirmations(
  claimId: string,
  releaseId: string
): Promise<RefundConfirmationVersion[]> {
  const { data } = await apiClient.get(confirmationPath(claimId, releaseId));
  return data.versions;
}

export async function renewRefundConfirmation(
  claimId: string,
  releaseId: string,
  reason: string | null
) {
  await apiClient.post(confirmationPath(claimId, releaseId), { reason });
}

export async function setReviewOptOut(
  claimId: string,
  input: { optedOut: boolean; note: string }
) {
  await apiClient.put(`/admin/payout/claims/${claimId}/review-opt-out`, input);
}
