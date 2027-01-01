import apiClient from './api';
import { getAttribution } from './attribution';
import type { AccountStatus } from './claim-status';
import { otherSiteOf, type OtherSite } from './other-site';

// Types matching backend schema
export type ClaimType = 'own_refund' | 'surviving_spouse';

/** Product discriminator; the GPR app only ever creates `drv_refund`. */
export type ClaimCaseType = 'drv_refund' | 'vbl_refund' | 'bav_cashout';

// Nested structures for UI convenience
export interface CurrentAddress {
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  postalCode?: string;
  country?: string;
}

export interface LastGermanAddress {
  streetAddress?: string;
  city?: string;
  postalCode?: string;
}

export interface BankDetails {
  accountHolderName?: string;
  bankName?: string;
  accountNumber?: string;
  bsb?: string;
  swiftBic?: string;
  iban?: string;
  bankStreet?: string;
  bankCity?: string;
  bankPostalCode?: string;
  bankCountry?: string;
}

export type ClaimStatus =
  | 'draft'
  | 'ready'
  | 'submitted'
  | 'processing'
  | 'completed'
  | 'rejected';

export type ClaimWorkflowState =
  | 'personal_info'
  | 'documents'
  | 'payment_details'
  | 'signature'
  | 'id_verification'
  | 'review'
  | 'submitted'
  | 'processing'
  | 'completed'
  | 'rejected';

/** States a customer may move a claim to via POST /claims/:id/workflow. */
export type ClaimWorkflowTransitionState =
  | 'personal_info'
  | 'documents'
  | 'payment_details'
  | 'signature'
  | 'id_verification'
  | 'review';

export type ClaimStepName =
  | 'claimType'
  | 'passportUpload'
  // Surviving spouse (Figma F2 S03–S06): the late spouse's certificate,
  // passport and details, and the marriage certificate.
  | 'lateSpouse'
  | 'marriageCertificate'
  | 'currentAddress'
  | 'germanSocialInsurance'
  | 'lastAddressInGermany'
  | 'bankDetails'
  | 'signDocuments'
  | 'identityConfirmationForm'
  | 'reviewInformation'
  | 'finalConfirmation';

export type ClaimDocumentRole =
  | 'passport'
  | 'payslip'
  | 'abmeldung'
  | 'bank_statement'
  | 'certified_id_form'
  // Surviving spouse
  | 'death_certificate'
  | 'deceased_passport'
  | 'marriage_certificate';

/**
 * The late spouse as the client confirmed them (surviving-spouse claims,
 * backend services/survivor-claim LateSpouseDetails). Sent whole.
 */
export interface LateSpouseDetails {
  firstName?: string;
  lastName?: string;
  birthName?: string;
  formerNames?: string;
  dateOfBirth?: string;
  placeOfBirth?: string;
  nationality?: string;
  gender?: 'male' | 'female' | 'other';
  dateOfDeath?: string;
  causeOfDeath?: string;
  causeUnknown?: boolean;
  /** V0901 9.1; null until the client answers. */
  deathFromAccident?: boolean | null;
  /** The late spouse's German pension insurance number. */
  svNummer?: string;
}

export type CertifyingAuthority =
  | 'notary_public'
  | 'local_government'
  | 'bank_branch'
  | 'police'
  | 'embassy'
  | 'justice_of_peace';

export type AbmeldungMethod = 'uploaded' | 'manual' | 'service_requested';

/**
 * The number a client quotes for a claim: the first 8 characters of its id,
 * upper case. Staff find it with the admin claims search (id match). It
 * never changes, unlike the law firm's file number assigned later.
 */
export const claimNumber = (id: string): string => id.slice(0, 8).toUpperCase();

/** Waiting for the filing date, questions first, checked by us, open. */
export type IdentityPhase = 'waiting' | 'questions' | 'review' | 'open';

export interface IdentityWaiting {
  /** YYYY-MM-DD */
  fileFrom: string;
  /** YYYY-MM-DD: when the identity step opens. */
  contactOn: string;
  /** "March 2027" */
  waitingEnds: string;
  /** False: no e-mail is sent on that day; the client has to come back. */
  emailed: boolean;
}

/** What the client asked about their certificate. Dates: YYYY-MM-DD. */
export interface IdentityQuestionsState {
  /** False: the step is not open, nothing to ask. */
  open: boolean;
  helpAskedAt: string | null;
  expectedDate: string | null;
  /** The last day that can be chosen; null: none. */
  moreTimeUntil: string | null;
}

