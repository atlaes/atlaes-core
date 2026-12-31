import { apiClient } from './api';

// ============================================================
// Auth
// ============================================================

export interface MagicLinkResponse {
  message: string;
  magicLink?: string; // Returned in dev mode for easy testing
}

export interface VerifyMagicLinkResponse {
  message: string;
  user: { id: string; email: string; emailVerified: boolean };
  tokens: { accessToken: string; refreshToken: string };
  isNewUser: boolean;
}

export async function requestMagicLink(
  email: string,
  redirectUrl?: string
): Promise<MagicLinkResponse> {
  const { data } = await apiClient.post('/auth/magic-link/request', {
    email,
    redirectUrl,
  });
  return data;
}

export async function verifyMagicLink(
  token: string
): Promise<VerifyMagicLinkResponse> {
  const { data } = await apiClient.post('/auth/magic-link/verify', { token });
  return data;
}

// ============================================================
// Documents
// ============================================================

export interface DocumentUploadResponse {
  success: boolean;
  document: {
    id: string;
    fileName: string;
    fileType: string;
    fileSize: number;
    documentType: string | null;
    status: string;
    createdAt: string;
  };
  ocr: {
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    gender: string;
    placeOfBirth: string;
    nationality: string;
    passportNumber: string;
    passportIssueDate: string;
    passportExpiryDate: string;
    issuingCountry: string;
    mrz1?: string;
    mrz2?: string;
  } | null;
}

