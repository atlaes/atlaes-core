import type { ClaimCaseType } from './admin-api';
import apiClient from './api';
import type {
  CaseRef,
  LetterStatus,
  LetterType,
} from '@/components/portal-letters/api';

// Client for /api/admin/letters — the return-channel "needs attention"
// queue (letters law firms uploaded that wait for ATLAES).

export type { CaseRef, LetterStatus, LetterType };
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
  firm: { id: string; name: string };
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
  matchMethod: 'vsnr_name' | 'az_name' | 'az_vsnr' | 'az' | 'admin' | null;
  candidates: CaseRef[];
  nextStepStatus: 'pending' | 'done' | null;
  nextStepAction: LetterNextStep | null;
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
};

export const NEXT_STEP_LABELS: Record<LetterNextStep, string> = {
  record_decision: 'Decision recorded',
  notify_client: 'Client notified',
  mark_handled: 'Marked handled',
};

export async function getLetters(
  view: 'attention' | 'handled'
): Promise<AdminLetter[]> {
  const { data } = await apiClient.get('/admin/letters', { params: { view } });
  return data.letters;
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

/** The document does not read as a refund decision: blocked by default. */
export function isNotADecision(error: unknown): boolean {
  const e = error as { response?: { data?: { code?: string } } } | null;
  return e?.response?.data?.code === 'not_a_refund_decision';
}

export type CompleteInput =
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
  | { action: 'mark_handled'; note: string };

export async function completeLetter(
  id: string,
  input: CompleteInput
): Promise<{ letter: AdminLetter; result: Record<string, unknown> }> {
  const { data } = await apiClient.post(`/admin/letters/${id}/complete`, input);
  return { letter: data.letter, result: data.result };
}
