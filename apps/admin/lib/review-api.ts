import apiClient from './api';
import type { ClaimReviewStatus } from './admin-api';

/**
 * ATLAES check before the law firm (backend routes/claim-review-admin.ts).
 * A law-firm claim reaches the firm only after ops approve it here, and on
 * its earliest filing date when that is later.
 */
export type ReleaseBlock =
  | 'draft'
  | 'ended'
  | 'not_law_firm'
  | 'hold'
  | 'papers_missing'
  | 'unchecked_upload'
  | 'review_pending'
  | 'review_changes_requested'
  | 'survivor_pack'
  | 'file_from';

export interface ReviewState {
  claimId: string;
  applicable: boolean;
  status: ClaimReviewStatus | null;
  statusLabel: string | null;
  statusAt: string | null;
  approvedBy: string | null;
  checklist: { key: string; label: string }[];
  checked: Record<string, true>;
  note: string | null;
  fileFrom: string | null;
  fileFromConfirmSentAt: string | null;
  /** The e-mail that still follows before that date. */
  fileFromMail: 'confirm' | 'invitation' | 'none';
  /** Asked in this check: with the client, or back and to be checked. */
  corrections: {
    taskId: string;
    text: string;
    dueDate: string | null;
    documentRole: string | null;
    documentLabel: string | null;
    part: string | null;
    receivedAt: string | null;
    channel: 'account' | 'email';
  }[];
  /** GPR: several may be open at once. */
  severalCorrections: boolean;
  release: {
    released: boolean;
    releasedAt: string | null;
    downloadedAt: string | null;
    firmSubmittedAt: string | null;
    /** The firm sees “Versand gesperrt” since then. */
    stoppedAt: string | null;
    block: ReleaseBlock | null;
    blockMessage: string | null;
  };
  canResetPack: boolean;
  /** Surviving-spouse claim: no automatic pack, never released by itself. */
  packByHand: boolean;
  /** GPR: the order with obligation to pay; null = none on record. */
  order: { placedAt: string; earlyStart: boolean | null } | null;
  /** Papers the client may send after the order. */
  papersMissing: { role: string; label: string }[];
  /** Uploads the automatic check could not confirm. */
  uncheckedUploads: {
    documentId: string;
    label: string;
    fileName: string;
    reason: string;
  }[];
  replaceableRoles: { role: string; label: string }[];
}

const base = (claimId: string) => `/admin/review/claims/${claimId}`;

export async function getReview(claimId: string): Promise<ReviewState> {
  const { data } = await apiClient.get(base(claimId));
  return data.review;
}

export async function approveReview(
  claimId: string,
  checklist: Record<string, boolean>
): Promise<ReviewState> {
  const { data } = await apiClient.post(`${base(claimId)}/approve`, {
    checklist,
  });
  return data.review;
}

export async function requestCorrection(
  claimId: string,
  input: {
    items: {
      message: string;
      documentRole: string | null;
      part: string | null;
    }[];
    dueDate: string | null;
  }
): Promise<{
  review: ReviewState;
  emailed: boolean;
  withdrawn: boolean;
  channel: 'account' | 'email';
  /** The same was asked and e-mailed before. */
  emailedBefore?: boolean;
}> {
  const { data } = await apiClient.post(
    `${base(claimId)}/request-correction`,
    input
  );
  return data;
}

/** Staff looked at a file the automatic check could not confirm. */
export async function verifyUpload(
  claimId: string,
  documentId: string
): Promise<ReviewState> {
  const { data } = await apiClient.post(
    `${base(claimId)}/documents/${documentId}/verify`
  );
  return data.review;
}

export async function closeCorrection(claimId: string): Promise<ReviewState> {
  const { data } = await apiClient.post(`${base(claimId)}/close-correction`);
  return data.review;
}

export async function setFileFrom(
  claimId: string,
  fileFrom: string | null
): Promise<ReviewState> {
  const { data } = await apiClient.put(`${base(claimId)}/file-from`, {
    fileFrom,
  });
  return data.review;
}

export async function replaceClaimDocument(
  claimId: string,
  file: File,
  role: string
): Promise<{ review: ReviewState; packReset: boolean }> {
  const form = new FormData();
  form.append('file', file);
  form.append('role', role);
  const { data } = await apiClient.post(
    `${base(claimId)}/documents/replace`,
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

export async function resetFirmPack(
  claimId: string,
  reason: string
): Promise<ReviewState> {
  const { data } = await apiClient.post(`${base(claimId)}/reset-pack`, {
    reason,
  });
  return data.review;
}

/** The firm's pack stamped PREVIEW, as an object URL for the viewer. */
export async function previewPackUrl(
  claimId: string
): Promise<{ downloadUrl: string | null }> {
  try {
    const { data } = await apiClient.get(`${base(claimId)}/preview-pack`, {
      responseType: 'blob',
    });
    return { downloadUrl: URL.createObjectURL(data as Blob) };
  } catch (error) {
    // A blob response hides the JSON error; surface its message.
    const body = (error as { response?: { data?: unknown } }).response?.data;
    if (body instanceof Blob) {
      const parsed = await body
        .text()
        .then((t) => JSON.parse(t) as { error?: string })
        .catch(() => null);
      if (parsed?.error) throw new Error(parsed.error);
    }
    throw error;
  }
}