export interface IdentityChangesInput {
  residence: boolean;
  citizenship: boolean;
  work: boolean;
  note?: string;
}

export interface Claim {
  id: string;
  userId: string;
  applicationId?: string;

  // Status & Workflow
  status: ClaimStatus;
  /** The state `/account` shows; absent on drafts (see claim-status.ts). */
  accountStatus?: AccountStatus;
  /** The pension office rejected it, and the client was told so. */
  rejection?: { status: string; label: string };
  workflowState: ClaimWorkflowState;
  /**
   * 'order_first': the client orders first and confirms their identity
   * afterwards. Null on claims started before that: the certified form
   * comes before the submission.
   */
  orderFlow?: string | null;
  /** Ordered, and the certified form is still to come (the server's view). */
  identityStep?: boolean;
  /** Where that step stands; null: no such step. */
  identityPhase?: IdentityPhase | null;
  identityWaiting?: IdentityWaiting | null;
  completedSteps: Record<ClaimStepName, boolean>;

  // Claim Type
  caseType?: ClaimCaseType;
  claimType?: ClaimType;

  // Personal Information (Passport)
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  gender?: 'male' | 'female' | 'other';
  placeOfBirth?: string;
  nationality?: string;
  passportNumber?: string;
  passportIssueDate?: string;
  passportExpiryDate?: string;
  /** Surname at birth (A1002/V0901 "Geburtsname"). */
  birthName?: string;
  /** Other previous surnames (V0901 "Frühere Namen"). */
  formerNames?: string;

  // Surviving spouse
  lateSpouse?: LateSpouseDetails | null;
  marriageCertificateIssueDate?: string | null;

  // Current Address
  currentAddressLine1?: string;
  currentAddressLine2?: string;
  currentCity?: string;
  currentPostalCode?: string;
  currentCountry?: string;

  // German Social Insurance
  svNummer?: string;
  employerName?: string | null;
  /** All employers, the last one first. */
  employerNames?: string[];
  /** Total months of German pension contributions (DRV pack). */
  germanContributionMonths?: number | null;

  // Last German Address
  germanStreet?: string;
  germanPostalCode?: string;
  germanCity?: string;
  moveOutDate?: string;
  abmeldungMethod?: AbmeldungMethod;
  deregistrationServiceRequested?: boolean;

  // Bank Details
  preferredCurrency?: string;
  accountHolderName?: string;
  bankName?: string;
  accountNumber?: string;
  bsb?: string;
  swiftBic?: string;
  iban?: string;
  bankStreet?: string;
  bankCity?: string;
  bankPostalCode?: string;
  bankCountry?: string;
  /** Local clearing code of the currency profile (BSB, IFSC, …). */
  bankRoutingCode?: string;
  bankAccountType?: string;
  /** The client's own currency; preferredCurrency is the transfer one. */
  requestedCurrency?: string;
  /** Set when the client chose "Add bank details later". */
  bankDetailsDeferredAt?: string | null;

  // Signature
  signatureId?: string;
  signatureCompletedAt?: string;

  // Certification: where the signature (certifyingAuthority) and the
  // identity form (identityCertifyingAuthority) get certified.
  identityFormDownloadedAt?: string;
  certifyingAuthority?: CertifyingAuthority;
  identityCertifyingAuthority?: CertifyingAuthority;
  identityVerifiedAt?: string;

  // Confirmations
  confirmationAccuracyAccepted?: boolean;
  confirmationAuthorizationAccepted?: boolean;

  // Payment
  paymentStatus?: string;
  serviceFee?: string;

  // Submission
  submittedAt?: string;
  /** When the law firm released the case for payout (null until then). */
  lawFirmReleasedAt?: string | null;

  // Timestamps
  createdAt: string;
  updatedAt: string;

  // Nested structures (computed from flat fields)
  currentAddress?: CurrentAddress;
  lastGermanAddress?: LastGermanAddress;
  bankDetails?: BankDetails;
  germanSocialInsuranceNumber?: string; // alias for svNummer
  signatureAuthority?: CertifyingAuthority; // alias for certifyingAuthority
  idVerificationAuthority?: CertifyingAuthority; // alias for identityCertifyingAuthority
}

