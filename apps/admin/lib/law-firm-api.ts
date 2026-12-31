import apiClient from './api';
import type { FirmOriginals } from './portal/originals-texts';

// Client for /api/law-firm — the partner law firm's own view. Every
// endpoint is scoped server-side to the caller's firm.

export type LawFirmCaseState =
  | 'new'
  | 'downloaded'
  | 'submitted'
  | 'response_received'
  | 'closed';

export type LawFirmCaseEvent =
  | 'downloaded'
  | 'submitted'
  | 'response_received'
  | 'closed';

export type LawFirmSubmissionChannel = 'post' | 'email' | 'fax' | 'portal';

export const CASE_STATE_LABELS: Record<LawFirmCaseState, string> = {
  new: 'Neu',
  downloaded: 'Heruntergeladen',
  submitted: 'Beim Versorgungsträger',
  response_received: 'Antwort erhalten',
  closed: 'Abgeschlossen',
};

export const CHANNEL_LABELS: Record<LawFirmSubmissionChannel, string> = {
  post: 'Post',
  email: 'E-Mail',
  fax: 'Fax',
  portal: 'Portal des Versorgungsträgers',
};

export interface LawFirmSummary {
  id: string;
  name: string;
  contactEmail: string | null;
  notificationEmail: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
  active: boolean;
}

/** What one person at the firm may use (backend LAW_FIRM_RIGHTS). */
export type LawFirmRight = 'filing' | 'letters' | 'statements' | 'payouts';
export type LawFirmRights = Record<LawFirmRight, boolean>;

export interface LawFirmMembership {
  id: string;
  lawFirmId: string;
  userId: string;
  role: 'member' | 'firm_admin';
  rights: LawFirmRights;
  active: boolean;
  firstSignInAt: string | null;
  createdAt: string | null;
}

export interface FirmQueueSummary {
  total: number;
  new: number;
  missingRef: number;
  awaitingProvider: number;
  responseReceived: number;
  closed: number;
}

/** Case stages in order, German for the firm. */
export const CASE_STAGES: { key: LawFirmCaseState; label: string }[] = [
  { key: 'new', label: 'Neu' },
  { key: 'downloaded', label: 'Heruntergeladen' },
  { key: 'submitted', label: 'Eingereicht' },
  { key: 'response_received', label: 'Antwort erhalten' },
  { key: 'closed', label: 'Abgeschlossen' },
];

export type LawFirmClaimCaseType = 'drv_refund' | 'vbl_refund' | 'bav_cashout';

/** Frozen submission pack manifest (DRV pack; bAV packs may differ). */
export interface FirmPackManifest {
  aktenzeichen?: string;
  generatedAt?: string;
  recipient?: { carrierName?: string; mailingAddress?: string[] } | null;
  documents?: { key: string; label: string; pages: number }[];
  totalPages?: number;
}

export interface FirmMe {
  firm: LawFirmSummary;
  membership: LawFirmMembership;
  user: { id: string; email: string };
}

/** The claim ended after the firm downloaded the pack: do not send it. */
export interface FirmBlock {
  text: string;
  reason: string;
}

export interface FirmClaimListItem {
  id: string;
  claimantName: string | null;
  status: string | null;
  pensionType: string | null;
  /** 'drv_refund' | 'vbl_refund' | 'bav_cashout' (newer API). */
  caseType?: LawFirmClaimCaseType;
  caseTypeLabel?: string;
  caseIdentifier?: { label: string; value: string | null } | null;
  bavRoute: 'A' | 'B' | null;
  lawFirmRef: string | null;
  caseState: LawFirmCaseState;
  assignedAt: string | null;
  submittedAt: string | null;
  packageReady: boolean;
  blocked?: FirmBlock | null;
  /** Stopped by ATLAES without the claim having ended. */
  onHold?: boolean;
  releasedAt?: string | null;
  downloadedAt?: string | null;
  /** The pack the firm downloaded is still the current one. */
  packFrozen?: boolean;
  /** Posting date the firm recorded. */
  firmSubmittedAt?: string | null;
  /** End of the firm's access after the posting date was saved. */
  availableUntil?: string | null;
  originals?: FirmOriginals | null;
  updatedAt: string | null;
}

