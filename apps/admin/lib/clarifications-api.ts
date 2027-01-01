import apiClient from './api';

/** Kontenklärung on the claim page (backend routes/clarifications.ts). */
export type ClarificationState =
  | 'internal_review'
  | 'with_customer'
  | 'response_received'
  | 'ended';
export type ItemStatus = 'open' | 'evidence' | 'answered' | 'accepted';
export type ClarificationScope = 'gaps' | 'full_history';

export type FormAnswer = 'yes' | 'no' | 'unknown';

export interface ClarificationActivity {
  id: string;
  kind: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD */
  from: string;
  to: string | null;
  approximate: boolean;
  country: string;
  institution: string | null;
  address: string | null;
  notes: string | null;
}

export interface ClarificationEvidence {
  id: string;
  documentId: string;
  activityId: string | null;
  fileName: string;
  fileType: string;
  selected: boolean;
  byClient: boolean;
  createdAt: string;
  sent: boolean;
}

interface Item {
  id: string;
  fromDate: string;
  toDate: string;
  page: number | null;
  status: ItemStatus;
  returnReason: string | null;
  germanText: string | null;
  /** Suggested German text; words in brackets are still English. */
  draft: string;
  version: number;
}
export interface ClarificationPeriod extends Item {
  label: string | null;
  answer: 'confirmed' | 'corrected' | 'unsure' | null;
  correctedFrom: string | null;
  correctedTo: string | null;
  comment: string | null;
}
export interface ClarificationInterval extends Item {
  question: string | null;
  evidenceRequest: string | null;
  activities: ClarificationActivity[];
  explanation: string | null;
  noEvidence: boolean;
  noEvidenceAt: string | null;
  evidence: ClarificationEvidence[];
}

export interface Clarification {
  id: string;
  state: ClarificationState;
  scope: ClarificationScope;
  createdAt: string;
  endedAt: string | null;
  endReason: string | null;
  /** Ended with its claim: the letter's action still waits for the end. */
  endedWithClaim: string | null;
  letter: {
    id: string;
    fileName: string;
    fileType: string;
    receivedDate: string;
  } | null;
  officeDeadline: string | null;
  request: {
    id: string;
    state: string;
    dueDate: string | null;
    expectedDate: string | null;
    active: boolean;
  } | null;
  excerptDocumentId: string | null;
  dateOfBirthKnown: boolean;
  periodsRead: { from: string; to: string; page: number; label: string }[];
  periods: ClarificationPeriod[];
  intervals: ClarificationInterval[];
  flags: {
    key: string;
    kind: string;
    intervalId: string | null;
    periodId?: string;
    message: string;
    confirmed: boolean;
  }[];
  form: {
    available: boolean;
    used: boolean;
    questions: { key: string; text: string }[];
    answers: Record<
      string,
      { answer: FormAnswer; details: string | null } | undefined
    >;
    status: ItemStatus;
    version: number;
    parentingToReview: boolean;
    signedVersion: number | null;
    hasSignature: boolean;
    versions: {
      id: string;
      version: number;
      edition: string;
      state: 'waiting' | 'authorised' | 'superseded';
      authorisedAt: string | null;
      supersededAt: string | null;
      supersededReason: string | null;
      documentId: string | null;
    }[];
  };
  responses: {
    id: string;
    version: number;
    germanText: string;
    approvedAt: string;
    approvedBy: string | null;
    forwardedOn: string | null;
    ready: boolean;
  }[];
  events: {
    id: string;
    action: string;
    byClient: boolean;
    by: string | null;
    text: string | null;
    via: string | null;
    at: string;
  }[];
  askDraft: { subject: string; body: string };
}

export interface ClarificationView {
  /** For the Feststellungsbescheid; null without an open Kontenklärung. */
  decision: {
    letters: { id: string; fileName: string; receivedDate: string }[];
    /** Address of the account it goes to. */
    email: string | null;
    draft: { subject: string; body: string };
  } | null;
  /** The client says that a decision is not right; waits for an answer. */
  discrepancies: { id: string; text: string | null; at: string }[];
  claimId: string;
  startable: { actionId: string; letterId: string; title: string }[];
  /** This person may write to clients. */
  mayAsk: boolean;
  clarification: Clarification | null;
}

const url = (claimId: string, path = '') =>
  `/admin/clarifications/claims/${claimId}${path}`;

export async function getClarification(
  claimId: string
): Promise<ClarificationView> {
  const { data } = await apiClient.get(url(claimId));
  return data.state;
}

export interface ChangeResult {
  state: ClarificationView;
  /** Only where an e-mail could be sent. */
  emailed?: boolean;
  emailProblems?: string[];
}

/** Every change answers with the Kontenklärung as it is now. */
export async function changeClarification(
  claimId: string,
  method: 'post' | 'put' | 'delete',
  path: string,
  body?: object | FormData
): Promise<ChangeResult> {
  const { data } = await apiClient.request({
    method,
    url: url(claimId, path),
    data: body ?? {},
    ...(body instanceof FormData
      ? { headers: { 'Content-Type': 'multipart/form-data' } }
      : {}),
  });
  return data;
}

export async function proposeIntervals(
  claimId: string,
  scope: ClarificationScope,
  periods: { from: string; to: string }[]
): Promise<{ from: string; to: string }[]> {
  const { data } = await apiClient.post(url(claimId, '/proposal'), {
    scope,
    periods,
  });
  return data.intervals;
}

export async function clarificationFileUrl(
  claimId: string,
  documentId: string
): Promise<string> {
  const { data } = await apiClient.get(
    url(claimId, `/documents/${documentId}`)
  );
  return data.url;
}
