import apiClient from '@/lib/api';

// Client for /api/law-firm/letters: upload only, the answer is a receipt.
// The types and labels below are read by the ATLAES letters page.

export type LetterStatus =
  | 'matched'
  | 'needs_review'
  | 'resolved'
  | 'dismissed';
export type LetterType =
  | 'refund_decision'
  | 'document_request'
  | 'rejection'
  | 'other';

export interface CaseRef {
  claimId: string;
  name: string | null;
  vsnr: string | null;
  lawFirmRef: string | null;
}

export interface FirmLetter {
  id: string;
  fileName: string;
  createdAt: string;
  uploadedBy: string | null;
  status: LetterStatus;
  letterType: LetterType;
  matchReason: string;
  case: CaseRef | null;
}

export const LETTER_TYPE_LABELS: Record<LetterType, string> = {
  refund_decision: 'Refund decision',
  document_request: 'Request for documents',
  rejection: 'Rejection',
  other: 'Other letter',
};

export const LETTER_ACCEPT = 'application/pdf,image/jpeg,image/png';

export interface LetterReceipt {
  duplicate: boolean;
  receivedAt: string;
}

export async function uploadLetter(file: File): Promise<LetterReceipt> {
  const fd = new FormData();
  fd.append('file', file);
  const { data } = await apiClient.post('/law-firm/letters', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return { duplicate: data.duplicate, receivedAt: data.receivedAt };
}