export interface CorrespondenceItem {
  id: string;
  claimId: string;
  direction: string;
  source: string;
  note: string | null;
  receivedDate: string | null;
  createdAt: string | null;
  uploadedBy: { id: string; email: string | null } | null;
  document: {
    id: string;
    fileName: string;
    fileType: string;
    fileSize: number;
  } | null;
}

export interface CaseEventEntry {
  id: string;
  event: string;
  actor: string | null;
  note: string | null;
  date: string | null;
  channel: string | null;
  createdAt: string | null;
}

export interface PackDownload {
  id: string;
  createdAt: string | null;
  by: string | null;
  lawFirmRef: string | null;
}

export interface FirmCaseDetail {
  claim: {
    id: string;
    status: string | null;
    pensionType: string | null;
    caseState: LawFirmCaseState;
    lawFirmRef: string | null;
    payoutTarget: string | null;
    assignedAt: string | null;
    downloadedAt: string | null;
    firmSubmittedAt: string | null;
    submissionChannel: string | null;
    responseAt: string | null;
    closedAt: string | null;
    submittedAt: string | null;
    packageReady: boolean;
    copyReady: boolean;
    // Release / AZ gate / frozen pack (platform brief Part 1). Optional so
    // older API responses still type-check.
    caseType?: LawFirmClaimCaseType;
    caseTypeLabel?: string;
    caseIdentifier?: { label: string; value: string | null } | null;
    visibility?:
      | 'not_released'
      | 'visible'
      | 'redownload'
      | 'submitted'
      | 'rereleased';
    releasedAt?: string | null;
    rereleasedUntil?: string | null;
    /** When the firm saved the submission date. */
    submissionSavedAt?: string | null;
    /** End of the 24-hour re-download window after saving it. */
    redownloadUntil?: string | null;
    /** End of the firm's access: re-download window or re-release. */
    availableUntil?: string | null;
    originals?: FirmOriginals | null;
    onHold?: boolean;
    /** On hold after a download; a posting can still be recorded. */
    dataCheck?: boolean;
    /** False while ATLAES corrects the client's data. */
    postingOpen?: boolean;
    /** Corrected since the firm's last download: download again. */
    dataCorrected?: boolean;
    submissionDeadline?: string | null;
    aktenzeichenValid?: boolean;
    blocked?: FirmBlock | null;
    /** The claim ended: no pack any more. */
    packStopped?: boolean;
    /** Another open case of the firm carries the same Aktenzeichen. */
    aktenzeichenDuplicate?: boolean;
    download?: { allowed: true } | { allowed: false; reason: string };
    pack?: {
      frozen: boolean;
      /** Number of the current pack; null before it is built. */
      version?: number | null;
      generatedAt: string | null;
      manifest: FirmPackManifest | null;
      /** What the pack contains, or will when it is built; null: unknown. */
      documents?: { key: string; label: string }[] | null;
      missingData: string[];
      /** ATLAES has been told about them. */
      missingDataReported?: boolean;
    };
    /** Copy fields in the agreed order (see caseCopyFields, backend). */
    copyFields?: {
      address: FirmCopyField[];
      details: FirmCopyField[];
      german: FirmCopyField[];
    };
    copyBlock?: string;
    claimant: {
      name: string | null;
      salutation: string | null;
      firstName: string | null;
      lastName: string | null;
      dateOfBirth: string | null;
      nationality: string | null;
      email: string | null;
      address: {
        line1: string | null;
        line2: string | null;
        city: string | null;
        postalCode: string | null;
        country: string | null;
      };
      germanAddress: {
        street: string | null;
        postalCode: string | null;
        city: string | null;
        moveOutDate: string | null;
      };
      taxId: string | null;
      ibanMasked: string | null;
      accountHolderName: string | null;
    };
    bav: {
      route: 'A' | 'B' | null;
      employerName: string | null;
      employmentEndDate: string | null;
      providerName: string | null;
      durchfuehrungsweg: string | null;
      contractReferenceLabel: string | null;
      contractReference: string | null;
      drvOffice: string | null;
      drvDecisionDate: string | null;
      statementType: string | null;
      statementDate: string | null;
      benefitForm: string | null;
      benefitAmount: string | null;
      addresseeType: string | null;
      recipient: {
        name: string | null;
        department: string | null;
        street: string | null;
        postalCode: string | null;
        city: string | null;
        ref: string | null;
      };
    };
  };
  correspondence: CorrespondenceItem[];
  events: CaseEventEntry[];
  /** The latest downloads of the pack, newest first. */
  downloads?: PackDownload[];
  /** All downloads, the ones not listed included. */
  downloadsTotal?: number;
}

