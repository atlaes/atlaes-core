import apiClient from './api';
import type { RefilingChange } from './refiling-rules';
import type { TaskPerson } from './staff-tasks-api';

/** A second application after a rejection (backend routes/refilings.ts). */

export interface Filing {
  number: number;
  /** YYYY-MM-DD */
  filedOn: string;
  route: string | null;
  channel: string | null;
  reference: string | null;
  evidenceNote: string | null;
  recordedAt: string | null;
  recordedBy: TaskPerson | null;
}

export interface RefilingView {
  claimId: string;
  filings: Filing[];
  refiling: {
    version: number;
    state: 'preparing' | 'released' | 'filed';
    waitingPeriodEnd: string | null;
    followUpOn: string | null;
    contact: {
      on: string;
      channel: string;
      answers: string;
      changes: RefilingChange;
      declarationRequested: boolean;
      by: TaskPerson | null;
    } | null;
    review: { at: string; by: TaskPerson | null; note: string | null } | null;
    documentIds: string[];
    fullPackReason: string | null;
    contents: string[] | null;
    released: { at: string; by: TaskPerson | null } | null;
    downloadedAt: string | null;
    problems: string[];
  } | null;
  enclosures: {
    id: string;
    name: string;
    role: string;
    addedOn: string | null;
    problem: string | null;
  }[];
  /** Client updates wait for a manager after the last filing. */
  updatesHeld: {
    waitsFor: string | null;
    closes: { decisionDate: string | null; filedOn: string | null }[];
  } | null;
  releaseEnabled: boolean;
  allowed: {
    contact: boolean;
    prepare: boolean;
    /** As a first release; the other steps with the firm need `decide`. */
    release: boolean;
    decide: boolean;
  };
}

const base = (claimId: string) => `/admin/refilings/claims/${claimId}`;

export const getRefilings = async (claimId: string): Promise<RefilingView> =>
  (await apiClient.get(base(claimId))).data;

export type RefilingStepName =
  | 'contact'
  | 'review'
  | 'release'
  | 'take-back'
  | 'posted'
  | 'filing-date'
  | 'resume-updates';

export const sendRefilingStep = (
  claimId: string,
  step: RefilingStepName,
  body: Record<string, unknown>
) => apiClient.post(`${base(claimId)}/${step}`, body);

export const saveEnclosures = (
  claimId: string,
  body: {
    version: number;
    documentIds: string[];
    fullPackReason: string | null;
  }
) => apiClient.put(`${base(claimId)}/enclosures`, body);

/** A refused PDF arrives as a blob: read the message out of it. */
async function pdf(url: string): Promise<Blob> {
  try {
    return (await apiClient.get(url, { responseType: 'blob' })).data;
  } catch (error) {
    const r = (error as { response?: { data?: unknown } }).response;
    if (r?.data instanceof Blob)
      r.data = await r.data
        .text()
        .then((t) => JSON.parse(t) as unknown)
        .catch(() => ({}));
    throw error;
  }
}

function saveAs(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export const downloadRefilingFile = async (claimId: string) =>
  saveAs(await pdf(`${base(claimId)}/file`), 'second-application.pdf');

// ------------------------------------------------------ law firm portal

export interface FirmRefiling {
  claimId: string;
  name: string;
  lawFirmRef: string | null;
  releasedOn: string;
  downloadedAt: string | null;
  contents: string[];
  blocked: boolean;
}

const FIRM = '/law-firm/refilings';

export const getFirmRefilings = async (): Promise<FirmRefiling[]> =>
  (await apiClient.get(FIRM)).data.refilings;

export const downloadFirmRefiling = async (r: FirmRefiling) =>
  saveAs(
    await pdf(`${FIRM}/${r.claimId}/file`),
    `Antragsunterlagen ${r.lawFirmRef ?? r.name}.pdf`
  );

export const recordFirmRefilingPosted = (claimId: string, date: string) =>
  apiClient.post(`${FIRM}/${claimId}/posted`, { date });
