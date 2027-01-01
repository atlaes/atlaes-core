import type { ClaimCaseType } from './admin-api';
import type { LetterBadge } from './letter-review-api';
import apiClient from './api';
import type { ActionCounts } from './letter-actions-api';
import type {
  CaseRef,
  LetterStatus as FirmLetterStatus,
  LetterType,
} from '@/components/portal-letters/api';
import type {
  LetterChannel,
  LetterTab,
  OutsideInput,
} from './letter-queue-rules';

// Client for /api/admin/letters, the one queue for DRV letters of every
// route, and for the letters and documents on a claim.

/** 'outside': handled outside the platform; the firm never sees that. */
export type LetterStatus = FirmLetterStatus | 'outside';

export type { CaseRef, LetterType };

/** Who took over an item whose case is not on the platform. */
export interface OutsideHandoff extends OutsideInput {
  id: string;
  /** It passed without an acknowledgement. */
  deadlineMissed: boolean;
  createdAt: string;
  createdBy: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  acknowledgedNote: string | null;
}

export type LetterNextStep =
  | 'record_decision'
  | 'notify_client'
  | 'mark_handled';

export interface AdminLetter {
  id: string;
  fileName: string;
  createdAt: string;
  uploadedBy: string | null;
  status: LetterStatus;
  letterType: LetterType;
  matchReason: string;
  case: CaseRef | null;
  /** The service of the claim it is filed to; null when it is not filed. */
  caseType: ClaimCaseType | null;
  /** Null: not from a law firm. */
  firm: { id: string; name: string } | null;
  channel: LetterChannel;
  receivedDate: string | null;
  /** Handed in for this case; to confirm while `case` is null. */
  knownCase: CaseRef | null;
  emailFrom: string | null;
  intakeNote: string | null;
  /** The same file, received another time. */
  sameFile: { id: string; channel: LetterChannel; createdAt: string }[];
  outside: OutsideHandoff | null;
  /** Open copy of a decision while one is published: when that was. */
  decisionPublishedAt: string | null;
  /** The read deadline and what holds the letter up; null: an older one. */
  reading: LetterBadge | null;
  fileType: string;
  fileSize: number;
  ocrStatus: string;
  ocrError: string | null;
  ocrText: string | null;
  /** The text (also) says that something is refused. */
  rejectionWording: boolean;
  extracted: {
    vsnr: string[];
    az: string[];
    name: string | null;
    letterDate: string | null;
  } | null;
  matchMethod:
    | 'vsnr_name'
    | 'az_name'
    | 'az_vsnr'
    | 'az'
    | 'known_case'
    | 'admin'
    | null;
  candidates: CaseRef[];
  nextStepStatus: 'pending' | 'done' | null;
  nextStepAction: LetterNextStep | null;
  /** Null: it has none. */
  actions: ActionCounts | null;
  handledBy: string | null;
  handledAt: string | null;
  handledNote: string | null;
}

export const MATCH_REASON_LABELS: Record<string, string> = {
  vsnr_name: 'VSNR and name',
  az_name: 'Aktenzeichen and name',
  az_vsnr: 'Aktenzeichen and VSNR',
  az: 'Aktenzeichen only (old rule)',
  az_only: 'Aktenzeichen found, but no name or VSNR confirms the case',
  name_conflict: 'Aktenzeichen or VSNR fits, but the letter names someone else',
  vsnr_without_name: 'VSNR found, but the client name is not in the letter',
  name_only: 'Only the client name fits — confirm the case',
  ambiguous: 'Several cases fit',
  conflict: 'The letter carries a number that does not belong to this case',
  none: 'No VSNR, Aktenzeichen or client name found',
  ocr_failed: 'The file could not be read',
  known_case: 'Handed in as the decision of this case; checked there',
  known_case_unconfirmed:
    'Handed in for this case, but nothing in the letter confirms it',
};

export const NEXT_STEP_LABELS: Record<LetterNextStep, string> = {
  record_decision: 'Decision recorded',
  notify_client: 'Client notified',
  mark_handled: 'Marked handled',
};

export interface LetterPage {
  letters: AdminLetter[];
  /** On all pages, for this tab and search. */
  total: number;
  page: number;
  pageSize: number;
  counts: Record<LetterTab, number>;
}

export async function getLetterPage(input: {
  tab: LetterTab;
  q: string;
  page: number;
}): Promise<LetterPage> {
  const { data } = await apiClient.get('/admin/letters/queue', {
    params: { ...input, q: input.q || undefined },
  });
  return data;
}

export async function getLetter(id: string): Promise<AdminLetter> {
  const { data } = await apiClient.get(`/admin/letters/${id}`);
  return data.letter;
}

export async function readLetterAgain(id: string): Promise<AdminLetter> {
  const { data } = await apiClient.post(`/admin/letters/${id}/read`);
  return data.letter;
}

/** The client's copy is the decision published on the claim. */
export const closeAsDuplicate = (id: string) =>
  apiClient.post(`/admin/letters/${id}/duplicate`);

/** Letters clients uploaded before the queue took them. */
export async function getLettersToTransfer(): Promise<number> {
  const { data } = await apiClient.get('/admin/letters/transfer');
  return data.waiting;
}

export async function transferLetters(): Promise<{
  moved: number;
  failed: number;
  left: number;
}> {
  const { data } = await apiClient.post('/admin/letters/transfer');
  return data;
}

// ------------------------------------------------- handled outside platform

