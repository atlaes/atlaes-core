/**
 * Client payout flow API (`/api/account/payout/*`, backend
 * routes/payout.ts). Review the refund decision (Figma G02/G03), release
 * the refund (10/11/13), sign the payment instruction (12).
 */
import apiClient from './api';
import type { NormalizedAccount } from '@/components/account/payout/bank-validation';
import type {
  Destination,
  MethodPlan,
  ReleaseBankErrors,
  ReleaseBankInput,
} from '@/components/account/payout/release-methods';

export interface PayoutPeriod {
  from: string;
  to: string;
  entgeltEur: number | null;
  contributionsEur: number | null;
}

export interface PayoutDecision {
  id: string;
  receivedAt: string;
  decisionDate: string | null;
  office: string | null;
  refundAmountEur: number | null;
  /** Empty unless the rows add up to the approved amount. */
  periods: PayoutPeriod[];
  /** Verified by the law firm, or "unverified"; null when not a DRV decision. */
  formalDeadline: {
    status: 'verified' | 'passed' | 'unverified';
    date: string | null;
  } | null;
  /** The review date we ask for; separate from the formal deadline. */
  clientReviewBy: string;
  reviewOutcome: 'confirmed' | 'disputed' | null;
  reviewedAt: string | null;
  hasDocument: boolean;
  pageCount: number | null;
  /** Further decision after an earlier payout; null for a first refund. */
  award: {
    priorEur: number;
    totalEur: number;
    /** The newly payable amount. */
    additionalEur: number;
  } | null;
}

export interface ReportFile {
  id: string;
  name: string;
  size: number | null;
}

/** Unfinished "Report a missing period or amount". */
export interface ReportDraft {
  description: string;
  noEvidence: boolean;
  files: ReportFile[];
}

export interface PayoutReport {
  id: string;
  decisionId: string | null;
  createdAt: string | null;
  status: string;
  description: string;
  evidence: 'received' | 'needed';
  files: ReportFile[];
}

export interface BreakdownRow {
  kind: 'refund' | 'fee' | 'deregistration' | 'not_returned' | 'total';
  label: string;
  amount: string;
  value: number;
}

export interface RefundBreakdown {
  rows: BreakdownRow[];
  /** Who receives the service fee; null for a small refund. */
  allocation: { serviceFee: string; lawFirm: string; atlaes: string } | null;
}

export type PayoutAccount = NormalizedAccount;

export type PayoutRoute = 'A' | 'B' | 'C';

export interface PayoutRelease {
  id: string;
  status: 'open' | 'signed' | 'cancelled';
  valueDate: string;
  amountReceivedEur: number;
  /** null while staff check the figures (blocker `figures_check`). */
  breakdown: RefundBreakdown | null;
  /** The client's own EUR account at a SEPA bank is on file. */
  sepaReady: boolean;
  account: PayoutAccount | null;
  prefill: PayoutAccount;
  route: PayoutRoute | null;
  routeChoice: { currency: string; quote?: PayoutQuote | null } | null;
  reviewRequired: boolean;
  signedAt: string | null;
  zeDocumentNumber: string | null;
  delay: PayoutDelay | null;
  /** A further refund on the case, after an earlier payout. */
  additional: boolean;
  blockers: string[];
}

export interface PayoutTask {
  kind:
    | 'review_decision'
    | 'release_refund'
    | 'upload_decision'
    | 'confirm_receipt';
  id: string;
  title: string;
  dueDate: string | null;
  href: string;
}

