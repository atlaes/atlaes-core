import apiClient from './api';

// Backend routes/manual-applications-admin.ts.

export type ManualOutcome = 'by_hand' | 'ordinary_form' | 'taken_back';

export interface ManualApplication {
  /** False: the V0901 is the form for this client. */
  needed: boolean;
  state: 'open' | 'by_hand' | 'ordinary_form' | 'off';
  /** Release and pack are stopped right now. */
  held: boolean;
  route: string;
  survivor: boolean;
  /** Why nothing can be recorded now, or null. */
  locked: string | null;
  /** Only for "the V0901 is right": why it cannot be taken back, or null. */
  takeBack: { locked: string | null } | null;
  /** What staff have to check on the recorded form. */
  warning: string | null;
  record: {
    outcome: ManualOutcome;
    formName: string | null;
    reason: string;
    fileName: string | null;
    at: string;
    by: string | null;
    /** False: the claim's details or the route changed since. */
    counts: boolean;
  } | null;
}

const path = (claimId: string) =>
  `/api/admin/manual-applications/claims/${claimId}`;

export async function getManualApplication(
  claimId: string
): Promise<ManualApplication> {
  const { data } = await apiClient.get(path(claimId));
  return data.application;
}

export async function recordManualApplication(
  claimId: string,
  input: {
    outcome: ManualOutcome;
    reason: string;
    formName?: string;
    file?: File | null;
  }
): Promise<ManualApplication> {
  const form = new FormData();
  form.append('outcome', input.outcome);
  form.append('reason', input.reason);
  if (input.outcome === 'by_hand') {
    form.append('formName', input.formName ?? '');
    if (input.file) form.append('file', input.file);
  }
  const { data } = await apiClient.post(path(claimId), form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.application;
}
