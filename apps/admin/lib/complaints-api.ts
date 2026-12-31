import apiClient from './api';
import type { TaskPerson } from './staff-tasks-api';
import type {
  ComplaintChannel,
  ComplaintDecision,
  ProofKind,
} from './complaint-rules';

/** Complaints to the pension office (backend routes/complaints-admin.ts). */

export interface Complaint {
  id: string;
  decision: ComplaintDecision;
  status: 'decided' | 'sent' | 'withdrawn';
  reason: string;
  decidedBy: TaskPerson | null;
  decidedAt: string;
  contacts: ContactChoice[];
  letters: LetterChoice[];
  repeat: boolean;
  proof: {
    kind: ProofKind;
    url: string | null;
    contentUrl: string | null;
    by: TaskPerson | null;
  } | null;
  sent: {
    /** YYYY-MM-DD */
    on: string;
    channel: ComplaintChannel;
    office: string | null;
    officeReference: string | null;
    recordedBy: TaskPerson | null;
  } | null;
  call: { taskId: string; dueDate: string; owner: TaskPerson | null } | null;
  /** Given up or ended by itself. */
  callEnded: { at: string; by: TaskPerson | null; reason: string } | null;
  returned: {
    at: string;
    by: TaskPerson | null;
    outcome: string | null;
  } | null;
  replyOn: string | null;
  withdrawn: { at: string; by: TaskPerson | null; reason: string } | null;
}

export interface ContactChoice {
  id: string;
  date: string;
  outcome: string;
}
export interface LetterChoice {
  id: string;
  fileName: string;
}

export interface ClaimComplaints {
  claimId: string;
  /** Newest decision first. */
  complaints: Complaint[];
  decisionDue: boolean;
  /** Why no new decision can be made now. */
  closedBecause: string | null;
  reviewDue: string | null;
  callDays: number;
  /** The last day for the call without a manager. */
  lastCallDay: string;
  office: string | null;
  choices: { contacts: ContactChoice[]; letters: LetterChoice[] };
  allowed: { decide: boolean; record: boolean };
}

const BASE = '/admin/complaints';

export const getClaimComplaints = async (
  claimId: string
): Promise<ClaimComplaints> =>
  (await apiClient.get(`${BASE}/claims/${claimId}`)).data;

export const decideComplaint = (
  claimId: string,
  body: {
    decision: ComplaintDecision;
    reason: string;
    contactIds: string[];
    letterIds: string[];
    /** The newest decision on the screen. */
    after: string | null;
  }
) => apiClient.post(`${BASE}/claims/${claimId}/decision`, body);

export function uploadProof(
  id: string,
  kind: ProofKind,
  file: File,
  content: File | null
) {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', file);
  if (content) form.append('content', content);
  return apiClient.post(`${BASE}/${id}/proof`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
}

export const recordSent = (
  id: string,
  body: {
    sentOn: string;
    channel: ComplaintChannel;
    officeReference: string | null;
    callOn: string | null;
    callReason: string | null;
  }
) => apiClient.post(`${BASE}/${id}/sent`, body);

export const withdrawComplaint = (id: string, reason: string) =>
  apiClient.post(`${BASE}/${id}/withdraw`, { reason });