export interface PayoutState {
  claimId: string;
  /** 'direct_to_client': the DRV pays the client, no payout steps. */
  payoutRoute: 'escrow' | 'direct_to_client';
  client: { firstName: string | null; lastName: string | null };
  tasks: PayoutTask[];
  decision: PayoutDecision | null;
  release: PayoutRelease | null;
  reportDraft: ReportDraft | null;
  /** Latest submitted report; documents can be added at any time. */
  report: PayoutReport | null;
  /** Funds are in but no verified decision: upload it or say it is missing. */
  decisionRequest: {
    open: boolean;
    uploadedAt: string | null;
    /** Our team rejected the last upload: not the refund decision. */
    rejectedAt: string | null;
    notReceivedAt: string | null;
  };
  /** GPR journey of 18 Dec 2026; CompanyPension keeps the earlier one. */
  gated: boolean;
  /** After signing: where the payout stands. */
  transfer: PayoutTransfer | null;
  /** Every payout of the case; empty while there is only one. */
  history: RefundHistoryEntry[];
  /** The refunds of an account that has more than one; else empty. */
  cases?: PayoutCaseChoice[];
  /** Nobody said which of them is meant: the client chooses first. */
  choose?: boolean;
  /** Another claim of the account with a payout; the open one first. */
  otherPayout?: {
    claimId: string;
    service: 'gpr' | 'company_pension';
    /** The client still has to authorise it. */
    open: boolean;
  } | null;
}

export interface PayoutCaseChoice {
  claimId: string;
  name: string;
  /** A survivor's claim: the insured person. */
  insuredName: string | null;
  receivedOn: string;
  /** null while staff check the figures. */
  amountEur: number | null;
  open: boolean;
}

export interface RefundHistoryEntry {
  releaseId: string;
  additional: boolean;
  decisionDate: string | null;
  /** null while staff check the figures. */
  amountEur: number | null;
  /** What the client still has to do; null once signed. */
  open: 'review' | 'release' | null;
  transfer: PayoutTransfer | null;
}

/** Why the payout takes longer and when the next update comes. */
export interface PayoutDelay {
  reason: string;
  updateBy: string;
}

/** Handover v1.6: "Report a problem" options (Figma H02). */
export type PayoutProblem = 'not_received' | 'returned' | 'other';

export interface PaymentConfirmation {
  part: number;
  amount: number;
  currency: string;
  reference: string;
  transferDate: string;
  /** Managed conversion: units of the currency per euro. */
  rate: number | null;
  chargesEur: number | null;
  /** Handover v1.6: proof of payment, next to the payment summary. */
  proof?: boolean;
}

export interface PayoutTransfer {
  releaseId: string;
  route: PayoutRoute | null;
  /**
   * Direct: queued → part_sent (two transfers) → sent.
   * TransferMate: queued → funding → sent.
   */
  stage: 'queued' | 'part_sent' | 'funding' | 'sent';
  sentOn: string | null;
  amountSent: number | null;
  currency: string;
  expectedArrival: string | null;
  hasReceipt: boolean;
  receiptStatus: 'confirmed' | 'not_received' | null;
  receiptStatusOn: string | null;
  signedAt: string | null;
  amountEur: number;
  /** Not in it: missing after an earlier transfer came back. */
  notReturnedEur?: number;
  bank: string | null;
  accountEnding: string | null;
  payoutCurrency: string | null;
  fundedOn: string | null;
  parts: {
    part: number;
    amount: number;
    sentOn: string | null;
    reference: string | null;
  }[];
  /** Published by staff; anything else stays private. */
  confirmations: PaymentConfirmation[];
  /** Handover v1.6: the summary the platform saved in the account. */
  summary?: 'payment' | 'exchange_payment' | null;
  confirmed: boolean;
  confirmedOn: string | null;
  delay: PayoutDelay | null;
}

/**
 * Managed conversion: the agreed cost, and an illustration from the ECB
 * reference rate. The illustration is null where there is no current rate;
 * the method works the same without it.
 */
export interface PayoutQuote {
  currency: string;
  amountEur: number;
  tier: number;
  costEur: number;
  rateDate: string | null;
  /** Units of `currency` per euro, before and after the conversion cost. */
  referenceRate: number | null;
  clientRate: number | null;
  estimate: number | null;
  quotedAt: string;
}

