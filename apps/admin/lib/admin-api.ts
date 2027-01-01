import apiClient from './api';
import type {
  ClaimListExtras,
  ClaimWork,
  claimsQuery,
} from './claims-view-rules';
import type { DeregistrationCharge } from './deregistration-charge-rules';
import type {
  CaseEventEntry,
  CorrespondenceItem,
  LawFirmMembership,
  LawFirmRights,
  LawFirmSummary,
} from './law-firm-api';

export type ClaimHandlingRoute = 'direct' | 'law_firm';
export type ClaimPayoutTarget = 'client' | 'law_firm';
export type ClaimPensionType = 'public' | 'private';
// Which product a claim is (backend: ClaimCaseType). vbl_refund = VBL/ZVK
// public-sector refund, bav_cashout = bAV Abfindung, drv_refund = DRV
// contribution refund from the GPR app.
export type ClaimCaseType = 'vbl_refund' | 'bav_cashout' | 'drv_refund';

export const CASE_TYPE_LABELS: Record<ClaimCaseType, string> = {
  vbl_refund: 'Public refund',
  bav_cashout: 'bAV cash-out',
  drv_refund: 'DRV refund',
};

/** VBL bank-details step: the client asked us to open a free EUR account. */
export interface EurAccountRequest {
  phone: string;
  consent: boolean;
  requestedAt?: string;
}

// Why a submitted claim waits for ops (backend: ClaimSubmissionHold).
export type ClaimSubmissionHold =
  | 'awaiting_provider_data'
  | 'manual_submission_required'
  | 'package_generation_failed'
  | 'withdrawal_received';

/** ATLAES check before the law firm (backend claim-review.ts). */
export type ClaimReviewStatus = 'pending' | 'changes_requested' | 'approved';
export const REVIEW_STATUS_LABELS: Record<ClaimReviewStatus, string> = {
  pending: 'To check',
  changes_requested: 'Correction requested',
  approved: 'Checked',
};

export const SUBMISSION_HOLD_LABELS: Record<ClaimSubmissionHold, string> = {
  awaiting_provider_data: 'Waiting for provider data',
  manual_submission_required: 'Manual submission required',
  package_generation_failed: 'Package generation failed',
  withdrawal_received: 'Withdrawal (Widerruf) received',
};

export interface ClaimListItem {
  id: string;
  userId: string;
  status: string;
  workflowState: string;
  claimType: string | null;
  caseType: ClaimCaseType;
  applicantName: string | null;
  applicantEmail: string | null;
  paymentStatus: string | null;
  pensionType: ClaimPensionType | null;
  handlingRoute: ClaimHandlingRoute;
  lawFirmRef: string | null;
  lawFirmCaseState: string | null;
  pensionProvider: string | null;
  submissionHold: ClaimSubmissionHold | null;
  submissionHoldReason: string | null;
  /** ATLAES check before the law firm (null = not on that route). */
  reviewStatus: ClaimReviewStatus | null;
  fileFrom: string | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** View, stage and next step (missing while the API is being updated). */
  work?: ClaimWork;
}

