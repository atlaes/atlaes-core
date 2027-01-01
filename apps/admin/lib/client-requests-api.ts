import apiClient from './api';
import type { PromiseAnswer } from './client-emails-api';

/** Requests to the client (backend routes/client-requests-admin.ts). */
/**
 * 'signature' only through the card “Sign again” (document-signing-api),
 * 'questions' only through “Kontenklärung” (clarifications-api),
 * 'children' only through “Raising children (V0800)” (child-raising-api).
 */
export type RequestAccepts =
  | 'files'
  | 'text'
  | 'both'
  | 'signature'
  | 'questions'
  | 'children';
export type RequestState = 'open' | 'received' | 'accepted' | 'closed';

export interface RequestEvent {
  action:
    | 'opened'
    | 'uploaded'
    | 'file_removed'
    | 'answered'
    | 'accepted'
    | 'accept_withdrawn'
    | 'forwarded'
    | 'forward_undone'
    | 'closed'
    | 'reopened'
    | 'dates_changed'
    | 'help_asked'
    | 'help_done'
    | 'more_time'
    | 'more_time_done';
  round: number;
  /** E-mail address; null: the client or the platform. */
  by: string | null;
  byClient: boolean;
  text: string | null;
  details: Record<string, unknown> | null;
  at: string;
}

export interface ClientRequest {
  id: string;
  kind: 'correction' | 'drv_request' | 'evidence';
  kindLabel: string;
  title: string | null;
  text: string;
  accepts: RequestAccepts;
  /** The claim document it is about. */
  documentRole: string | null;
  documentLabel: string | null;
  /** Only this page or field of it. */
  part: string | null;
  /** YYYY-MM-DD: the client's date, the office's, the client's own. */
  dueDate: string | null;
  officeDeadline: string | null;
  /** As asked with this request; a newer letter may give another. */
  firstOfficeDeadline: string | null;
  expectedDate: string | null;
  lateForOffice: boolean;
  /** The office's deadline moved to before the client's date. */
  clientDateTooLate: boolean;
  remindersPaused: boolean;
  helpAskedAt: string | null;
  state: RequestState;
  round: number;
  reopenReason: string | null;
  letterId: string | null;
  formFileName: string | null;
  createdAt: string;
  receivedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  closeReason: string | null;
  /** What of the task before could not be read when it was taken over. */
  importNote: string | null;
  files: {
    documentId: string;
    fileName: string;
    fileType: string;
    round: number;
    at: string | null;
    /** Taken out by staff. */
    removed: boolean;
  }[];
  history: RequestEvent[];
}

export interface DocumentVersion {
  id: string;
  documentId: string;
  documentLabel: string;
  fileName: string;
  fileType: string;
  addedAt: string | null;
  supersededAt: string;
  supersededBy: string | null;
  reason: string | null;
}

export interface ClientRequests {
  applicable: boolean;
  requests: ClientRequest[];
  versions: DocumentVersion[];
  documentRoles: { role: string; label: string }[];
}

export interface AskInput {
  items: {
    text: string;
    accepts: RequestAccepts;
    documentRole: string | null;
    part: string | null;
  }[];
  dueDate: string | null;
  officeDeadline: string | null;
  /** The letter of the office it is asked for. */
  letterId: string | null;
  letterAction?: string;
  formDocumentId: string | null;
  message: ({ subject: string; body: string } & PromiseAnswer) | null;
}

export interface MailResult {
  emailed: boolean;
  emailProblems: string[];
  /** The client has an e-mail about this already: no second one. */
  emailedBefore?: boolean;
}

const BASE = '/admin/client-requests';

export async function getClientRequests(
  claimId: string
): Promise<ClientRequests> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}`);
  return data;
}

/** The usual date for the client; `staffFirst`: too little time for it. */
export async function getSuggestedDate(
  claimId: string,
  officeDeadline: string
): Promise<{ suggestedDate: string | null; staffFirst: boolean }> {
  const { data } = await apiClient.get(
    `${BASE}/claims/${claimId}/suggested-date`,
    { params: { officeDeadline } }
  );
  return data;
}

export async function askClient(
  claimId: string,
  input: AskInput
): Promise<MailResult> {
  const { data } = await apiClient.post(`${BASE}/claims/${claimId}`, input);
  return data;
}

export async function uploadRequestForm(
  claimId: string,
  file: File
): Promise<{ documentId: string; fileName: string }> {
  const form = new FormData();
  form.append('file', file);
  const { data } = await apiClient.post(
    `${BASE}/claims/${claimId}/form`,
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

export type RequestChange =
  | { action: 'accept'; body: { note: string | null; makeCurrent: boolean } }
  | { action: 'close'; body: { reason: string } }
  | {
      action: 'reopen';
      body: {
        reason: string;
        part: string | null;
        dueDate: string | null;
        /** Left out: the one before stays. */
        officeDeadline?: string | null;
      };
    }
  | {
      action: 'dates';
      body: {
        dueDate: string | null;
        officeDeadline: string | null;
        reason: string;
      };
    }
  | {
      action: 'remove';
      documentId: string;
      body: { reason: string };
    }
  | { action: 'settle'; body: { what: 'help' | 'more_time'; note: string } };

export async function changeRequest(
  id: string,
  change: RequestChange
): Promise<Partial<MailResult> & { kept?: 'posted' | 'ended' }> {
  const { data } = await apiClient.post(
    change.action === 'remove'
      ? `${BASE}/${id}/files/${change.documentId}/remove`
      : `${BASE}/${id}/${change.action}`,
    change.body
  );
  return data;
}
