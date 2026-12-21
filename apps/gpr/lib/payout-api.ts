/**
 * Client payout flow API (`/api/account/payout/*`, backend
 * routes/payout.ts). Review the refund decision (Figma G02/G03), release
 * the refund (10/11/13), sign the payment instruction (12).
 */
import apiClient from './api';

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
  kind: 'refund' | 'fee' | 'deregistration' | 'total';
  label: string;
  amount: string;
  value: number;
}

export interface RefundBreakdown {
  rows: BreakdownRow[];
  /** Who receives the service fee; null for a small refund. */
  allocation: { serviceFee: string; lawFirm: string; atlaes: string } | null;
}

export interface PayoutAccount {
  accountHolder: string;
  bank: string;
  country: string;
  currency: string;
  iban?: string | null;
  bic?: string | null;
  accountNumber?: string | null;
  routingLabel?: string | null;
  routingValue?: string | null;
  taxId?: string | null;
  phone?: string | null;
}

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
  /** The client chose "Add bank details later" at intake. */
  bankDetailsDeferred?: boolean;
  route: PayoutRoute | null;
  routeChoice: { option: 1 | 2 | 3 } | null;
  reviewRequired: boolean;
  signedAt: string | null;
  zeDocumentNumber: string | null;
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
    notReceivedAt: string | null;
  };
  /** After signing: where the payout stands. */
  transfer: PayoutTransfer | null;
}

export interface PayoutTransfer {
  releaseId: string;
  route: PayoutRoute | null;
  /** queued → sent; TransferMate: queued → funding → sent. */
  stage: 'queued' | 'funding' | 'sent';
  sentOn: string | null;
  amountSent: number | null;
  currency: string;
  expectedArrival: string | null;
  hasReceipt: boolean;
  receiptStatus: 'confirmed' | 'not_received' | null;
}

export interface RouteOption {
  option: 1 | 2 | 3;
  route: PayoutRoute;
  available: boolean;
  costRate: number | null;
  costEur: number | null;
  estimatedTargetAmount: number | null;
  executedBy: string | null;
}

export interface RouteOptions {
  currency: string;
  amountAvailableEur: number;
  choiceNeeded: boolean;
  options: RouteOption[];
  referenceRate: { rate: number; date: string } | null;
}

export interface BankDetailsPayload {
  accountHolder: string;
  bank: string;
  country: string;
  currency: string;
  iban?: string | null;
  bic?: string | null;
  accountNumber?: string | null;
  routingNumber?: string | null;
  ifsc?: string | null;
  sortCode?: string | null;
  bsb?: string | null;
  transitNumber?: string | null;
  institutionNumber?: string | null;
  clabe?: string | null;
  taxId?: string | null;
  phone?: string | null;
}

export interface ZeSection {
  heading?: string;
  lines: string[];
}

export interface ZePreview {
  text: { german: ZeSection[]; english: ZeSection[] };
  blockers: string[];
}

const BASE = '/account/payout';

export const payoutApi = {
  async getState(): Promise<PayoutState> {
    const { data } = await apiClient.get(BASE);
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
    payload: BankDetailsPayload
  ): Promise<{
    ok: boolean;
    errors: Record<string, string>;
    release: PayoutRelease;
  }> {
    const res = await apiClient.put(
      `${BASE}/release/${releaseId}/bank`,
      payload,
      {
        validateStatus: (s) => s === 200 || s === 422,
      }
    );
    return {
      ok: !!res.data?.success,
      errors: (res.data?.errors as Record<string, string>) ?? {},
      release: res.data?.release as PayoutRelease,
    };
  },
  async routeOptions(releaseId: string): Promise<RouteOptions> {
    const { data } = await apiClient.get(`${BASE}/release/${releaseId}/routes`);
    return data as RouteOptions;
  },
  async chooseRoute(
    releaseId: string,
    option: 1 | 2 | 3
  ): Promise<{
    ok: boolean;
    needsEurAccount: boolean;
    errors: Record<string, string>;
    release: PayoutRelease;
  }> {
    const res = await apiClient.put(
      `${BASE}/release/${releaseId}/route`,
      { option },
      { validateStatus: (s) => s === 200 || s === 422 }
    );
    return {
      ok: !!res.data?.success,
      needsEurAccount: !!res.data?.needsEurAccount,
      errors: (res.data?.errors as Record<string, string>) ?? {},
      release: res.data?.release as PayoutRelease,
    };
  },
  async zePreview(releaseId: string): Promise<ZePreview> {
    const { data } = await apiClient.get(`${BASE}/release/${releaseId}/ze`);
    return data as ZePreview;
  },
  async sign(
    releaseId: string,
    signature: string
  ): Promise<{ release: PayoutRelease; url: string | null }> {
    const { data } = await apiClient.post(`${BASE}/release/${releaseId}/sign`, {
      signature,
      confirmed: true,
    });
    return {
      release: data.release as PayoutRelease,
      url: (data.url as string) ?? null,
    };
  },
  /** Every page of the letter; several files are merged into one PDF. */
  async uploadDecision(files: File[]): Promise<void> {
    const form = new FormData();
    files.forEach((f) => form.append('file', f));
    await apiClient.post(`${BASE}/decision-upload`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  async decisionNotReceived(): Promise<void> {
    await apiClient.post(`${BASE}/decision-not-received`);
  },
  async confirmReceipt(
    releaseId: string,
    status: 'confirmed' | 'not_received'
  ): Promise<void> {
    await apiClient.post(`${BASE}/release/${releaseId}/receipt`, { status });
  },
  async transferReceiptUrl(releaseId: string): Promise<string | null> {
    const { data } = await apiClient.get(
      `${BASE}/release/${releaseId}/transfer-receipt`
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