export interface ClaimDetail {
  id: string;
  userId: string;
  applicationId: string | null;
  caseType: ClaimCaseType;
  status: string;
  workflowState: string;
  completedSteps: Record<string, boolean>;
  claimType: string | null;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  gender: string | null;
  placeOfBirth: string | null;
  nationality: string | null;
  passportNumber: string | null;
  passportIssueDate: string | null;
  passportExpiryDate: string | null;
  currentAddressLine1: string | null;
  currentAddressLine2: string | null;
  currentCity: string | null;
  currentPostalCode: string | null;
  currentCountry: string | null;
  svNummer: string | null;
  pensionProvider: string | null;
  stageDetails: Record<string, string> | null;
  germanStreet: string | null;
  germanPostalCode: string | null;
  germanCity: string | null;
  moveOutDate: string | null;
  abmeldungMethod: string | null;
  deregistrationServiceRequested: boolean | null;
  preferredCurrency: string | null;
  accountHolderName: string | null;
  bankName: string | null;
  accountNumber: string | null;
  bsb: string | null;
  swiftBic: string | null;
  iban: string | null;
  bankStreet: string | null;
  bankCity: string | null;
  bankPostalCode: string | null;
  bankCountry: string | null;
  eurAccountRequest: EurAccountRequest | null;
  signatureId: string | null;
  signatureCompletedAt: string | null;
  identityFormDownloadedAt: string | null;
  certifyingAuthority: string | null;
  identityCertifyingAuthority: string | null;
  identityVerifiedAt: string | null;
  confirmationAccuracyAccepted: boolean | null;
  confirmationAuthorizationAccepted: boolean | null;
  /** Terms & Conditions version the client last agreed to (claim start or
   * submit), when, and from which address (migration 0047). */
  termsVersion: string | null;
  termsAcceptedAt: string | null;
  termsAcceptedIp: string | null;
  paymentStatus: string | null;
  stripePaymentId: string | null;
  paidAt: string | null;
  serviceFee: string | null;
  submittedAt: string | null;
  pdfS3Key: string | null;
  lettershopSubmissionId: string | null;
  // Product + bAV cash-out intake
  pensionType: ClaimPensionType | null;
  salutation: string | null;
  taxId: string | null;
  healthInsuranceEndDate: string | null;
  employerName: string | null;
  /** GPR: every employer the client named, the last one first. */
  employerNames?: string[];
  employmentEndDate: string | null;
  employerPersonnelNumber: string | null;
  bavProviderName: string | null;
  bavDurchfuehrungsweg: string | null;
  bavContractReferenceLabel: string | null;
  bavContractReference: string | null;
  drvRefundReceived: boolean | null;
  drvOffice: string | null;
  drvDecisionDate: string | null;
  bavStatementType: string | null;
  bavStatementDate: string | null;
  bavBenefitForm: string | null;
  bavBenefitAmount: string | null;
  bavAddresseeType: string | null;
  bavRecipientName: string | null;
  bavRecipientStreet: string | null;
  bavRecipientPostalCode: string | null;
  bavRecipientCity: string | null;
  bavRecipientDepartment: string | null;
  bavRecipientRef: string | null;
  bavRecipientCountry: string | null;
  bavProviderFormTitle: string | null;
  // Health insurance (bAV only)
  healthInsuranceType: string | null;
  healthInsuranceProviderName: string | null;
  healthInsuranceProviderAddress: string | null;
  healthInsuranceNumber: string | null;
  // Handling route (ops decision)
  handlingRoute: ClaimHandlingRoute | null;
  handlingRouteSetAt: string | null;
  handlingRouteSetBy: string | null;
  payoutTarget: ClaimPayoutTarget | null;
  lawFirmRef: string | null;
  // Law-firm assignment + the firm's case state (portal)
  lawFirmId: string | null;
  lawFirmAssignedAt: string | null;
  lawFirmCaseState: string | null;
  lawFirmDownloadedAt: string | null;
  lawFirmSubmittedAt: string | null;
  lawFirmSubmissionChannel: string | null;
  lawFirmResponseAt: string | null;
  lawFirmClosedAt: string | null;
  // Release to the firm (visible from release until 24 h after the firm
  // saves its submission date; ops can re-release for 24 h).
  lawFirmReleasedAt: string | null;
  /** Stopped after the download: the firm sees “Versand gesperrt”. */
  lawFirmStoppedAt: string | null;
  lawFirmRereleasedUntil: string | null;
  copyPdfS3Key: string | null;
  // Submission hold (nothing goes out until ops resolve it)
  submissionHold: ClaimSubmissionHold | null;
  submissionHoldReason: string | null;
  submissionHoldAt: string | null;
  reviewStatus: ClaimReviewStatus | null;
  reviewStatusAt: string | null;
  fileFrom: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClaimDocument {
  id: string;
  claimId: string;
  documentId: string;
  documentRole: string;
  createdAt: string;
  /** Closed case: not open to the signed-in case manager. */
  restricted?: boolean;
  document?: {
    id: string;
    fileName: string;
    fileType: string;
    s3Key: string;
    status: string | null;
  };
}

export interface WorkflowEntry {
  id: string;
  claimId: string;
  state: string;
  previousState: string | null;
  triggeredBy: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export interface ClaimStats {
  total: number;
  draft: number;
  ready: number;
  submitted: number;
  processing: number;
  completed: number;
  rejected: number;
  lawFirm: number;
}

export interface ClaimDetailResponse {
  claim: ClaimDetail;
  documents: ClaimDocument[];
  workflow: WorkflowEntry[];
  userInfo: {
    email: string;
    firstName: string | null;
    lastName: string | null;
  } | null;
  withdrawal?: ClaimWithdrawal | null;
  /** Null while the case is open. */
  closedCase?: ClosedCase | null;
}

/** A closed case is restricted for case managers. */
export interface ClosedCase {
  reason: 'completed' | 'rejected' | 'withdrawn';
  /** A manager gave the ordinary access back for this case. */
  access: { at: string; by: string | null; reason: string } | null;
}

/** The client's withdrawal from the contract (Widerruf). */
export interface ClaimWithdrawal {
  receivedAt: string;
  contractDate: string | null;
  days: number | null;
  withinWindow: boolean | null;
  /** From before the platform: staff check the old mandate's date. */
  oldMandate: boolean;
  /** A manager found it not effective: the claim goes on. */
  notEffective: { at: string; by: string | null; reason: string } | null;
}

// Admin API functions

export async function getStats(): Promise<ClaimStats> {
  const { data } = await apiClient.get('/admin/stats');
  return data.stats;
}

export type ClaimSort = 'submittedAt' | 'updatedAt' | 'createdAt' | 'next';

export async function getClaims(
  params: ReturnType<typeof claimsQuery>
): Promise<
  ClaimListExtras & {
    claims: ClaimListItem[];
    total: number;
    page: number;
    limit: number;
  }
> {
  const { data } = await apiClient.get('/admin/claims', { params });
  return data;
}

export async function getClaimDetail(id: string): Promise<ClaimDetailResponse> {
  const { data } = await apiClient.get(`/admin/claims/${id}`);
  return data;
}

/**
 * A change after which less money of a decision is missing, or (`carried`)
 * an award whose money came with the payout of another decision.
 */
export interface AwardChange {
  decisionId: string;
  decisionDate: string | null;
  what: 'amount' | 'award' | 'date' | 'rest' | 'carried';
  from: string;
  to: string;
  by: string | null;
  at: string | null;
  note?: string | null;
}

/** What a manager confirms before a claim is completed (409), or null. */
export function changesToConfirm(
  error: unknown
): { changes: AwardChange[]; key: string } | null {
  const data = (
    error as {
      response?: {
        data?: { code?: string; changes?: AwardChange[]; key?: string };
      };
    } | null
  )?.response?.data;
  return data?.code === 'changes_to_confirm' && data.changes && data.key
    ? { changes: data.changes, key: data.key }
    : null;
}

export async function updateClaimStatus(
  id: string,
  status: string,
  note?: string,
  /** GPR "Mark completed": the key of the changes the manager checked. */
  confirmedChanges?: string
): Promise<ClaimDetail> {
  const { data } = await apiClient.put(`/admin/claims/${id}/status`, {
    status,
    note,
    confirmedChanges,
  });
  return data.claim;
}

export interface ClaimRoutingInput {
  handlingRoute: ClaimHandlingRoute;
  payoutTarget?: ClaimPayoutTarget | null;
  lawFirmRef?: string | null;
  note?: string;
}

export async function setClaimRouting(
  id: string,
  input: ClaimRoutingInput
): Promise<ClaimDetail> {
  const { data } = await apiClient.put(`/admin/claims/${id}/routing`, input);
  return data.claim;
}

export async function getPackageDownloadUrl(
  id: string
): Promise<{ pdfS3Key: string; downloadUrl: string | null }> {
  const { data } = await apiClient.get(`/admin/claims/${id}/package`);
  return data;
}

/** bAV package or VBL L203 (templateId/signer are null for the L203). */
export async function regeneratePackage(id: string): Promise<{
  pdfS3Key: string;
  downloadUrl: string | null;
  templateId: string | null;
  signer: string | null;
  copyS3Key: string | null;
  missingPlaceholders: string[];
  sentToLettershop: boolean;
}> {
  const { data } = await apiClient.post(
    `/admin/claims/${id}/package/regenerate`
  );
  return data;
}

/** Release (or release again) a law-firm case to the firm. */
export async function releaseClaimToFirm(
  id: string
): Promise<{ releasedAt: string }> {
  const { data } = await apiClient.post(`/admin/claims/${id}/law-firm/release`);
  return data;
}

/** Make a case the firm already submitted visible again for 24 hours. */
export async function rereleaseClaimToFirm(
  id: string
): Promise<{ rereleasedUntil: string }> {
  const { data } = await apiClient.post(
    `/admin/claims/${id}/law-firm/rerelease`
  );
  return data;
}

export interface PostingDateCorrection {
  previousDate: string;
  correctedDate: string;
  nextClientUpdateDue: string | null;
  /** The next client date was already promised in a sent e-mail. */
  promiseKept: boolean;
  draftsRebuilt: number;
  /** Edited drafts, blocked until someone checked their dates. */
  draftsToCheck: number;
}

/** Edited e-mail drafts that a posting-date correction would flag. */
export async function getEditedPostingDrafts(id: string): Promise<number> {
  const { data } = await apiClient.get(
    `/admin/claims/${id}/law-firm/posting-date`
  );
  return data.editedDrafts;
}

/** Correct the posting date the firm recorded; does not reopen the case. */
export async function correctPostingDate(
  id: string,
  input: { date: string; reason: string }
): Promise<PostingDateCorrection> {
  const { data } = await apiClient.post(
    `/admin/claims/${id}/law-firm/posting-date`,
    input
  );
  return data;
}

export interface BavRecipientInput {
  addresseeType: 'employer' | 'provider';
  name: string;
  department?: string | null;
  street: string;
  postalCode: string;
  city: string;
  country?: string | null;
  reference?: string | null;
  saveToProviderMatrix?: boolean;
}

export interface BavRecipientResult {
  claim: ClaimDetail;
  provider: { id: string; name: string } | null;
  packageResult: {
    generated: boolean;
    error?: string;
    pdfS3Key?: string;
    sentToLettershop: boolean;
  } | null;
}

/** Ops enter the bAV letter recipient; a submitted claim gets its package. */
export async function saveBavRecipient(
  id: string,
  input: BavRecipientInput
): Promise<BavRecipientResult> {
  const { data } = await apiClient.put(
    `/admin/claims/${id}/bav-recipient`,
    input
  );
  return data;
}

/** Close a hold handled outside the system (e.g. manual VddB submission). */
export async function resolveSubmissionHold(
  id: string,
  note: string
): Promise<ClaimDetail> {
  const { data } = await apiClient.post(
    `/admin/claims/${id}/submission-hold/resolve`,
    { note }
  );
  return data.claim;
}

/** Managers only: the client's withdrawal was not effective. */
export async function markWithdrawalNotEffective(
  id: string,
  reason: string
): Promise<void> {
  await apiClient.post(`/admin/claims/${id}/withdrawal/not-effective`, {
    reason,
  });
}

/** Managers only: ordinary access for case managers to one closed case. */
export async function restoreClosedCaseAccess(
  id: string,
  reason: string
): Promise<void> {
  await apiClient.post(`/admin/claims/${id}/closed-access`, { reason });
}

export async function endClosedCaseAccess(id: string): Promise<void> {
  await apiClient.delete(`/admin/claims/${id}/closed-access`);
}

export async function addNote(id: string, note: string): Promise<void> {
  await apiClient.post(`/admin/claims/${id}/notes`, { note });
}

export async function getDocumentDownloadUrl(
  claimId: string,
  docId: string
): Promise<{ downloadUrl: string | null; fileName: string; fileType: string }> {
  const { data } = await apiClient.get(
    `/admin/claims/${claimId}/documents/${docId}/download`
  );
  return data;
}

// ============================================================
// Law firm (ops side)
// ============================================================

export async function getClaimCorrespondence(
  id: string
): Promise<{ correspondence: CorrespondenceItem[]; events: CaseEventEntry[] }> {
  const { data } = await apiClient.get(`/admin/claims/${id}/correspondence`);
  return data;
}

export async function getCorrespondenceDownloadUrl(
  claimId: string,
  corrId: string
): Promise<{ downloadUrl: string | null; fileName: string; fileType: string }> {
  const { data } = await apiClient.get(
    `/admin/claims/${claimId}/correspondence/${corrId}/download`
  );
  return data;
}

export async function getLawFirms(): Promise<LawFirmSummary[]> {
  const { data } = await apiClient.get('/admin/law-firms');
  return data.firms;
}

export interface LawFirmMemberRow extends LawFirmMembership {
  email: string;
  firstName: string | null;
  lastName: string | null;
  invitedBy: string | null;
}

export async function getLawFirmMembers(
  firmId: string
): Promise<{ firm: LawFirmSummary; members: LawFirmMemberRow[] }> {
  const { data } = await apiClient.get(`/admin/law-firms/${firmId}/members`);
  return data;
}

export async function inviteLawFirmMember(
  firmId: string,
  input: {
    email: string;
    firstName: string;
    lastName: string;
    role?: 'member' | 'firm_admin';
    /** New or returning member only; payouts are set separately. */
    rights?: Omit<LawFirmRights, 'payouts'>;
  }
): Promise<LawFirmMembership & { email: string; magicLinkUrl?: string }> {
  const { data } = await apiClient.post(
    `/admin/law-firms/${firmId}/members`,
    input
  );
  return data.member;
}

export async function setLawFirmMemberRights(
  firmId: string,
  memberId: string,
  rights: Partial<LawFirmRights>
): Promise<LawFirmMembership> {
  const { data } = await apiClient.patch(
    `/admin/law-firms/${firmId}/members/${memberId}/rights`,
    rights
  );
  return data.member;
}

export async function removeLawFirmMember(
  firmId: string,
  memberId: string
): Promise<void> {
  await apiClient.delete(`/admin/law-firms/${firmId}/members/${memberId}`);
}

// ============================================================
// Ops home
// ============================================================

export interface AttentionItem {
  id: string;
  claimantName: string | null;
  email: string | null;
  pensionType: string | null;
  caseType: ClaimCaseType;
  status: string | null;
  handlingRoute: string;
  lawFirmCaseState: string | null;
  lawFirmRef: string | null;
  paymentStatus: string | null;
  submittedAt: string | null;
  updatedAt: string | null;
  ageDays: number;
}

export interface ActivityItem {
  id: string;
  claimId: string;
  claimantName: string | null;
  state: string;
  previousState: string | null;
  triggeredBy: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string | null;
}

export interface AdminOverview {
  attention: {
    submitted: AttentionItem[];
    responses: AttentionItem[];
    missingPackage: AttentionItem[];
    paymentIssues: AttentionItem[];
  };
  activity: ActivityItem[];
  counts: {
    submitted: number;
    processing: number;
    lawFirm: number;
    completedThisWeek: number;
  };
}

export async function getOverview(): Promise<AdminOverview> {
  const { data } = await apiClient.get('/admin/overview');
  return data;
}

// ------------------------------------------------------------ integrations

export type IntegrationKeySource = 'admin' | 'env' | 'none';

export interface LexofficeStatus {
  source: IntegrationKeySource;
  last4: string | null;
  companyName: string | null;
  updatedAt: string | null;
  updatedByEmail: string | null;
  baseUrl: string;
}

export interface LexofficeTestResult {
  source: IntegrationKeySource;
  ok: boolean;
  companyName: string | null;
  error: string | null;
}

export async function getLexofficeStatus(): Promise<LexofficeStatus> {
  const { data } = await apiClient.get('/admin/integrations/lexoffice');
  return data;
}

export async function setLexofficeKey(
  apiKey: string
): Promise<LexofficeStatus> {
  const { data } = await apiClient.put('/admin/integrations/lexoffice', {
    apiKey,
  });
  return data;
}

export async function removeLexofficeKey(): Promise<LexofficeStatus> {
  const { data } = await apiClient.delete('/admin/integrations/lexoffice');
  return data;
}

export async function testLexoffice(): Promise<LexofficeTestResult> {
  const { data } = await apiClient.post('/admin/integrations/lexoffice/test');
  return data;
}

// ------------------------------------------------------------ V0901 answers

export type V0901AnswerKey =
  | 'insuranceRecordIssued'
  | 'insuranceRecordCorrect'
  | 'foreignContributions'
  | 'currentlyInsuredAbroad'
  | 'germanBenefitsReceived';

export interface V0901AnswerView {
  key: V0901AnswerKey;
  number: string;
  field: string;
  textDe: string;
  label: string;
  defaultValue: boolean;
  override: boolean | null;
  effective: boolean;
}

export interface V0901AnswersState {
  applicable: boolean;
  frozen: boolean;
  packGeneratedAt: string | null;
  questions: V0901AnswerView[];
}

export async function getV0901Answers(
  claimId: string
): Promise<V0901AnswersState> {
  const { data } = await apiClient.get(
    `/admin/claims/${claimId}/v0901-answers`
  );
  return data;
}

/** true/false sets an override, null resets the question to its default. */
export async function setV0901Answers(
  claimId: string,
  answers: Partial<Record<V0901AnswerKey, boolean | null>>
): Promise<V0901AnswersState> {
  const { data } = await apiClient.put(
    `/admin/claims/${claimId}/v0901-answers`,
    answers
  );
  return data;
}

export type DrvPackSex = 'male' | 'female' | 'diverse' | 'none';

export interface DrvPackDataValues {
  vsnr: string | null;
  sex: DrvPackSex | null;
  germanContributionMonths: number | null;
  moveOutDate: string | null;
  germanStreet: string | null;
  germanPostalCode: string | null;
  germanCity: string | null;
}

export interface DrvPackDataState {
  applicable: boolean;
  frozen: boolean;
  frozenReason: string | null;
  values: DrvPackDataValues;
  /** Survivor pack: all but the sex is about the late spouse. */
  lateSpouseIsInsured?: boolean;
  /** Survivor pack: the day of leaving stays empty on purpose. */
  leftGermanyUnknown?: boolean;
  intake: { svNummer: string | null; gender: string | null };
  missing: string[];
  /** When ops allowed the pack without a VSNR, or null. */
  vsnrWaivedAt: string | null;
}

export async function getDrvPackData(
  claimId: string
): Promise<DrvPackDataState> {
  const { data } = await apiClient.get(
    `/admin/claims/${claimId}/drv-pack-data`
  );
  return data;
}

export async function setDrvPackData(
  claimId: string,
  values: Partial<DrvPackDataValues> & {
    vsnrWaived?: boolean;
    leftGermanyUnknown?: boolean;
  }
): Promise<DrvPackDataState> {
  const { data } = await apiClient.put(
    `/admin/claims/${claimId}/drv-pack-data`,
    values
  );
  return data;
}

/** What OCR read from a deregistration certificate ops attached. */
export interface AbmeldungRead {
  streetAddress: string | null;
  postalCode: string | null;
  city: string | null;
  moveOutDate: string | null;
}

export interface AbmeldungAttachResult {
  documentId: string;
  fileName: string;
  read: AbmeldungRead | null;
  /** Pack fields the upload filled (only empty ones are filled). */
  filled: Array<
    'germanStreet' | 'germanPostalCode' | 'germanCity' | 'moveOutDate'
  >;
  packNote: string | null;
  /** Whether the paid service still lacks its charge; null: not known. */
  charge: DeregistrationCharge | null;
}

/**
 * Attach the client's Abmeldebestätigung to a GPR claim. The client can
 * then download it in their account; OCR fills the empty pack fields.
 */
export async function uploadAbmeldung(
  claimId: string,
  file: File,
  /** ATLAES obtained it as the paid service. */
  paidService: boolean
): Promise<AbmeldungAttachResult> {
  const form = new FormData();
  form.append('file', file);
  form.append('paidService', String(paidService));
  const { data } = await apiClient.post(
    `/admin/claims/${claimId}/abmeldung`,
    form,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

export interface LateSpouseField {
  key: string;
  label: string;
  confirmed: string | null;
  deathCertificate: string | null;
  passport: string | null;
  differs: boolean;
}

export interface LateSpouseState {
  /** False: the survivor pack is built by the system. */
  packByHand?: boolean;
  /** False for every claim that is not a surviving-spouse claim. */
  applicable: boolean;
  fields: LateSpouseField[];
  causeUnknown: boolean;
  deathFromAccident: boolean | null;
  svNummer: string | null;
  placeOfDeath: string | null;
  passportNumber: string | null;
  marriageCertificateIssueDate: string | null;
  marriageDate: string | null;
  documents: {
    role: 'death_certificate' | 'deceased_passport' | 'marriage_certificate';
    documentId: string;
    fileName: string;
    fileType: string;
  }[];
  notes: string[];
  missing: string[];
}

export async function getLateSpouse(claimId: string): Promise<LateSpouseState> {
  const { data } = await apiClient.get(`/admin/claims/${claimId}/late-spouse`);
  return data;
}

export interface ClientDetailsValues {
  email: string | null;
  phone: string | null;
  currentAddressLine1: string | null;
  currentAddressLine2: string | null;
  currentPostalCode: string | null;
  currentCity: string | null;
  currentCountry: string | null;
}

export interface ClientDetailsState {
  values: ClientDetailsValues;
  /** Other claims on the same account, which share the e-mail. */
  otherClaimsOnAccount: number;
  packNote: string | null;
}

export async function getClientDetails(
  claimId: string
): Promise<ClientDetailsState> {
  const { data } = await apiClient.get(
    `/admin/claims/${claimId}/client-details`
  );
  return data;
}

export async function setClientDetails(
  claimId: string,
  values: Partial<ClientDetailsValues>
): Promise<ClientDetailsState> {
  const { data } = await apiClient.put(
    `/admin/claims/${claimId}/client-details`,
    values
  );
  return data;
}
