import apiClient from './api';
import type { AssignmentView } from './assignment-rules';

// Client for /api/admin/payout/claims/:id/releases/:releaseId/assignment:
// a payment that was booked to the wrong case.

const base = (claimId: string, releaseId: string) =>
  `/admin/payout/claims/${claimId}/releases/${releaseId}/assignment`;

export const assignmentKey = (claimId: string, releaseId: string) => [
  'payout-assignment',
  claimId,
  releaseId,
];

export async function getAssignment(
  claimId: string,
  releaseId: string
): Promise<AssignmentView> {
  const { data } = await apiClient.get(base(claimId, releaseId));
  return data.assignment;
}

export async function stopAssignment(
  claimId: string,
  releaseId: string,
  input: { reason: string; uncertain: boolean }
) {
  await apiClient.post(`${base(claimId, releaseId)}/stop`, input);
}

export async function resumeAssignment(
  claimId: string,
  releaseId: string,
  reason: string
) {
  await apiClient.post(`${base(claimId, releaseId)}/resume`, { reason });
}

/** All of a payout that was sent came back: take it off the case. */
export async function moneyBackAssignment(
  claimId: string,
  releaseId: string,
  input: { reason: string; nothingSent: boolean }
) {
  await apiClient.post(`${base(claimId, releaseId)}/money-back`, input);
}

export async function undoAssignment(
  claimId: string,
  releaseId: string,
  input: { reason: string; evidence: string; nothingSent: boolean }
): Promise<{ clientTold: boolean; invoiceErrors: string[] }> {
  const { data } = await apiClient.post(
    `${base(claimId, releaseId)}/undo`,
    input
  );
  return data;
}
