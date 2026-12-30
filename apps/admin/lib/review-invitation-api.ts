import apiClient from './api';

// Client for /admin/payout/claims/:id/review-invitation (handover ch. 09).

export interface ReviewInvitationView {
  state: 'sent' | 'sending' | 'failed' | 'due' | 'none';
  sentAt: string | null;
  destination: 'google' | 'provenexpert' | null;
  block:
    | 'off'
    | 'opted_out'
    | 'ended'
    | 'dispute'
    | 'payment_problem'
    | 'contact_paused'
    | 'not_due'
    | 'before_start'
    | null;
  dueOn: string | null;
  optOut: { note: string; at: string } | null;
}

export async function getReviewInvitation(
  claimId: string
): Promise<ReviewInvitationView | null> {
  const { data } = await apiClient.get(
    `/admin/payout/claims/${claimId}/review-invitation`
  );
  return data.invitation;
}

export async function setReviewOptOut(
  claimId: string,
  input: { optedOut: boolean; note: string }
) {
  await apiClient.put(`/admin/payout/claims/${claimId}/review-opt-out`, input);
}