/** Base path of an item that can be handled outside the platform. */
export const outsidePath = (item: 'letter' | 'payment', id: string) =>
  item === 'letter'
    ? `/admin/letters/${id}/outside`
    : `/admin/payouts/reconciliation/${id}/outside`;

/** `recordedReason`: a manager checked it is not the money recorded by hand. */
export const handOver = (
  path: string,
  input: OutsideInput & { recordedReason?: string; duplicateEvidence?: string }
) => apiClient.post(path, input);
export const isRecordedByHand = (error: unknown): boolean =>
  (error as { response?: { data?: { code?: string } } } | null)?.response?.data
    ?.code === 'recorded_by_hand';
export const acknowledgeOutside = (path: string, note: string) =>
  apiClient.post(`${path}/acknowledge`, { note });
export const reverseOutside = (path: string, reason: string) =>
  apiClient.post(`${path}/reverse`, { reason });

// ------------------------------------------------------------- on a claim

export interface ClientFile {
  id: string;
  kind: 'letter' | 'requested_document' | 'email_letter';
  fileName: string;
  fileType: string;
  fileSize: number;
  createdAt: string | null;
  receivedDate: string | null;
  note: string | null;
  /** A correction the ATLAES check asked for: checked there. */
  correction: boolean;
  reviewedAt: string | null;
  reviewedBy: string | null;
  letter: { id: string; status: LetterStatus; open: boolean } | null;
}

export async function getClientFiles(claimId: string): Promise<ClientFile[]> {
  const { data } = await apiClient.get(`/admin/claims/${claimId}/client-files`);
  return data.files;
}

export async function getClientFileUrl(
  claimId: string,
  fileId: string
): Promise<{ downloadUrl: string | null }> {
  const { data } = await apiClient.get(
    `/admin/claims/${claimId}/client-files/${fileId}/download`
  );
  return { downloadUrl: data.url };
}

export const markClientFileReviewed = (claimId: string, fileId: string) =>
  apiClient.post(`/admin/claims/${claimId}/client-files/${fileId}/reviewed`);

export async function uploadDrvLetter(
  claimId: string,
  input: { file: File; receivedDate: string; emailFrom: string; note: string }
): Promise<{ duplicate: boolean; letter: AdminLetter }> {
  const form = new FormData();
  form.append('file', input.file);
  form.append('receivedDate', input.receivedDate);
  form.append('emailFrom', input.emailFrom);
  form.append('note', input.note);
  const { data } = await apiClient.post(
    `/admin/claims/${claimId}/drv-letters`,
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

export async function getLetterCount(): Promise<number> {
  const { data } = await apiClient.get('/admin/letters/count');
  return data.attention;
}

export async function getLetterFile(
  id: string
): Promise<{ url: string | null; fileName: string; fileType: string }> {
  const { data } = await apiClient.get(`/admin/letters/${id}/file`);
  return data;
}

export async function searchLetterCases(
  id: string,
  q: string
): Promise<CaseRef[]> {
  const { data } = await apiClient.get(`/admin/letters/${id}/cases`, {
    params: { q },
  });
  return data.cases;
}

export async function assignLetter(
  id: string,
  claimId: string,
  note?: string
): Promise<AdminLetter> {
  const { data } = await apiClient.post(`/admin/letters/${id}/assign`, {
    claimId,
    note: note || undefined,
  });
  return data.letter;
}

export async function dismissLetter(
  id: string,
  note: string
): Promise<AdminLetter> {
  const { data } = await apiClient.post(`/admin/letters/${id}/dismiss`, {
    note,
  });
  return data.letter;
}

/**
 * The server could not tell that the document is a refund decision: staff
 * have to confirm they read it before it is recorded.
 */
export function needsDecisionConfirmation(error: unknown): boolean {
  const e = error as { response?: { data?: { code?: string } } } | null;
  return e?.response?.data?.code === 'decision_type_unconfirmed';
}

/** Something does not fit the case: a written reason is asked for. */
export function needsConflictReason(error: unknown): boolean {
  const e = error as { response?: { data?: { code?: string } } } | null;
  return e?.response?.data?.code === 'decision_does_not_fit';
}

/** The document does not read as a refund decision: blocked by default. */
export function isNotADecision(error: unknown): boolean {
  const e = error as { response?: { data?: { code?: string } } } | null;
  return e?.response?.data?.code === 'not_a_refund_decision';
}

export type CompleteInput = {
  /** Pages without text, seen on the scan and confirmed as blank. */
  blankPages?: number[];
} & (
  | {
      action: 'record_decision';
      receivedAt?: string | null;
      /** Verified by Vividius; both or neither. */
      notificationDate?: string | null;
      objectionDeadline?: string | null;
      /** Staff read the letter: it grants the refund. */
      confirmRefundDecision?: boolean;
      /** "This is a refund decision after all": the written reason. */
      decisionTypeOverride?: string | null;
      note?: string | null;
    }
  | {
      action: 'notify_client';
      customerAction: string;
      customerActionDue?: string | null;
      infoRequestSource: 'customer' | 'file';
      note?: string | null;
    }
  | { action: 'mark_handled'; note: string }
);

export async function completeLetter(
  id: string,
  input: CompleteInput
): Promise<{ letter: AdminLetter; result: Record<string, unknown> }> {
  const { data } = await apiClient.post(`/admin/letters/${id}/complete`, input);
  return { letter: data.letter, result: data.result };
}