/** Row in shared.signatures created by POST /signatures/upload. */
export interface SignatureRecord {
  id: string;
  s3Key?: string | null;
  /** Presigned URL from GET /signatures/:id; null when presigning is off. */
  downloadUrl?: string | null;
  createdAt: string;
}

export interface ClaimDocument {
  id: string;
  claimId: string;
  documentId: string;
  documentRole: ClaimDocumentRole;
  // The API sends fileName/fileType; filename/mimeType are kept for older
  // responses.
  document?: {
    id: string;
    fileName?: string;
    fileType?: string;
    filename?: string;
    mimeType?: string;
    size?: number;
    s3Key?: string;
    status?: string;
    url?: string;
  };
  createdAt: string;
  // Convenience accessors (computed)
  fileName?: string;
  fileUrl?: string;
}

// OCR extracted passport data
export interface PassportOCRData {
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
}

/** Read from a death certificate (backend survivor-ocr). */
export interface DeathCertificateOCRData {
  firstName: string;
  lastName: string;
  birthName: string;
  dateOfBirth: string;
  placeOfBirth: string;
  dateOfDeath: string;
  placeOfDeath: string;
  causeOfDeath: string;
}

/** Read from a marriage certificate (backend survivor-ocr). */
export interface MarriageCertificateOCRData {
  /** Date this copy was issued, '' when not read. */
  issueDate: string;
  marriageDate: string;
}

/** Read from a deregistration certificate (backend abmeldung-ocr). */
export interface AbmeldungOCRData {
  streetAddress: string;
  postalCode: string;
  city: string;
  /** Auszugsdatum, YYYY-MM-DD, or '' when it could not be read. */
  moveOutDate: string;
}

export interface UploadDocumentResult {
  claimDocument: ClaimDocument;
  ocr?: PassportOCRData | null;
  /** Set for an abmeldung upload that OCR could read. */
  abmeldungOcr?: AbmeldungOCRData | null;
  /** Set for a death certificate upload that OCR could read. */
  deathCertificateOcr?: DeathCertificateOCRData | null;
  /** Set for a marriage certificate upload that OCR could read. */
  marriageCertificateOcr?: MarriageCertificateOCRData | null;
  /** Set when the file was saved but OCR could not read it. */
  ocrError?: string;
}

/** What the client chose and saw on "Confirm your order". */
export interface OrderChoices {
  /** "Start work before the 14-day withdrawal period ends". */
  earlyStart: boolean;
  /** Version ids of the wording shown (components/claims/order-copy.ts). */
  termsTextVersion: string;
  consequencesTextVersion: string;
}

export interface CreateClaimRequest {
  /** Always sent: without it the backend derives the product from the
   * request origin, which fails for hosts it does not know. */
  caseType: ClaimCaseType;
  applicationId?: string;
  /** The Terms & Conditions version the client agreed to on the claim
   * start screen (TERMS_VERSION_ID); stored with the claim. */
  termsVersion?: string;
  /** Where the claim start was opened from (lib/claim-entry.ts). */
  entry?: 'account' | 'email';
}

// Flat update request (matches API)
export interface UpdateClaimRequestFlat {
  claimType?: ClaimType;
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  gender?: 'male' | 'female' | 'other';
  placeOfBirth?: string;
  nationality?: string;
  passportNumber?: string;
  passportIssueDate?: string;
  passportExpiryDate?: string;
  /** Surname at birth (A1002/V0901 "Geburtsname"). */
  birthName?: string;
  /** Other previous surnames (V0901 "Frühere Namen"). */
  formerNames?: string;
  lateSpouse?: LateSpouseDetails | null;
  marriageCertificateIssueDate?: string | null;
  currentAddressLine1?: string;
  currentAddressLine2?: string;
  currentCity?: string;
  currentPostalCode?: string;
  currentCountry?: string;
  svNummer?: string;
  employerName?: string;
  employerNames?: string[];
  germanContributionMonths?: number;
  germanStreet?: string;
  germanPostalCode?: string;
  germanCity?: string;
  moveOutDate?: string;
  abmeldungMethod?: AbmeldungMethod;
  deregistrationServiceRequested?: boolean;
  preferredCurrency?: string;
  accountHolderName?: string;
  bankName?: string;
  accountNumber?: string;
  bsb?: string;
  swiftBic?: string;
  iban?: string;
  bankStreet?: string;
  bankCity?: string;
  bankPostalCode?: string;
  bankCountry?: string;
  bankRoutingCode?: string;
  bankAccountType?: string;
  requestedCurrency?: string;
  /** true = "Add bank details later"; false clears it. */
  bankDetailsDeferred?: boolean;
  certifyingAuthority?: CertifyingAuthority;
  /** null clears the ID-step authority. */
  identityCertifyingAuthority?: CertifyingAuthority | null;
  confirmationAccuracyAccepted?: boolean;
  confirmationAuthorizationAccepted?: boolean;
}