export async function getFirmMe(): Promise<FirmMe> {
  const { data } = await apiClient.get('/law-firm/me');
  return data;
}

export async function getFirmSummary(): Promise<FirmQueueSummary> {
  const { data } = await apiClient.get('/law-firm/summary');
  return data.summary;
}

export async function getFirmClaims(params?: {
  caseState?: LawFirmCaseState;
  missingRef?: '1';
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{
  claims: FirmClaimListItem[];
  total: number;
  page: number;
  limit: number;
}> {
  const { data } = await apiClient.get('/law-firm/claims', { params });
  return data;
}

export async function getFirmCase(id: string): Promise<FirmCaseDetail> {
  const { data } = await apiClient.get(`/law-firm/claims/${id}`);
  return data;
}

export async function getFirmDownload(
  id: string,
  kind: 'package' | 'copy'
): Promise<{ downloadUrl: string | null; fileName: string }> {
  const { data } = await apiClient.get(`/law-firm/claims/${id}/${kind}`);
  return data;
}

export async function setFirmReference(
  id: string,
  lawFirmRef: string
): Promise<{ lawFirmRef: string; regenerated: boolean; duplicate: boolean }> {
  const { data } = await apiClient.put(`/law-firm/claims/${id}/reference`, {
    lawFirmRef,
  });
  return data;
}

export async function recordFirmEvent(
  id: string,
  input: {
    event: LawFirmCaseEvent;
    date?: string | null;
    channel?: LawFirmSubmissionChannel | null;
    note?: string | null;
    /** The pack this page showed; the server refuses a replaced one. */
    packVersion?: number | null;
  }
): Promise<{ caseState: LawFirmCaseState }> {
  const { data } = await apiClient.post(`/law-firm/claims/${id}/events`, input);
  return data;
}

export async function uploadFirmCorrespondence(
  id: string,
  file: File,
  input: { note?: string; receivedDate?: string }
): Promise<CorrespondenceItem> {
  const form = new FormData();
  form.append('file', file);
  if (input.note) form.append('note', input.note);
  if (input.receivedDate) form.append('receivedDate', input.receivedDate);
  const { data } = await apiClient.post(
    `/law-firm/claims/${id}/correspondence`,
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data.correspondence;
}

export async function getFirmCorrespondenceDownload(
  id: string,
  corrId: string
): Promise<{ downloadUrl: string | null; fileName: string }> {
  const { data } = await apiClient.get(
    `/law-firm/claims/${id}/correspondence/${corrId}/download`
  );
  return data;
}

export function apiErrorMessage(error: unknown, fallback: string): string {
  const e = error as {
    response?: { data?: { error?: string } };
    message?: string;
  };
  return e?.response?.data?.error ?? e?.message ?? fallback;
}

export interface FirmCopyField {
  key: string;
  label: string;
  value: string | null;
}
