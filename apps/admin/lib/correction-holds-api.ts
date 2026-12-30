import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';

/** Hold of a released case (backend routes/correction-holds-admin.ts). */
export type FirmAnswer = 'not_posted' | 'posted';

export interface CorrectionHold {
  id: string;
  cause: 'correction' | 'stopped';
  reason: string;
  filingState: 'released' | 'downloaded' | 'posted';
  downloadedVersion: number | null;
  openedBy: TaskPerson | null;
  openedAt: string;
  firmAnswer: FirmAnswer | null;
  copiesSetAside: boolean;
  postedVersion: number | null;
  firmAnswerNote: string | null;
  firmAnsweredBy: TaskPerson | null;
  firmAnsweredAt: string | null;
  /** Who recorded "posted" last, also after it was taken back. */
  postedRecorded: { by: TaskPerson | null; at: string } | null;
  endKind: 'resumed' | 'settled' | 'route_changed' | null;
  endNote: string | null;
  endedBy: TaskPerson | null;
  endedAt: string | null;
}

export interface CorrectionHoldState {
  claimId: string;
  open: CorrectionHold | null;
  history: CorrectionHold[];
  posted: boolean;
  resumeBlock: string | null;
  allowed: {
    open: boolean;
    answer: boolean;
    changeAnswer: boolean;
    resume: boolean;
    settle: boolean;
  };
}

const url = (claimId: string) => `/admin/correction-holds/claims/${claimId}`;

export async function getCorrectionHold(
  claimId: string
): Promise<CorrectionHoldState> {
  const { data } = await apiClient.get(url(claimId));
  return data.correctionHold;
}

export async function saveCorrectionHold(
  claimId: string,
  path: 'open' | 'answer' | 'resume' | 'settle',
  body: Record<string, unknown>
): Promise<CorrectionHoldState> {
  const { data } = await apiClient.post(`${url(claimId)}/${path}`, body);
  return data.correctionHold;
}