// Nested update request (for UI convenience)
export interface UpdateClaimRequest extends UpdateClaimRequestFlat {
  // Nested structures - will be flattened before API call
  currentAddress?: CurrentAddress;
  lastGermanAddress?: LastGermanAddress;
  bankDetails?: BankDetails;
  germanSocialInsuranceNumber?: string;
  signatureAuthority?: CertifyingAuthority;
  idVerificationAuthority?: CertifyingAuthority | null;
}

export interface ValidationResult {
  isValid: boolean;
  missingSteps: ClaimStepName[];
  missingFields: string[];
  errors: string[];
}

// Transform flat API response to include nested structures
function transformClaimResponse(claim: Claim): Claim {
  return {
    ...claim,
    currentAddress: {
      addressLine1: claim.currentAddressLine1,
      addressLine2: claim.currentAddressLine2,
      city: claim.currentCity,
      postalCode: claim.currentPostalCode,
      country: claim.currentCountry,
    },
    lastGermanAddress: {
      streetAddress: claim.germanStreet,
      city: claim.germanCity,
      postalCode: claim.germanPostalCode,
    },
    bankDetails: {
      accountHolderName: claim.accountHolderName,
      bankName: claim.bankName,
      accountNumber: claim.accountNumber,
      bsb: claim.bsb,
      swiftBic: claim.swiftBic,
      iban: claim.iban,
      bankStreet: claim.bankStreet,
      bankCity: claim.bankCity,
      bankPostalCode: claim.bankPostalCode,
      bankCountry: claim.bankCountry,
    },
    germanSocialInsuranceNumber: claim.svNummer,
    signatureAuthority: claim.certifyingAuthority,
    idVerificationAuthority: claim.identityCertifyingAuthority,
  };
}

// Transform document to include convenience accessors
function transformDocumentResponse(doc: ClaimDocument): ClaimDocument {
  return {
    ...doc,
    fileName: doc.document?.fileName ?? doc.document?.filename,
    fileUrl: doc.document?.url,
  };
}

// Flatten nested update request for API
function flattenUpdateRequest(
  data: UpdateClaimRequest
): UpdateClaimRequestFlat {
  const flat: UpdateClaimRequestFlat = { ...data };

  // Flatten currentAddress
  if (data.currentAddress) {
    flat.currentAddressLine1 = data.currentAddress.addressLine1;
    flat.currentAddressLine2 = data.currentAddress.addressLine2;
    flat.currentCity = data.currentAddress.city;
    flat.currentPostalCode = data.currentAddress.postalCode;
    flat.currentCountry = data.currentAddress.country;
  }

  // Flatten lastGermanAddress
  if (data.lastGermanAddress) {
    flat.germanStreet = data.lastGermanAddress.streetAddress;
    flat.germanCity = data.lastGermanAddress.city;
    flat.germanPostalCode = data.lastGermanAddress.postalCode;
  }

  // Flatten bankDetails
  if (data.bankDetails) {
    flat.accountHolderName = data.bankDetails.accountHolderName;
    flat.bankName = data.bankDetails.bankName;
    flat.accountNumber = data.bankDetails.accountNumber;
    flat.bsb = data.bankDetails.bsb;
    flat.swiftBic = data.bankDetails.swiftBic;
    flat.iban = data.bankDetails.iban;
    flat.bankStreet = data.bankDetails.bankStreet;
    flat.bankCity = data.bankDetails.bankCity;
    flat.bankPostalCode = data.bankDetails.bankPostalCode;
    flat.bankCountry = data.bankDetails.bankCountry;
  }

  // Map aliases
  if (data.germanSocialInsuranceNumber !== undefined) {
    flat.svNummer = data.germanSocialInsuranceNumber;
  }
  if (data.signatureAuthority !== undefined) {
    flat.certifyingAuthority = data.signatureAuthority;
  }
  if (data.idVerificationAuthority !== undefined) {
    flat.identityCertifyingAuthority = data.idVerificationAuthority;
  }

  // Remove nested properties from flat object
  delete (flat as UpdateClaimRequest).currentAddress;
  delete (flat as UpdateClaimRequest).lastGermanAddress;
  delete (flat as UpdateClaimRequest).bankDetails;
  delete (flat as UpdateClaimRequest).germanSocialInsuranceNumber;
  delete (flat as UpdateClaimRequest).signatureAuthority;
  delete (flat as UpdateClaimRequest).idVerificationAuthority;

  return flat;
}

