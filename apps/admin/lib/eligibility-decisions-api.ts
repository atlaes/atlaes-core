import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Eligibility after the order (backend routes/eligibility-decisions-admin.ts). */
export type EligibilityKind =
  | 'requested'
  | 'eligible'
  | 'eligible_later'
  | 'closed_ineligible'
  | 'closed_office_rejection'
  | 'reopened';
export type EligibilityOutcome = Exclude<
  EligibilityKind,
  'requested' | 'reopened'
>;
export type FilingState = 'not_released' | 'released' | 'downloaded' | 'posted';

export interface EligibilityEntry {
  id: string;
  kind: EligibilityKind;
  reason: string;
  nextAction: string | null;
  /** YYYY-MM-DD */
  earliestFilingDate: string | null;
  by: TaskPerson | null;
  at: string;
}

export interface EligibilityState {
  claimId: string;
  label: string | null;
  waitingUntil: string | null;
  openRequest: EligibilityEntry | null;
  filingState: FilingState;
  entries: EligibilityEntry[];
  allowed: {
    request: boolean;
    decide: boolean;
    closeOfficeRejection: boolean;
    reopen: boolean;
  };
}

const url = (claimId: string) =>
  `/admin/eligibility-decisions/claims/${claimId}`;

export async function getEligibility(
  claimId: string
): Promise<EligibilityState> {
  const { data } = await apiClient.get(url(claimId));
  return data.eligibility;
}

/** `path`: requests, decisions or reopen. */
export async function saveEligibility(
  claimId: string,
  path: 'requests' | 'decisions' | 'reopen',
  body: Record<string, unknown>
): Promise<EligibilityState> {
  const { data } = await apiClient.post(`${url(claimId)}/${path}`, body);
  return data.eligibility;
}