export async function uploadDocument(
  file: File,
  documentType: string
): Promise<DocumentUploadResponse> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('documentType', documentType);

  const { data } = await apiClient.post('/documents/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

// ============================================================
// Health Insurance Document Extraction (Task 15)
// ============================================================

export interface HealthInsuranceExtractionResponse {
  success: boolean;
  extraction: {
    details: {
      type: 'statutory' | 'private' | null;
      providerName: string | null;
      providerAddress: string | null;
      insuredSinceMonth: string | null;
      insuredSinceYear: string | null;
      placeOfBirth: string | null;
      countryOfBirth: string | null;
      insuranceNumber: string | null;
    };
    confidence: Record<string, number>;
    missingFields: string[];
    model: string;
  };
}

// ============================================================
// DRV refund decision (Erstattungsbescheid) extraction — bAV route A
// ============================================================

export interface DrvRefundDecisionExtractionResponse {
  success: boolean;
  extraction: {
    details: {
      drvOffice: string | null;
      decisionDate: string | null; // YYYY-MM-DD
      insuranceNumber: string | null;
      refundAmount: string | null;
      applicantName: string | null;
      isRefundDecision: boolean | null;
    };
    confidence: Record<string, number>;
    missingFields: string[];
    model: string;
  };
}

export async function extractDrvRefundDecision(
  file: File
): Promise<DrvRefundDecisionExtractionResponse> {
  const formData = new FormData();
  formData.append('file', file);

  const { data } = await apiClient.post(
    '/vbl/extract-drv-refund-decision',
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

export async function extractHealthInsuranceDocument(
  file: File
): Promise<HealthInsuranceExtractionResponse> {
  const formData = new FormData();
  formData.append('file', file);

  const { data } = await apiClient.post(
    '/vbl/extract-health-insurance-document',
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  );
  return data;
}

// ============================================================
// Signatures
// ============================================================

export interface SignatureUploadResponse {
  success: boolean;
  signature: {
    id: string;
    s3Key: string;
    createdAt: string;
  };
}

export async function uploadSignature(
  signatureData: string
): Promise<SignatureUploadResponse> {
  const { data } = await apiClient.post('/signatures/upload', {
    signatureData,
  });
  return data;
}

// ============================================================
// Claims
// ============================================================

export interface EurAccountRequest {
  phone: string;
  consent: boolean;
  requestedAt?: string;
}

export interface Claim {
  id: string;
  userId: string;
  status:
    | 'draft'
    | 'ready'
    | 'submitted'
    | 'processing'
    | 'completed'
    | 'rejected';
  workflowState: string;
  completedSteps: Record<string, boolean>;
  claimType?: string;
  // Personal
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  gender?: string;
  nationality?: string;
  passportNumber?: string;
  placeOfBirth?: string;
  passportIssueDate?: string;
  passportExpiryDate?: string;
  // Address
  currentAddressLine1?: string;
  currentAddressLine2?: string;
  currentCity?: string;
  currentPostalCode?: string;
  currentCountry?: string;
  // German Address
  germanStreet?: string;
  germanPostalCode?: string;
  germanCity?: string;
  moveOutDate?: string;
  // Health Insurance (Task 15, bAV/private pension type only)
  healthInsuranceType?: string;
  healthInsuranceProviderName?: string;
  healthInsuranceProviderAddress?: string;
  healthInsuranceInsuredSinceMonth?: string;
  healthInsuranceInsuredSinceYear?: string;
  healthInsurancePlaceOfBirth?: string;
  healthInsuranceCountryOfBirth?: string;
  healthInsuranceNumber?: string;
  // bAV cash-out intake (pensionType = 'private')
  pensionType?: 'public' | 'private';
  salutation?: 'herr' | 'frau';
  taxId?: string;
  healthInsuranceEndDate?: string;
  employerName?: string;
  employmentEndDate?: string;
  employerPersonnelNumber?: string;
  bavProviderName?: string;
  bavDurchfuehrungsweg?: string;
  bavContractReferenceLabel?: string;
  bavContractReference?: string;
  bavProviderFormTitle?: string;
  drvRefundReceived?: boolean;
  drvOffice?: string;
  drvDecisionDate?: string;
  bavStatementType?: string;
  bavStatementDate?: string;
  bavBenefitForm?: 'pension' | 'capital' | 'unknown';
  bavBenefitAmount?: string;
  bavAddresseeType?: 'employer' | 'provider';
  bavRecipientName?: string;
  // Bank
  iban?: string;
  accountHolderName?: string;
  bankName?: string;
  swiftBic?: string;
  preferredCurrency?: string;
  // "Open a EUR account" (SummitFX) request captured in BankDetails when the
  // user has no IBAN yet.
  eurAccountRequest?: EurAccountRequest | null;
  // Membership
  svNummer?: string;
  pensionProvider?: string;
  stageDetails?: Record<string, string>;
  // Signature
  signatureId?: string;
  signatureCompletedAt?: string;
  // Payment
  paymentStatus?: string;
  stripePaymentId?: string;
  paidAt?: string;
  // Timestamps
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
}

export interface ClaimDocument {
  id: string;
  claimId: string;
  documentId: string;
  documentRole: string;
  createdAt: string | null;
  document?: {
    id: string;
    fileName: string;
    fileType: string;
    s3Key: string;
    status: string | null;
  };
}

export interface WorkflowHistoryEntry {
  id: string;
  claimId: string;
  state: string;
  previousState: string | null;
  createdAt: string | null;
}

export interface ClaimResponse {
  success: boolean;
  claim: Claim;
}

export async function getClaim(claimId: string): Promise<ClaimResponse> {
  const { data } = await apiClient.get(`/claims/${claimId}`);
  return data;
}

export async function createClaim(): Promise<ClaimResponse> {
  const { data } = await apiClient.post('/claims', {});
  return data;
}

export async function updateClaim(
  claimId: string,
  claimData: Record<string, unknown>
): Promise<ClaimResponse> {
  const { data } = await apiClient.put(`/claims/${claimId}`, claimData);
  return data;
}

export async function attachDocument(
  claimId: string,
  documentId: string,
  documentRole: string
): Promise<{ success: boolean }> {
  const { data } = await apiClient.post(`/claims/${claimId}/documents`, {
    documentId,
    documentRole,
  });
  return data;
}

export async function attachSignatureToClaim(
  claimId: string,
  signatureId: string
): Promise<ClaimResponse> {
  const { data } = await apiClient.post(`/claims/${claimId}/signature`, {
    signatureId,
  });
  return data;
}

// POST /claims/:id/submit answers 400 `{ error: 'Claim validation failed:
// a, b' }` (or a single reason such as 'Payment is required before
// submission') when the claim is not ready. Carries the reasons as a list
// so the UI can show them one per line.
export class ClaimSubmitValidationError extends Error {
  readonly details: string[];

  constructor(details: string[]) {
    super(
      details.length === 1
        ? details[0]
        : 'Please complete the following before submitting:'
    );
    this.name = 'ClaimSubmitValidationError';
    this.details = details;
    // Keep `instanceof` working when compiled to ES5 (tsconfig target).
    Object.setPrototypeOf(this, ClaimSubmitValidationError.prototype);
  }
}

const VALIDATION_PREFIX = /^claim validation failed:\s*/i;

const parseSubmitValidationDetails = (message: string): string[] => {
  const body = message.replace(VALIDATION_PREFIX, '').trim();
  // The backend joins the individual reasons with ', '.
  const parts = body
    .split(/,\s+(?=[A-Z])/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [message];
};

// One readable string (lines separated by \n; render with
// `whitespace-pre-line`) for a submit failure, or `fallback` when the error
// is not a validation error.
export function getClaimSubmitErrorMessage(
  error: unknown,
  fallback: string
): string {
  if (error instanceof ClaimSubmitValidationError) {
    if (error.details.length === 1) return error.details[0];
    return [error.message, ...error.details.map((d) => `• ${d}`)].join('\n');
  }
  return fallback;
}

export async function submitClaim(
  claimId: string
): Promise<ClaimResponse & { message: string }> {
  try {
    const { data } = await apiClient.post(`/claims/${claimId}/submit`);
    return data;
  } catch (err: unknown) {
    const response = (
      err as { response?: { status?: number; data?: { error?: string } } }
    ).response;
    // 409: the claim is already submitted (double click, or a retry after
    // the first response was lost). That is the outcome the user wanted, so
    // return the current claim as a successful submission.
    if (response?.status === 409) {
      const current = await getClaim(claimId);
      return { ...current, message: 'Claim has already been submitted' };
    }
    if (response?.status === 400 && response.data?.error) {
      throw new ClaimSubmitValidationError(
        parseSubmitValidationDetails(response.data.error)
      );
    }
    throw err;
  }
}

// Confirm step: stop the refund application when the user changes one of the
// four Section-1 answers to "Yes". `reasons` are the answer keys that
// triggered the stop. The claim is marked stopped (rejected) and the user is
// emailed; the €199 deposit refund is executed manually by ops.
export async function stopClaim(
  claimId: string,
  reasons: string[]
): Promise<ClaimResponse & { message: string }> {
  const { data } = await apiClient.post(`/claims/${claimId}/stop`, { reasons });
  return data;
}

// ============================================================
// Contract Withdrawal (EU-legal electronic withdrawal)
// ============================================================

export interface WithdrawalContract {
  claimId: string;
  fullName: string;
  email: string;
  pensionTypeOrInstitution: string;
  contractDate: string | null;
  paymentDate: string | null;
  applicationAlreadySubmitted: boolean;
  declarationText: string;
  alreadyWithdrawn: boolean;
}

export interface IdentifyWithdrawalInput {
  fullName: string;
  email: string;
  claimId: string;
  pensionTypeOrInstitution: string;
}

// Public identification. Returns the identified contract on a full match, or
// throws on the generic 404 (never revealing which field failed).
export async function identifyWithdrawal(
  input: IdentifyWithdrawalInput
): Promise<{ success: boolean; contract: WithdrawalContract }> {
  const { data } = await apiClient.post('/withdrawals/identify', input);
  return data;
}

// Second-step confirmation. On the public path pass the identify payload; a
// logged-in owner needs only the claimId (the auth token is attached
// automatically). Withdrawal completes ONLY on this call.
export async function confirmWithdrawal(input: {
  claimId: string;
  fullName?: string;
  email?: string;
  pensionTypeOrInstitution?: string;
}): Promise<{
  success: boolean;
  contract: WithdrawalContract;
  message: string;
}> {
  const { data } = await apiClient.post('/withdrawals/confirm', input);
  return data;
}

export async function markStepComplete(
  claimId: string,
  stepName: string
): Promise<ClaimResponse> {
  const { data } = await apiClient.put(`/claims/${claimId}/steps/${stepName}`, {
    completed: true,
  });
  return data;
}

export async function getUserClaims(): Promise<{
  success: boolean;
  claims: Claim[];
  /** Where the account's claims of the other service are. */
  otherSite?: { name: string; url: string; withdrawal: string } | null;
}> {
  const { data } = await apiClient.get('/claims');
  return data;
}

export async function getClaimDocuments(
  claimId: string
): Promise<{ success: boolean; documents: ClaimDocument[] }> {
  const { data } = await apiClient.get(`/claims/${claimId}/documents`);
  return data;
}

export async function getClaimWorkflowHistory(
  claimId: string
): Promise<{ success: boolean; history: WorkflowHistoryEntry[] }> {
  const { data } = await apiClient.get(`/claims/${claimId}/workflow/history`);
  return data;
}

export async function generateClaimPdf(
  claimId: string
): Promise<{ pdfS3Key: string; downloadUrl: string }> {
  const { data } = await apiClient.post(`/claims/${claimId}/generate-pdf`);
  return data.data;
}

export async function getClaimPdfUrl(claimId: string): Promise<string> {
  const { data } = await apiClient.get(`/claims/${claimId}/pdf`);
  return data.data.downloadUrl;
}

// ============================================================
// Payments
// ============================================================

export interface CheckoutSessionResponse {
  success: boolean;
  url: string;
  sessionId: string;
}

export interface VerifyPaymentResponse {
  success: boolean;
  claimId: string;
  paymentStatus: string;
}

export async function createCheckoutSession(
  claimId: string
): Promise<CheckoutSessionResponse> {
  const { data } = await apiClient.post('/payments/create-checkout-session', {
    claimId,
  });
  return data;
}

export async function verifyPaymentSession(
  sessionId: string
): Promise<VerifyPaymentResponse> {
  const { data } = await apiClient.post('/payments/verify-session', {
    sessionId,
  });
  return data;
}