// Claims API functions
export const claimsApi = {
  // Create a new claim
  async createClaim(data: CreateClaimRequest): Promise<Claim> {
    const response = await apiClient.post('/claims', {
      ...data,
      attribution: getAttribution(),
    });
    return transformClaimResponse(response.data.claim);
  },

  // Get all claims for current user
  async getClaims(): Promise<Claim[]> {
    const response = await apiClient.get('/claims');
    return response.data.claims.map(transformClaimResponse);
  },

  /** The list, and where the account's claims of the other service are. */
  async getClaimList(): Promise<{
    claims: Claim[];
    otherSite: OtherSite | null;
  }> {
    const response = await apiClient.get('/claims');
    return {
      claims: response.data.claims.map(transformClaimResponse),
      otherSite: otherSiteOf(response.data.otherSite),
    };
  },

  // Get a single claim by ID
  async getClaim(claimId: string): Promise<Claim> {
    const response = await apiClient.get(`/claims/${claimId}`);
    return transformClaimResponse(response.data.claim);
  },

  // Update claim fields
  async updateClaim(claimId: string, data: UpdateClaimRequest): Promise<Claim> {
    const flatData = flattenUpdateRequest(data);
    const response = await apiClient.put(`/claims/${claimId}`, flatData);
    return transformClaimResponse(response.data.claim);
  },

  // Delete a draft claim
  async deleteClaim(claimId: string): Promise<void> {
    await apiClient.delete(`/claims/${claimId}`);
  },

  // Mark a step as complete/incomplete
  async updateStepCompletion(
    claimId: string,
    stepName: ClaimStepName,
    completed: boolean
  ): Promise<Claim> {
    const response = await apiClient.put(
      `/claims/${claimId}/steps/${stepName}`,
      {
        completed,
      }
    );
    return transformClaimResponse(response.data.claim);
  },

  // Get step completion status
  async getSteps(claimId: string): Promise<Record<ClaimStepName, boolean>> {
    const response = await apiClient.get(`/claims/${claimId}/steps`);
    return response.data.completedSteps;
  },

  // Upload a document (two-step process: upload file, then attach to claim)
  // Returns both the claimDocument and OCR data (if available for passport)
  async uploadDocument(
    claimId: string,
    file: File,
    role: ClaimDocumentRole,
    /** Keep a file the check did not recognise; our team looks at it. */
    manualVerification = false
  ): Promise<UploadDocumentResult> {
    // Step 1: Upload file to documents service
    const formData = new FormData();
    formData.append('file', file);
    formData.append('documentType', role);
    if (manualVerification) {
      formData.append('manualVerification', 'true');
      formData.append('claimId', claimId);
    }

    const uploadResponse = await apiClient.post('/documents/upload', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });

    const documentId = uploadResponse.data.document.id;
    const ocrData = uploadResponse.data.ocr; // passport or Abmeldung OCR

    // Step 2: Attach the document to the claim
    const attachResponse = await apiClient.post(
      `/claims/${claimId}/documents`,
      {
        documentId,
        documentRole: role,
      }
    );

    return {
      claimDocument: transformDocumentResponse(
        attachResponse.data.claimDocument
      ),
      // Passport OCR for both passports; the other roles have their own.
      ocr:
        role === 'passport' || role === 'deceased_passport'
          ? ocrData || null
          : null,
      abmeldungOcr: role === 'abmeldung' ? ocrData || null : null,
      deathCertificateOcr:
        role === 'death_certificate' ? ocrData || null : null,
      marriageCertificateOcr:
        role === 'marriage_certificate' ? ocrData || null : null,
      ocrError: uploadResponse.data.ocrError,
    };
  },

  // Get claim documents
  async getDocuments(claimId: string): Promise<ClaimDocument[]> {
    const response = await apiClient.get(`/claims/${claimId}/documents`);
    return response.data.documents.map(transformDocumentResponse);
  },

  // Remove a document
  async removeDocument(claimId: string, documentId: string): Promise<void> {
    await apiClient.delete(`/claims/${claimId}/documents/${documentId}`);
  },

  // Store a drawn signature (PNG data URL) in the user's signatures
  async uploadSignature(signatureData: string): Promise<SignatureRecord> {
    const response = await apiClient.post('/signatures/upload', {
      signatureData,
    });
    return response.data.signature;
  },

  // Presigned preview URL of a stored signature
  async getSignature(signatureId: string): Promise<SignatureRecord> {
    const response = await apiClient.get(`/signatures/${signatureId}`);
    return response.data.signature;
  },

  // Attach a stored signature to the claim
  async attachSignature(claimId: string, signatureId: string): Promise<Claim> {
    const response = await apiClient.post(`/claims/${claimId}/signature`, {
      signatureId,
    });
    return transformClaimResponse(response.data.claim);
  },

  // Form A1002 (certificate of life and nationality), Part A pre-filled
  // from the claim; the language follows the country of residence.
  async downloadA1002(claimId: string): Promise<{
    blob: Blob;
    fileName: string;
  }> {
    try {
      const response = await apiClient.get(`/claims/${claimId}/forms/a1002`, {
        responseType: 'blob',
      });
      const disposition = String(response.headers['content-disposition'] ?? '');
      const fileName =
        /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'A1002.pdf';
      return { blob: response.data as Blob, fileName };
    } catch (error) {
      // A blob response hides the backend's JSON error; parse it back so
      // apiErrorMessage can show it.
      const data = (error as { response?: { data?: unknown } })?.response?.data;
      if (data instanceof Blob) {
        try {
          (error as { response: { data: unknown } }).response.data = JSON.parse(
            await data.text()
          );
        } catch {
          // not JSON: keep the original error
        }
      }
      throw error;
    }
  },

  // Record identity form download (the backend answers with a message only)
  async recordIdentityFormDownload(claimId: string): Promise<void> {
    await apiClient.post(`/claims/${claimId}/identity-form-downloaded`);
  },

  // "Has anything changed?" before the certificate of an order that waited
  async answerIdentityQuestions(
    claimId: string,
    answers: IdentityChangesInput
  ): Promise<void> {
    await apiClient.post(`/claims/${claimId}/identity/changes`, answers);
  },

  // "I need help" and "I need more time" for the certificate of an order
  async getIdentityQuestions(claimId: string): Promise<IdentityQuestionsState> {
    const { data } = await apiClient.get(
      `/claims/${claimId}/identity/questions`
    );
    return data.questions;
  },

  async askIdentityHelp(
    claimId: string,
    message: string
  ): Promise<IdentityQuestionsState> {
    const { data } = await apiClient.post(`/claims/${claimId}/identity/help`, {
      message,
    });
    return data.questions;
  },

  async askIdentityMoreTime(
    claimId: string,
    expectedDate: string
  ): Promise<IdentityQuestionsState> {
    const { data } = await apiClient.post(
      `/claims/${claimId}/identity/more-time`,
      { expectedDate }
    );
    return data.questions;
  },

  // E-mails the client the link to the identity step again
  async resendIdentityLink(claimId: string): Promise<string> {
    const { data } = await apiClient.post(
      `/claims/${claimId}/identity/resend-link`
    );
    return data.sentTo;
  },

  // Transition workflow state
  async transitionWorkflow(
    claimId: string,
    state: ClaimWorkflowTransitionState,
    metadata?: Record<string, unknown>
  ): Promise<Claim> {
    const response = await apiClient.post(`/claims/${claimId}/workflow`, {
      state,
      metadata,
    });
    return transformClaimResponse(response.data.claim);
  },

  // Validate claim for submission
  async validateClaim(claimId: string): Promise<ValidationResult> {
    const response = await apiClient.get(`/claims/${claimId}/validate`);
    return response.data.validation;
  },

  // Submit claim. The submit step says "By submitting, you agree to our
  // Terms & Conditions": the version shown is stored with the claim.
  // On an order-first claim this is the order; a repeat returns it.
  async submitClaim(
    claimId: string,
    termsVersion?: string,
    order?: OrderChoices
  ): Promise<Claim> {
    const response = await apiClient.post(`/claims/${claimId}/submit`, {
      termsVersion,
      ...order,
    });
    return transformClaimResponse(response.data.claim);
  },
};

export default claimsApi;
