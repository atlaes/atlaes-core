import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';
import type {
  DeadlineAlert,
  Disposition,
  NextAction,
  RejectionReason,
} from './rejection-rules';

/** Rejections by the pension office (backend routes/rejections-admin.ts). */

export interface RejectionMessage {
  id: string;
  version: number;
  label: string;
  clientStatus: string;
  /** withdrawn: sent, but the entry was wrong; the account says so. */
  status: 'draft' | 'sending' | 'sent' | 'withdrawn';
  /** The sending broke off: a person has to say whether it went out. */
  interrupted: boolean;
  /** The record changed since: read the text and save it again. */
  outdated: boolean;
  /** Another kind of message fits now. */
  otherKind: boolean;
  closesClaim: boolean;
  subject: string;
  body: string;
  accountHeading: string;
  accountBody: string;
  /** YYYY-MM-DD */
  promisedDate: string | null;
  lastError: string | null;
  sentTo: string | null;
  sentAt: string | null;
  sentBy: TaskPerson | null;
}

export interface Rejection {
  id: string;
  version: number;
  state: 'possible' | 'recorded' | 'dismissed';
  claimId: string | null;
  letter: { id: string; fileName: string; receivedOn: string } | null;
  decisionDate: string | null;
  officeReference: string | null;
  filedOn: string | null;
  filingReference: string | null;
  reason: RejectionReason | null;
  reasonNote: string | null;
  nextAction: NextAction | null;
  nextActionNote: string | null;
  owner: TaskPerson | null;
  nextDate: string | null;
  resubmitFrom: string | null;
  neededFromClient: string | null;
  closingApproved: boolean;
  recordedBy: TaskPerson | null;
  recordedAt: string | null;
  dismissedReason: string | null;
  /** The recorded rejection this letter is another copy of. */
  duplicateOf: string | null;
  deadline: {
    alert: DeadlineAlert;
    notificationDate: string | null;
    objectionDeadline: string | null;
    verifiedBy: TaskPerson | null;
    verifiedAt: string | null;
  };
  disposition: {
    value: Disposition;
    reason: string | null;
    by: TaskPerson | null;
    at: string | null;
    filedOn: string | null;
    /** Filed after the verified deadline. */
    late: boolean;
    evidenceUrl: string | null;
  } | null;
  message: {
    fits: string;
    promise: boolean;
    to: string | null;
    /** What the client still has to do; the text has to name it. */
    openRequests: { key: string; text: string; dueDate: string | null }[];
    draft: RejectionMessage | null;
    sent: RejectionMessage[];
  } | null;
}

export interface RejectionPermissions {
  /** Record, enter the deadline, decide on it. */
  decide: boolean;
  /** Write and send the explanation. */
  send: boolean;
}

export interface ClaimRejections {
  claimId: string;
  rejections: Rejection[];
  letters: { id: string; fileName: string; receivedOn: string }[];
  filing: { filedOn: string | null; reference: string | null };
  owners: TaskPerson[];
  allowed: RejectionPermissions;
}

export interface LetterRejection {
  letterId: string;
  claimId: string | null;
  rejection: Rejection | null;
  allowed: RejectionPermissions;
}

const BASE = '/admin/rejections';

export const getClaimRejections = async (
  claimId: string
): Promise<ClaimRejections> =>
  (await apiClient.get(`${BASE}/claims/${claimId}`)).data;

export const getLetterRejection = async (
  letterId: string
): Promise<LetterRejection> =>
  (await apiClient.get(`${BASE}/letters/${letterId}`)).data;

export const recordRejection = (
  letterId: string,
  body: Record<string, unknown>
) => apiClient.post(`${BASE}/letters/${letterId}/record`, body);

export const notARejection = (
  id: string,
  body: { version: number; reason: string }
) => apiClient.post(`${BASE}/${id}/not-a-rejection`, body);

/** Another copy of the decision recorded as `of`. */
export const markDuplicate = (
  id: string,
  body: { version: number; of: string }
) => apiClient.post(`${BASE}/${id}/duplicate`, body);

export const saveDeadline = (
  id: string,
  body: {
    version: number;
    notificationDate: string | null;
    objectionDeadline: string | null;
  }
) => apiClient.put(`${BASE}/${id}/deadline`, body);

/** With a file as multipart, otherwise as JSON. */
export function saveDisposition(
  id: string,
  body: Record<string, string | number>,
  file: File | null
) {
  if (!file) return apiClient.post(`${BASE}/${id}/disposition`, body);
  const form = new FormData();
  for (const [key, value] of Object.entries(body))
    form.append(key, String(value));
  form.append('file', file);
  return apiClient.post(`${BASE}/${id}/disposition`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

export const writeMessage = (id: string, promisedDate: string | null) =>
  apiClient.post(`${BASE}/${id}/message`, { promisedDate });

export const editMessage = (id: string, body: Record<string, unknown>) =>
  apiClient.put(`${BASE}/${id}/message`, body);

export interface SendResult {
  sent: boolean;
  problems: string[];
}
export const sendMessage = async (
  id: string,
  body: {
    version: number;
    expectedTo: string | null;
    /** Keys of the open requests that the text names. */
    namedRequests: string[];
  }
): Promise<SendResult> =>
  (await apiClient.post(`${BASE}/${id}/message/send`, body)).data;

export const settleMessage = async (
  id: string,
  delivered: boolean
): Promise<SendResult> =>
  (await apiClient.post(`${BASE}/${id}/message/delivery`, { delivered })).data;
