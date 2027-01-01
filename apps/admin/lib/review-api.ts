import { packWarnings } from './pack-warnings';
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
  | 'signatures_missing'
  | 'correction_hold'
  | 'papers_missing'
  | 'unchecked_upload'
  | 'identity_change_unchecked'
  | 'review_pending'
  | 'review_changes_requested'
  | 'survivor_pack'
  | 'manual_application'
  | 'file_from'
  | 'posting_recorded'
  | 'files_changed'
  | 'pack_data_missing'
  | 'enclosures_missing'
  | 'office_unknown'
  | 'originals_missing'
  | 'a1002_date_unknown'
  | 'a1002_too_old';

/** One point of the GPR checklist, answered for the files in `version`. */
export interface ReviewCheck {
  key: string;
  label: string;
  /** The five decisions about the certified A1002. */
  group: 'a1002' | null;
  /** What to write when it is not in order; then the note is required. */
  notePrompt: string | null;
  answer: 'ok' | 'not_ok' | null;
  note: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  /** Answered for a file that was replaced since. */
  outdated: boolean;
  fromEarlierApproval: boolean;
  version: string;
  noDocument: boolean;
}

export interface ReviewState {
  claimId: string;
  applicable: boolean;
  status: ClaimReviewStatus | null;
  statusLabel: string | null;
  statusAt: string | null;
  approvedBy: string | null;
  checklist: { key: string; label: string }[];
  checked: Record<string, true>;
  /** GPR; null for other services, which tick `checklist`. */
  checks: ReviewCheck[] | null;
  a1002: {
    certifiedOn: string | null;
    receivedOn: string | null;
    version: string;
    months: number;
    /** Counted from the date on the form or from the upload; null: unknown. */
    basis: 'form' | 'upload' | null;
    date: string | null;
    validUntil: string | null;
    tooOld: boolean;
    tooOldWhenFiled: boolean;
  } | null;
  /** GPR: approving does not release the claim; a person does. */
  releasedByPerson: boolean;
  note: string | null;
  fileFrom: string | null;
  /** After “Eligible later”: only a manager sets, changes or clears it. */
  fileFromDecided: boolean;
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

export async function answerReviewCheck(
  claimId: string,
  input: {
    item: string;
    answer: 'ok' | 'not_ok' | null;
    note: string | null;
    seen: string;
  }
): Promise<ReviewState> {
  const { data } = await apiClient.put(`${base(claimId)}/checks`, input);
  return data.review;
}

export async function saveA1002Date(
  claimId: string,
  input: { certifiedOn: string | null; seen: string }
): Promise<ReviewState> {
  const { data } = await apiClient.put(`${base(claimId)}/a1002-date`, input);
  return data.review;
}

export interface PersonReleaseResult {
  released: boolean;
  alreadyReleased: boolean;
  block: ReleaseBlock | null;
  message: string | null;
  asked: {
    emailed: boolean;
    before: { at: string; by: string | null } | null;
  } | null;
}

/**
 * GPR: the release a person selects. `askClient`: not the release, but the
 * request to the client for a new A1002.
 */
export async function releaseToFirmByPerson(
  claimId: string,
  askClient: boolean
): Promise<PersonReleaseResult> {
  try {
    const { data } = await apiClient.post(
      `/admin/claims/${claimId}/law-firm/release`,
      { askClient }
    );
    return data;
  } catch (error) {
    // 409 = something is in the way; the answer says what.
    const { response } = error as {
      response?: { status: number; data?: PersonReleaseResult };
    };
    if (response?.status === 409 && response.data && 'asked' in response.data)
      return response.data;
    throw error;
  }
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
): Promise<{
  review: ReviewState;
  packReset: boolean;
  held: boolean;
  kept?: 'posted' | 'ended';
}> {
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
): Promise<{ review: ReviewState; held: boolean }> {
  const { data } = await apiClient.post(`${base(claimId)}/reset-pack`, {
    reason,
  });
  return data;
}

/** The firm's pack stamped PREVIEW, as an object URL for the viewer. */
export async function previewPackUrl(
  claimId: string
): Promise<{ downloadUrl: string | null; warnings: string[] }> {
  try {
    const { data, headers } = await apiClient.get(
      `${base(claimId)}/preview-pack`,
      { responseType: 'blob' }
    );
    return {
      downloadUrl: URL.createObjectURL(data as Blob),
      warnings: packWarnings(headers['x-pack-warnings']),
    };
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