/** Screen 3: where the refund can go and how. */
export interface PayoutOptions extends MethodPlan {
  amountEur: number;
  destination: Destination | null;
  saved: { bank: string; lastFour: string | null } | null;
  quote: PayoutQuote | null;
}

export interface ZeSection {
  heading?: string;
  lines: string[];
}

export interface ZePreview {
  /** null while something is missing (`blockers`). */
  text: { german: ZeSection[]; english: ZeSection[] } | null;
  /** Identifies this exact text; sent back with the signature. */
  version: string | null;
  blockers: string[];
  /** The agreed conversion cost is another one than before. */
  termsChanged: boolean;
  quote: PayoutQuote | null;
  twoTransfers: boolean;
}

/** Handover ch. 08, "Your refund documents". */
export type RefundDocumentKind =
  | 'decision'
  | 'instruction'
  | 'summary'
  | 'confirmation';
export interface RefundDocument {
  kind: RefundDocumentKind;
  name: string;
}

const BASE = '/account/payout';
const forClaim = (claim: string | null) => ({
  params: claim ? { claim } : undefined,
});

export const payoutApi = {
  /** `claim`: one of the client's refunds (404 when it is not theirs). */
  async getState(claim: string | null = null): Promise<PayoutState> {
    const { data } = await apiClient.get(BASE, forClaim(claim));
    return data as PayoutState;
  },
  async decisionDocumentUrl(
    decisionId: string,
    download = false
  ): Promise<string | null> {
    const { data } = await apiClient.get(
      `${BASE}/decision/${decisionId}/document`,
      { params: download ? { download: 1 } : undefined }
    );
    return (data?.url as string | null) ?? null;
  },
  async confirmDecision(decisionId: string): Promise<void> {
    await apiClient.post(`${BASE}/decision/${decisionId}/confirm`);
  },
  async saveReportDraft(
    decisionId: string,
    draft: { description: string; noEvidence: boolean }
  ): Promise<void> {
    await apiClient.put(`${BASE}/decision/${decisionId}/report-draft`, draft);
  },
  async uploadReportFile(
    decisionId: string,
    file: File,
    onProgress: (percent: number) => void
  ): Promise<ReportFile> {
    const form = new FormData();
    form.append('file', file);
    const { data } = await apiClient.post(
      `${BASE}/decision/${decisionId}/report-draft/files`,
      form,
      {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (e) =>
          onProgress(e.total ? Math.round((e.loaded / e.total) * 100) : 0),
      }
    );
    return data.file as ReportFile;
  },
  async removeReportFile(decisionId: string, fileId: string): Promise<void> {
    await apiClient.delete(
      `${BASE}/decision/${decisionId}/report-draft/files/${fileId}`
    );
  },
  /** Submits the draft; its files are already uploaded. */
  async submitReport(
    decisionId: string,
    report: { description: string; noEvidence: boolean }
  ): Promise<void> {
    const form = new FormData();
    form.append('description', report.description);
    form.append('noEvidence', String(report.noEvidence));
    await apiClient.post(`${BASE}/decision/${decisionId}/report`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  async addReportDocuments(reportId: string, files: File[]): Promise<void> {
    const form = new FormData();
    files.forEach((f) => form.append('files', f));
    await apiClient.post(`${BASE}/report/${reportId}/documents`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  /** Resolves with field errors on 422 instead of throwing. */
  async saveBank(
    releaseId: string,
    route: PayoutRoute,
    input: ReleaseBankInput
  ): Promise<{
    ok: boolean;
    errors: ReleaseBankErrors;
    release: PayoutRelease;
  }> {
    const res = await apiClient.put(
      `${BASE}/release/${releaseId}/bank`,
      { route, ...input },
      {
        validateStatus: (s) => s === 200 || s === 422,
      }
    );
    return {
      ok: !!res.data?.success,
      errors: (res.data?.errors as ReleaseBankErrors) ?? {},
      release: res.data?.release as PayoutRelease,
    };
  },
  async options(releaseId: string): Promise<PayoutOptions> {
    const { data } = await apiClient.get(
      `${BASE}/release/${releaseId}/options`
    );
    return data as PayoutOptions;
  },
  async chooseDestination(
    releaseId: string,
    destination: Destination
  ): Promise<PayoutOptions> {
    const { data } = await apiClient.put(
      `${BASE}/release/${releaseId}/destination`,
      destination
    );
    return data as PayoutOptions;
  },
  async zePreview(releaseId: string): Promise<ZePreview> {
    const { data } = await apiClient.get(`${BASE}/release/${releaseId}/ze`);
    return data as ZePreview;
  },
  /** The unsigned instruction as a PDF (object URL). */
  /** `version`: the text on screen, so the PDF shows the same one. */
  async zeDraftUrl(releaseId: string, version: string): Promise<string> {
    const res = await apiClient.get(
      `${BASE}/release/${releaseId}/ze-draft.pdf`,
      { responseType: 'blob', params: { version } }
    );
    return URL.createObjectURL(res.data as Blob);
  },
  async sign(
    releaseId: string,
    signature: string,
    version: string
  ): Promise<{ release: PayoutRelease; url: string | null }> {
    const { data } = await apiClient.post(`${BASE}/release/${releaseId}/sign`, {
      signature,
      version,
      confirmed: true,
    });
    return {
      release: data.release as PayoutRelease,
      url: (data.url as string) ?? null,
    };
  },
  /** Every page of the letter; several files are merged into one PDF. */
  async uploadDecision(
    files: File[],
    claim: string | null = null
  ): Promise<void> {
    const form = new FormData();
    files.forEach((f) => form.append('file', f));
    await apiClient.post(`${BASE}/decision-upload`, form, {
      ...forClaim(claim),
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  async decisionNotReceived(claim: string | null = null): Promise<void> {
    await apiClient.post(
      `${BASE}/decision-not-received`,
      undefined,
      forClaim(claim)
    );
  },
  async confirmReceipt(
    releaseId: string,
    status: 'confirmed' | 'not_received',
    report: { problem?: PayoutProblem; note?: string } = {}
  ): Promise<void> {
    await apiClient.post(`${BASE}/release/${releaseId}/receipt`, {
      status,
      ...(status === 'not_received' ? report : {}),
    });
  },
  async refundDocuments(releaseId: string): Promise<RefundDocument[]> {
    const { data } = await apiClient.get(
      `${BASE}/release/${releaseId}/documents`
    );
    return data.documents as RefundDocument[];
  },
  async refundDocumentUrl(
    releaseId: string,
    kind: RefundDocumentKind
  ): Promise<string | null> {
    const { data } = await apiClient.get(
      `${BASE}/release/${releaseId}/documents/${kind}`
    );
    return (data?.url as string | null) ?? null;
  },
  /** All documents of one payout as a ZIP. */
  async refundDocumentsZip(releaseId: string): Promise<Blob> {
    const res = await apiClient.get(
      `${BASE}/release/${releaseId}/documents.zip`,
      { responseType: 'blob' }
    );
    return res.data as Blob;
  },
  async transferReceiptUrl(
    releaseId: string,
    part = 1,
    kind: 'summary' | 'proof' = 'summary'
  ): Promise<string | null> {
    const { data } = await apiClient.get(
      `${BASE}/release/${releaseId}/transfer-receipt`,
      { params: kind === 'proof' ? { part, kind } : { part } }
    );
    return (data?.url as string | null) ?? null;
  },
  /** Signed ZE: presigned URL, or a blob URL when S3 presigning is off. */
  async signedZeUrl(releaseId: string): Promise<string | null> {
    const res = await apiClient.get(`${BASE}/release/${releaseId}/ze.pdf`, {
      responseType: 'blob',
    });
    const blob = res.data as Blob;
    if (blob.type === 'application/pdf') return URL.createObjectURL(blob);
    const json = JSON.parse(await blob.text()) as { url?: string };
    return json.url ?? null;
  },
};

export default payoutApi;
