import { isDeepStrictEqual } from 'util';
import { eq, and, sql, count, desc, inArray } from 'drizzle-orm';
import { CLIENT_SUBMISSION_MARK } from './client-updates/case-columns';
import { db } from '../utils/db';
import { onlyViewedClaim } from '../utils/customer-view-context';
import {
  claimsTable,
  claimDocuments,
  claimWorkflowStates,
  ClaimStepName,
  ClaimWorkflowState,
  ClaimStatus,
  ClaimDocumentRole,
  CertifyingAuthority,
  PensionType,
  Salutation,
  BavDurchfuehrungsweg,
  BavStatementType,
  BavBenefitForm,
  BavAddresseeType,
  ClaimHandlingRoute,
  defaultHandlingRoute,
  ClaimPayoutTarget,
  ClaimCaseType,
  MULTI_DOCUMENT_ROLES,
  caseTypeForPensionType,
  deriveCaseTypeOnCreate,
  effectiveHandlingRouteSql,
  resolveCaseType,
  isStagePensionProvider,
  isVblPensionProvider,
  type ClaimSubmissionHold,
  type ClaimReviewStatus,
  type EurAccountRequest,
} from '../drizzle/schema/claims';
import {
  validateBavClientIntake,
  validateBavRecipient,
} from './bav-letters/intake-validation';
import { uninvitedCases } from './payout-flow/client-cases';
import { ClaimHoldService } from './claim-holds';
import { directProviderCodeOf } from './provider-refund/providers';
import { submittedToDrv } from './drv-pack/route';
import { StaffTaskSources } from './staff-tasks/sources';
import { PackVersionsService } from './pack-versions';
import { FIRM_HAS_PACK, guardRouteChange } from './correction-hold-state';
import { syncSignatureTask } from './identity-signature-task';
import { askForNextUpdate } from './next-update-task';
import {
  claimStartRoute,
  recordClaimEvent,
  type ClaimEntry,
} from './service-events';
import { recordOpportunity } from './service-checks/opportunity';
import { employerPatch, employersOf } from '../utils/employers';
import { closeRequests } from './client-requests/store';
import {
  buildBavPayoutRecord,
  summarizeSettlementList,
  type BavPayoutInput,
  type BavPayoutRecord,
  type SettlementList,
  type SettlementListRow,
} from './bav-letters/payout';
import {
  BavProviderService,
  providerAddressPatch,
  type BavProvider,
  type RecipientPatch,
} from './bav-letters/providers';
import { randomUUID } from 'crypto';
import { deleteFile, uploadFile } from '../utils/s3';
import {
  auditLogs,
  documents,
  signatures,
  users,
  profiles,
} from '../drizzle/schema/shared';
import { logger, toErrorMeta } from '../utils/logger';
import { adoptUserPartner, creditFor, normalizePartner } from './partners';
import { refreshPartnerRegister } from './partner-register-store';
import { startRefundIntroduction } from './refund-introductions';
import { abmeldungFields } from './abmeldung-ocr';
import {
  isSurvivorClaim,
  validateSurvivorIntake,
  type LateSpouseDetails,
} from './survivor-claim';
import { intakePlan } from './payout-flow/intake-profiles';
import { countryCode } from './payout-flow/bank-validation';
import {
  getOrder,
  isOrderFirst,
  orderFlowForNewClaim,
  PAPERS_AFTER_ORDER,
  placeOrder,
  STEPS_AFTER_ORDER,
} from './orders';
import { startIdentityWindow } from './identity-window/state';
import { recordOrderSignature } from './document-signing/store';
import {
  IdentityStepClosedError,
  identityStepOpen,
  identityStepRefusal,
  isIdentityStepUpdate,
  onOrderPaperReceived,
} from './order-papers';
import { syncUploadTask, uncheckedReasonOnAttach } from './unchecked-uploads';
import { officeFactsChanged } from './paper-originals/exits';
import {
  claimListConditions,
  type ClaimListFilters,
} from './claims-list/filters';
import {
  IntakeCheckError,
  intakeStops,
  localPensionToV0901,
  startIntakeChecks,
} from './intake-checks';

// Types for completed steps tracking
export interface CompletedSteps {
  claimType?: boolean;
  passportUpload?: boolean;
  lateSpouse?: boolean; // surviving spouse
  marriageCertificate?: boolean; // surviving spouse
  currentAddress?: boolean;
  germanSocialInsurance?: boolean;
  lastAddressInGermany?: boolean;
  healthInsurance?: boolean;
  employment?: boolean;
  cashOutBasis?: boolean;
  bankDetails?: boolean;
  signDocuments?: boolean;
  identityConfirmationForm?: boolean;
  reviewInformation?: boolean;
  finalConfirmation?: boolean;
}

// Types for claim data
export interface ClaimPersonalInfo {
  claimType?: 'own_refund' | 'surviving_spouse';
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
  /** Surviving-spouse claims: the late spouse as confirmed (S03b). */
  lateSpouse?: LateSpouseDetails | null;
  /** Surviving-spouse claims: must lie after the date of death. */
  marriageCertificateIssueDate?: string | null;
}

export interface ClaimCurrentAddress {
  currentAddressLine1?: string;
  currentAddressLine2?: string;
  currentCity?: string;
  currentPostalCode?: string;
  currentCountry?: string;
}

export interface ClaimGermanAddress {
  germanStreet?: string;
  germanPostalCode?: string;
  germanCity?: string;
  moveOutDate?: string;
  abmeldungMethod?: 'uploaded' | 'manual' | 'service_requested';
  deregistrationServiceRequested?: boolean;
}

// Task 15: Health Insurance (bAV/private pension type only)
export interface ClaimHealthInsurance {
  healthInsuranceType?: 'statutory' | 'private' | 'not_sure';
  healthInsuranceProviderName?: string;
  healthInsuranceProviderAddress?: string;
  healthInsuranceInsuredSinceMonth?: string;
  healthInsuranceInsuredSinceYear?: string;
  healthInsurancePlaceOfBirth?: string;
  healthInsuranceCountryOfBirth?: string;
  healthInsuranceNumber?: string;
}

export interface ClaimBankDetails {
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
  /** Local clearing code of the currency profile (migration 0046). */
  bankRoutingCode?: string;
  bankAccountType?: string;
  /** The client's own choice; preferredCurrency is the transfer currency. */
  requestedCurrency?: string;
  /** "Add bank details later": sets/clears bank_details_deferred_at. */
  bankDetailsDeferred?: boolean;
}

// bAV cash-out intake (pensionType = 'private'). Mirrors the bAV column
// block in drizzle/schema/claims.ts; see the comments there for the letter
// placeholder each field feeds.
export interface ClaimBavDetails {
  pensionType?: PensionType;
  salutation?: Salutation;
  taxId?: string;
  healthInsuranceEndDate?: string;
  employerName?: string;
  /** GPR: all employers, the last one first (utils/employers.ts). */
  employerNames?: string[];
  employmentEndDate?: string;
  employerPersonnelNumber?: string;
  bavProviderName?: string;
  bavDurchfuehrungsweg?: BavDurchfuehrungsweg;
  bavContractReferenceLabel?: string;
  bavContractReference?: string;
  bavProviderFormTitle?: string;
  drvRefundReceived?: boolean;
  drvOffice?: string;
  drvDecisionDate?: string;
  bavStatementType?: BavStatementType;
  bavStatementDate?: string;
  bavBenefitForm?: BavBenefitForm;
  bavBenefitAmount?: string;
  bavAddresseeType?: BavAddresseeType;
  bavRecipientName?: string;
  bavRecipientDepartment?: string;
  bavRecipientStreet?: string;
  bavRecipientPostalCode?: string;
  bavRecipientCity?: string;
  bavRecipientCountry?: string;
  bavRecipientRef?: string;
}

/** VddB/VddKO stage employment answers (claims.stage_details). */
export interface StageDetails {
  stageName?: string;
  rolePosition?: string;
  employmentEndDate?: string;
  permanentlyStopped?: 'yes' | 'no';
  reasonForLeaving?: string;
  reasonForLeavingOther?: string;
  currentOccupation?: string;
  unableToWorkHealth?: 'yes' | 'no';
}

export interface ClaimData
  extends
    ClaimPersonalInfo,
    ClaimCurrentAddress,
    ClaimGermanAddress,
    ClaimHealthInsurance,
    ClaimBavDetails,
    ClaimBankDetails {
  svNummer?: string;
  /** DRV refund: months of German pension contributions (V0901 pack). */
  germanContributionMonths?: number;
  pensionProvider?: string;
  stageDetails?: StageDetails;
  certifyingAuthority?: CertifyingAuthority;
  identityCertifyingAuthority?: string | null;
  eurAccountRequest?: EurAccountRequest | null;
  confirmationAccuracyAccepted?: boolean;
  confirmationAuthorizationAccepted?: boolean;
}

/**
 * A Terms & Conditions acceptance as the client sent it: the version label
 * the page showed (TERMS_VERSION_ID in apps/gpr/content/pages/terms.ts)
 * and the request's client address. The time is the server's.
 */
export interface TermsAcceptance {
  version: string;
  ip: string | null;
}

/** The claim columns and audit-log fields for an acceptance made now. */
function termsAcceptanceRecord(acceptance: TermsAcceptance, at: Date) {
  return {
    columns: {
      termsVersion: acceptance.version,
      termsAcceptedAt: at,
      termsAcceptedIp: acceptance.ip,
    },
    details: {
      termsVersion: acceptance.version,
      termsAcceptedAt: at.toISOString(),
    },
  };
}

export interface Claim {
  id: string;
  userId: string;
  applicationId: string | null;
  /** Product discriminator (see ClaimCaseType); resolved for legacy rows. */
  caseType: ClaimCaseType;
  status: ClaimStatus;
  workflowState: ClaimWorkflowState;
  completedSteps: CompletedSteps;

  // Personal Info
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
  birthName: string | null;
  formerNames: string | null;
  lateSpouse: LateSpouseDetails | null;
  marriageCertificateIssueDate: string | null;

  // Current Address
  currentAddressLine1: string | null;
  currentAddressLine2: string | null;
  currentCity: string | null;
  currentPostalCode: string | null;
  currentCountry: string | null;

  // German Social Insurance / membership or insurance number
  svNummer: string | null;
  /** DRV refund: months of German contributions the client stated. */
  germanContributionMonths: number | null;
  // Public-sector institution (VBL, ZVK, VddB, VddKO, …) and the VddB/
  // VddKO stage answers (migration 0023)
  pensionProvider: string | null;
  stageDetails: StageDetails | null;

  // German Address
  germanStreet: string | null;
  germanPostalCode: string | null;
  germanCity: string | null;
  moveOutDate: string | null;
  abmeldungMethod: string | null;
  deregistrationServiceRequested: boolean | null;

  // Health Insurance (Task 15, bAV/private pension type only)
  healthInsuranceType: string | null;
  healthInsuranceProviderName: string | null;
  healthInsuranceProviderAddress: string | null;
  healthInsuranceInsuredSinceMonth: string | null;
  healthInsuranceInsuredSinceYear: string | null;
  healthInsurancePlaceOfBirth: string | null;
  healthInsuranceCountryOfBirth: string | null;
  healthInsuranceNumber: string | null;

  // Product discriminator + bAV cash-out intake
  pensionType: string | null;
  salutation: string | null;
  taxId: string | null;
  healthInsuranceEndDate: string | null;
  employerName: string | null;
  employerNames: string[];
  employmentEndDate: string | null;
  employerPersonnelNumber: string | null;
  bavProviderName: string | null;
  bavDurchfuehrungsweg: string | null;
  bavContractReferenceLabel: string | null;
  bavContractReference: string | null;
  bavProviderFormTitle: string | null;
  drvRefundReceived: boolean | null;
  drvOffice: string | null;
  drvDecisionDate: string | null;
  bavStatementType: string | null;
  bavStatementDate: string | null;
  bavBenefitForm: string | null;
  bavBenefitAmount: string | null;
  bavAddresseeType: string | null;
  bavRecipientName: string | null;
  bavRecipientDepartment: string | null;
  bavRecipientStreet: string | null;
  bavRecipientPostalCode: string | null;
  bavRecipientCity: string | null;
  bavRecipientCountry: string | null;
  bavRecipientRef: string | null;

  // Bank Details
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
  bankRoutingCode: string | null;
  bankAccountType: string | null;
  requestedCurrency: string | null;
  bankDetailsDeferredAt: Date | null;
  eurAccountRequest: EurAccountRequest | null;

  // Signature
  signatureId: string | null;
  signatureCompletedAt: Date | null;

  // ID Verification
  identityFormDownloadedAt: Date | null;
  certifyingAuthority: string | null;
  identityCertifyingAuthority: string | null;
  identityVerifiedAt: Date | null;

  // Confirmations
  confirmationAccuracyAccepted: boolean | null;
  confirmationAuthorizationAccepted: boolean | null;

  // Terms & Conditions acceptance (0047). The address is admin-only
  // (getClaimAsAdmin adds termsAcceptedIp).
  termsVersion: string | null;
  termsAcceptedAt: Date | null;

  // Payment
  paymentStatus: string | null;
  stripePaymentId: string | null;
  paidAt: Date | null;
  serviceFee: string | null;

  // Submission
  submittedAt: Date | null;
  /** GPR step order: 'order_first', or null for the old one (orders.ts). */
  orderFlow: string | null;

  // Combined claim PDF
  pdfS3Key: string | null;
  lettershopSubmissionId: string | null;

  // Handling route (ops decision)
  handlingRoute: string | null;
  handlingRouteSetAt: Date | null;
  handlingRouteSetBy: string | null;
  payoutTarget: string | null;
  lawFirmRef: string | null;

  // Law-firm assignment + the firm's case state (portal)
  lawFirmId: string | null;
  lawFirmAssignedAt: Date | null;
  lawFirmCaseState: string | null;
  lawFirmDownloadedAt: Date | null;
  lawFirmSubmittedAt: Date | null;
  lawFirmSubmissionChannel: string | null;
  lawFirmResponseAt: Date | null;
  lawFirmClosedAt: Date | null;
  // Release to the firm (visible from release; re-release window)
  lawFirmReleasedAt: Date | null;
  lawFirmStoppedAt: Date | null;
  lawFirmRereleasedUntil: Date | null;

  // bAV payout on the Anderkonto (see recordBavPayout)
  bavPayoutAmount: string | null;
  bavPayoutValueDate: string | null;
  bavFeeEur: string | null;
  bavLawFirmFeeDeducted: boolean | null;
  bavSettlementList: boolean | null;
  bavPayoutRecordedAt: Date | null;
  bavPayoutRecordedBy: string | null;
  copyPdfS3Key: string | null;

  // Submission hold (ops must act before anything goes out; migration 0023)
  submissionHold: ClaimSubmissionHold | null;
  submissionHoldReason: string | null;
  submissionHoldAt: Date | null;

  // ATLAES check before the law firm (migration 0041, claim-review.ts)
  reviewStatus: ClaimReviewStatus | null;
  reviewStatusAt: Date | null;
  /** Earliest filing date (YYYY-MM-DD): released to the firm from then. */
  fileFrom: string | null;

  // Timestamps
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface ClaimDocument {
  id: string;
  claimId: string;
  documentId: string;
  documentRole: ClaimDocumentRole;
  createdAt: Date | null;
  document?: {
    id: string;
    fileName: string;
    fileType: string;
    s3Key: string;
    status: string | null;
    /** Staff still have to look at the file (unchecked-uploads.ts). */
    needsCheck?: boolean;
  };
}

export interface WorkflowStateEntry {
  id: string;
  claimId: string;
  state: string;
  previousState: string | null;
  triggeredBy: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date | null;
}

export type OwnerWorkflowEntry = Omit<
  WorkflowStateEntry,
  'triggeredBy' | 'metadata'
>;

/** What ops enter for a bAV letter recipient (admin claim page). */
export interface BavRecipientInput {
  addresseeType: BavAddresseeType;
  name: string;
  department?: string | null;
  street: string;
  postalCode: string;
  city: string;
  country?: string | null;
  /** The recipient's reference ("Ihr Zeichen"). */
  reference?: string | null;
  saveToProviderMatrix?: boolean;
}

export interface BavPackageCompletion {
  generated: boolean;
  error?: string;
  pdfS3Key?: string;
  templateId?: string;
  signer?: string;
  copyS3Key?: string | null;
  missingPlaceholders?: string[];
  sentToLettershop: boolean;
}

export interface ValidationResult {
  isValid: boolean;
  missingSteps: ClaimStepName[];
  errors: string[];
}

// Helper function to map database row to Claim type
function mapRowToClaim(row: any): Claim {
  const caseType = resolveCaseType(row);
  return {
    id: row.id,
    userId: row.userId,
    applicationId: row.applicationId,
    caseType,
    status: (row.status || 'draft') as ClaimStatus,
    workflowState: (row.workflowState || 'personal_info') as ClaimWorkflowState,
    completedSteps: (row.completedSteps || {}) as CompletedSteps,
    claimType: row.claimType,
    firstName: row.firstName,
    lastName: row.lastName,
    dateOfBirth: row.dateOfBirth,
    gender: row.gender,
    placeOfBirth: row.placeOfBirth,
    nationality: row.nationality,
    passportNumber: row.passportNumber,
    passportIssueDate: row.passportIssueDate,
    passportExpiryDate: row.passportExpiryDate,
    birthName: row.birthName ?? null,
    formerNames: row.formerNames ?? null,
    lateSpouse: row.lateSpouse ?? null,
    marriageCertificateIssueDate: row.marriageCertificateIssueDate ?? null,
    currentAddressLine1: row.currentAddressLine1,
    currentAddressLine2: row.currentAddressLine2,
    currentCity: row.currentCity,
    currentPostalCode: row.currentPostalCode,
    currentCountry: row.currentCountry,
    svNummer: row.svNummer,
    germanContributionMonths: row.germanContributionMonths ?? null,
    pensionProvider: row.pensionProvider ?? null,
    stageDetails: (row.stageDetails ?? null) as StageDetails | null,
    germanStreet: row.germanStreet,
    germanPostalCode: row.germanPostalCode,
    germanCity: row.germanCity,
    moveOutDate: row.moveOutDate,
    abmeldungMethod: row.abmeldungMethod,
    deregistrationServiceRequested: row.deregistrationServiceRequested,
    healthInsuranceType: row.healthInsuranceType,
    healthInsuranceProviderName: row.healthInsuranceProviderName,
    healthInsuranceProviderAddress: row.healthInsuranceProviderAddress,
    healthInsuranceInsuredSinceMonth: row.healthInsuranceInsuredSinceMonth,
    healthInsuranceInsuredSinceYear: row.healthInsuranceInsuredSinceYear,
    healthInsurancePlaceOfBirth: row.healthInsurancePlaceOfBirth,
    healthInsuranceCountryOfBirth: row.healthInsuranceCountryOfBirth,
    healthInsuranceNumber: row.healthInsuranceNumber,
    pensionType: row.pensionType ?? null,
    salutation: row.salutation ?? null,
    taxId: row.taxId ?? null,
    healthInsuranceEndDate: row.healthInsuranceEndDate ?? null,
    employerName: row.employerName ?? null,
    employerNames: employersOf(row),
    employmentEndDate: row.employmentEndDate ?? null,
    employerPersonnelNumber: row.employerPersonnelNumber ?? null,
    bavProviderName: row.bavProviderName ?? null,
    bavDurchfuehrungsweg: row.bavDurchfuehrungsweg ?? null,
    bavContractReferenceLabel: row.bavContractReferenceLabel ?? null,
    bavContractReference: row.bavContractReference ?? null,
    bavProviderFormTitle: row.bavProviderFormTitle ?? null,
    drvRefundReceived: row.drvRefundReceived ?? null,
    drvOffice: row.drvOffice ?? null,
    drvDecisionDate: row.drvDecisionDate ?? null,
    bavStatementType: row.bavStatementType ?? null,
    bavStatementDate: row.bavStatementDate ?? null,
    bavBenefitForm: row.bavBenefitForm ?? null,
    bavBenefitAmount: row.bavBenefitAmount ?? null,
    bavAddresseeType: row.bavAddresseeType ?? null,
    bavRecipientName: row.bavRecipientName ?? null,
    bavRecipientDepartment: row.bavRecipientDepartment ?? null,
    bavRecipientStreet: row.bavRecipientStreet ?? null,
    bavRecipientPostalCode: row.bavRecipientPostalCode ?? null,
    bavRecipientCity: row.bavRecipientCity ?? null,
    bavRecipientCountry: row.bavRecipientCountry ?? null,
    bavRecipientRef: row.bavRecipientRef ?? null,
    preferredCurrency: row.preferredCurrency,
    accountHolderName: row.accountHolderName,
    bankName: row.bankName,
    accountNumber: row.accountNumber,
    bsb: row.bsb,
    swiftBic: row.swiftBic,
    iban: row.iban,
    bankStreet: row.bankStreet,
    bankCity: row.bankCity,
    bankPostalCode: row.bankPostalCode,
    bankCountry: row.bankCountry,
    bankRoutingCode: row.bankRoutingCode ?? null,
    bankAccountType: row.bankAccountType ?? null,
    requestedCurrency: row.requestedCurrency ?? null,
    bankDetailsDeferredAt: row.bankDetailsDeferredAt ?? null,
    eurAccountRequest: (row.eurAccountRequest ??
      null) as EurAccountRequest | null,
    signatureId: row.signatureId,
    signatureCompletedAt: row.signatureCompletedAt,
    identityFormDownloadedAt: row.identityFormDownloadedAt,
    certifyingAuthority: row.certifyingAuthority,
    identityCertifyingAuthority: row.identityCertifyingAuthority ?? null,
    identityVerifiedAt: row.identityVerifiedAt,
    confirmationAccuracyAccepted: row.confirmationAccuracyAccepted,
    confirmationAuthorizationAccepted: row.confirmationAuthorizationAccepted,
    termsVersion: row.termsVersion ?? null,
    termsAcceptedAt: row.termsAcceptedAt ?? null,
    paymentStatus: row.paymentStatus,
    stripePaymentId: row.stripePaymentId,
    paidAt: row.paidAt,
    serviceFee: row.serviceFee,
    submittedAt: row.submittedAt,
    orderFlow: row.orderFlow ?? null,
    pdfS3Key: row.pdfS3Key,
    lettershopSubmissionId: row.lettershopSubmissionId ?? null,
    handlingRoute: row.handlingRoute ?? defaultHandlingRoute(caseType),
    handlingRouteSetAt: row.handlingRouteSetAt ?? null,
    handlingRouteSetBy: row.handlingRouteSetBy ?? null,
    payoutTarget: row.payoutTarget ?? null,
    lawFirmRef: row.lawFirmRef ?? null,
    lawFirmId: row.lawFirmId ?? null,
    lawFirmAssignedAt: row.lawFirmAssignedAt ?? null,
    lawFirmCaseState: row.lawFirmCaseState ?? null,
    lawFirmDownloadedAt: row.lawFirmDownloadedAt ?? null,
    lawFirmSubmittedAt: row.lawFirmSubmittedAt ?? null,
    lawFirmSubmissionChannel: row.lawFirmSubmissionChannel ?? null,
    lawFirmResponseAt: row.lawFirmResponseAt ?? null,
    lawFirmClosedAt: row.lawFirmClosedAt ?? null,
    lawFirmReleasedAt: row.lawFirmReleasedAt ?? null,
    lawFirmStoppedAt: row.lawFirmStoppedAt ?? null,
    lawFirmRereleasedUntil: row.lawFirmRereleasedUntil ?? null,
    bavPayoutAmount: row.bavPayoutAmount ?? null,
    bavPayoutValueDate: row.bavPayoutValueDate ?? null,
    bavFeeEur: row.bavFeeEur ?? null,
    bavLawFirmFeeDeducted: row.bavLawFirmFeeDeducted ?? null,
    bavSettlementList: row.bavSettlementList ?? null,
    bavPayoutRecordedAt: row.bavPayoutRecordedAt ?? null,
    bavPayoutRecordedBy: row.bavPayoutRecordedBy ?? null,
    copyPdfS3Key: row.copyPdfS3Key ?? null,
    submissionHold: (row.submissionHold ?? null) as ClaimSubmissionHold | null,
    submissionHoldReason: row.submissionHoldReason ?? null,
    submissionHoldAt: row.submissionHoldAt ?? null,
    reviewStatus: (row.reviewStatus ?? null) as ClaimReviewStatus | null,
    reviewStatusAt: row.reviewStatusAt ?? null,
    fileFrom: row.fileFrom ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function calculateAge(dateOfBirth: string, now = new Date()): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const birthDate = new Date(Date.UTC(year, month - 1, day));

  if (
    birthDate.getUTCFullYear() !== year ||
    birthDate.getUTCMonth() !== month - 1 ||
    birthDate.getUTCDate() !== day
  ) {
    return null;
  }

  const today = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  let age = today.getUTCFullYear() - year;
  const birthdayThisYear = new Date(
    Date.UTC(today.getUTCFullYear(), month - 1, day)
  );

  if (today < birthdayThisYear) {
    age -= 1;
  }

  return age;
}

/**
 * Placeholder written to claims.lettershop_submission_id while a print job
 * is being created, so two concurrent sends (double-clicked regenerate,
 * retried submit) cannot both pass the "not sent yet" check. Replaced by
 * the job id on success, cleared again on failure.
 */
export const LETTERSHOP_SEND_PENDING = 'pending';

/** Case types the VBL app charges the deposit for before submission. */
export const PAID_UP_FRONT_CASE_TYPES: ReadonlySet<ClaimCaseType> =
  new Set<ClaimCaseType>(['vbl_refund', 'bav_cashout']);

/** Claimant-side edits are only allowed while the claim is a draft. */
function assertDraft(claim: Pick<Claim, 'status'>): void {
  if (claim.status !== 'draft') {
    throw new Error('Cannot update a submitted claim');
  }
}

/**
 * The GPR wizard saves the SV number and the passport gender under the
 * intake names (sv_nummer, gender); the DRV pack (V0901/A1310/A1002), the
 * letter matching and the payout statement import read claims.vsnr and
 * claims.sex. Write both so a submitted claim can produce its pack.
 */
const GENDER_TO_SEX: Record<string, string> = {
  male: 'male',
  female: 'female',
  // V0901 "divers"; ops can change it to "ohne Angabe" if the client asks.
  other: 'diverse',
};

const VSNR_PATTERN = /^\d{8}[A-Z]\d{3}$/;

export function drvPackPatch(data: Partial<ClaimData>): {
  vsnr?: string | null;
  sex?: string | null;
} {
  const patch: { vsnr?: string | null; sex?: string | null } = {};
  if (data.svNummer !== undefined) {
    // "65 120390 S 512" / "65-120390-S-512" → 65120390S512. Anything that
    // is not a VSNR stays out of the DRV pack (ops see "VSNR missing"
    // instead of a pack with a wrong number); svNummer keeps the input.
    const compact = data.svNummer.replace(/[\s\-/.]+/g, '').toUpperCase();
    patch.vsnr = VSNR_PATTERN.test(compact) ? compact : null;
  }
  if (data.gender !== undefined) {
    patch.sex = GENDER_TO_SEX[data.gender] ?? null;
  }
  return patch;
}

/** True when the save holds an answer that differs from the stored one. */
function hasNewAnswer(existing: Claim, data: Partial<ClaimData>): boolean {
  const stored = {
    ...existing,
    bankDetailsDeferred: !!existing.bankDetailsDeferredAt,
  } as unknown as Record<string, unknown>;
  // As stored in jsonb. Compared without regard to the order of keys:
  // Postgres returns them in its own.
  const norm = (v: unknown) =>
    v === undefined || v === '' ? null : JSON.parse(JSON.stringify(v));
  return Object.entries(data).some(
    ([key, value]) =>
      value !== undefined &&
      !isDeepStrictEqual(norm(value), norm(stored[key] ?? null))
  );
}

const ROUTE_AFTER_POSTING =
  'Invalid routing change: the claim was already submitted to the pension office; use the correction workflow';

export class ClaimsApplicationService {
  /**
   * Create a new claim for a user. `caseType` defaults from the
   * application link (GPR → drv_refund) else vbl_refund; the VBL app's
   * pensionType 'private' later turns that into bav_cashout (updateClaim).
   */
  static async createClaim(
    userId: string,
    applicationId?: string,
    caseType?: ClaimCaseType,
    attribution?: Record<string, unknown> | null,
    initial: Pick<ClaimData, 'identityCertifyingAuthority'> = {},
    termsAcceptance: TermsAcceptance | null = null,
    /** Where the client app was opened from, for the service events. */
    entry: ClaimEntry | null = null
  ): Promise<Claim> {
    try {
      const terms = termsAcceptance
        ? termsAcceptanceRecord(termsAcceptance, new Date())
        : null;
      const resolvedCaseType =
        caseType ?? deriveCaseTypeOnCreate({ applicationId });
      // Referral partner (services/partners.ts): the account's credit
      // (first introduction) wins; else this claim's visits, which the
      // account then adopts. A different partner on this claim's visits is
      // noted for review, never credited.
      await refreshPartnerRegister();
      const visit = creditFor(attribution);
      // First, so that a tagged visit also replaces a website-only credit.
      await adoptUserPartner(userId, visit);
      const [account] = await db
        .select({ partner: users.partner, placement: users.placement })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      const accountPartner = normalizePartner(account?.partner);
      const partner = accountPartner ?? visit.partner;
      const placement = accountPartner
        ? (account?.placement ?? null)
        : visit.placement;
      if (accountPartner && visit.partner && visit.partner !== accountPartner) {
        visit.attribution.resolution.review.push(
          `Account came through ${accountPartner}; this claim's visits name ${visit.partner}`
        );
      }
      const storedAttribution = attribution
        ? { ...attribution, resolution: visit.attribution.resolution }
        : null;
      const result = await db.transaction(async (tx: any) => {
        // Create the claim
        const [newClaim] = await tx
          .insert(claimsTable)
          .values({
            userId,
            applicationId: applicationId || null,
            caseType: resolvedCaseType,
            orderFlow: orderFlowForNewClaim(resolvedCaseType),
            attribution: storedAttribution,
            partner,
            placement,
            identityCertifyingAuthority:
              initial.identityCertifyingAuthority ?? null,
            ...(terms?.columns ?? {}),
            status: 'draft',
            workflowState: 'personal_info',
            completedSteps: {},
            workflowHistory: [
              {
                state: 'personal_info',
                timestamp: new Date().toISOString(),
                triggeredBy: 'user',
                note: 'Claim created',
              },
            ],
          })
          .returning();
        await startIntakeChecks(tx, newClaim);

        // Create initial workflow state
        await tx.insert(claimWorkflowStates).values({
          claimId: newClaim.id,
          state: 'personal_info',
          previousState: null,
          triggeredBy: 'user',
          metadata: { source: 'claim_creation', applicationId },
        });

        // Log the creation
        await tx.insert(auditLogs).values({
          userId,
          action: 'claim_created',
          resource: 'claim',
          resourceId: newClaim.id,
          details: {
            applicationId,
            caseType: resolvedCaseType,
            ...(terms?.details ?? {}),
          },
          ipAddress: termsAcceptance?.ip ?? null,
        });
        await recordClaimEvent(
          'service_requested',
          { id: newClaim.id, userId, caseType: resolvedCaseType },
          {
            route: claimStartRoute(entry, attribution),
            source: 'claim_start',
          },
          tx
        );

        return newClaim;
      });

      await startRefundIntroduction(result.id, userId);
      logger.info(`Claim created for user: ${userId}, claim: ${result.id}`);
      return mapRowToClaim(result);
    } catch (error) {
      logger.error('Error creating claim:', toErrorMeta(error));
      throw new Error('Failed to create claim');
    }
  }

  /**
   * Get a claim by ID with ownership verification
   */
  static async getClaim(
    claimId: string,
    userId: string
  ): Promise<Claim | null> {
    try {
      const result = await db
        .select()
        .from(claimsTable)
        .where(
          and(
            eq(claimsTable.id, claimId),
            eq(claimsTable.userId, userId),
            onlyViewedClaim(claimsTable.id)
          )
        )
        .limit(1);

      // A payout customer's case is not theirs to see before the invitation.
      if (result.length === 0 || (await uninvitedCases(result)).size) {
        return null;
      }

      return mapRowToClaim(result[0]);
    } catch (error) {
      logger.error('Error getting claim:', error);
      throw new Error('Failed to get claim');
    }
  }

  /**
   * Get all claims for a user
   */
  static async getUserClaims(userId: string): Promise<Claim[]> {
    try {
      const result = await db
        .select()
        .from(claimsTable)
        .where(
          and(eq(claimsTable.userId, userId), onlyViewedClaim(claimsTable.id))
        )
        .orderBy(sql`${claimsTable.createdAt} DESC`);

      const hidden = await uninvitedCases(result);
      return result
        .filter((r: (typeof result)[number]) => !hidden.has(r.id))
        .map(mapRowToClaim);
    } catch (error) {
      logger.error('Error getting user claims:', error);
      throw new Error('Failed to get user claims');
    }
  }

  /**
   * Update a claim
   */
  static async updateClaim(
    claimId: string,
    userId: string,
    data: Partial<ClaimData>
  ): Promise<Claim | null> {
    try {
      // Verify ownership first
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        return null;
      }

      // After the order only the identity step is still open.
      if (isIdentityStepUpdate(data) && (await identityStepOpen(existing)))
        return this.saveIdentityAuthority(existing, data);

      // Don't allow updates to submitted claims
      if (
        existing.status === 'submitted' ||
        existing.status === 'processing' ||
        existing.status === 'completed'
      ) {
        throw new Error('Cannot update a submitted claim');
      }

      // Keep case_type in step with the legacy pension_type the VBL app
      // saves ('private' → bAV cash-out). DRV refunds never change.
      const caseTypePatch =
        data.pensionType && existing.caseType !== 'drv_refund'
          ? { caseType: caseTypeForPensionType(data.pensionType) }
          : {};

      // "Add bank details later" is a flag in the API and a timestamp in the
      // table; saving an account clears it.
      const { bankDetailsDeferred, ...columns } = data;
      const deferralPatch =
        bankDetailsDeferred === undefined
          ? {}
          : {
              bankDetailsDeferredAt: bankDetailsDeferred
                ? (existing.bankDetailsDeferredAt ?? new Date())
                : null,
            };

      const result = await db
        .update(claimsTable)
        .set({
          ...columns,
          ...deferralPatch,
          ...caseTypePatch,
          ...(existing.caseType === 'drv_refund' ? drvPackPatch(data) : {}),
          ...employerPatch(existing, data),
          updatedAt: new Date(),
          ...(hasNewAnswer(existing, data)
            ? { lastCustomerActivityAt: new Date() }
            : {}),
        })
        .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
        .returning();

      if (result.length === 0) {
        return null;
      }

      logger.info(`Claim updated: ${claimId}`);
      return mapRowToClaim(result[0]);
    } catch (error) {
      logger.error('Error updating claim:', error);
      throw error;
    }
  }

  /** Who certifies the A1002: the one answer that may follow the order. */
  private static async saveIdentityAuthority(
    existing: Claim,
    data: Partial<ClaimData>
  ): Promise<Claim | null> {
    const [row] = await db
      .update(claimsTable)
      .set({
        identityCertifyingAuthority: data.identityCertifyingAuthority ?? null,
        ...(hasNewAnswer(existing, data)
          ? { lastCustomerActivityAt: new Date() }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(claimsTable.id, existing.id))
      .returning();
    return row ? mapRowToClaim(row) : null;
  }

  /**
   * Delete a draft claim
   */
  static async deleteClaim(claimId: string, userId: string): Promise<boolean> {
    try {
      // Verify ownership and status
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        return false;
      }

      if (existing.status !== 'draft') {
        throw new Error('Only draft claims can be deleted');
      }

      await db.transaction(async (tx: any) => {
        // Delete related records (cascade should handle this, but be explicit)
        await tx
          .delete(claimDocuments)
          .where(eq(claimDocuments.claimId, claimId));
        await tx
          .delete(claimWorkflowStates)
          .where(eq(claimWorkflowStates.claimId, claimId));

        // Delete the claim
        await tx.delete(claimsTable).where(eq(claimsTable.id, claimId));

        // Log the deletion
        await tx.insert(auditLogs).values({
          userId,
          action: 'claim_deleted',
          resource: 'claim',
          resourceId: claimId,
          details: {},
        });
      });

      logger.info(`Claim deleted: ${claimId}`);
      return true;
    } catch (error) {
      logger.error('Error deleting claim:', error);
      throw error;
    }
  }

  // ==================== STEP COMPLETION TRACKING ====================

  /**
   * Mark a step as complete
   */
  static async markStepComplete(
    claimId: string,
    userId: string,
    step: ClaimStepName
  ): Promise<CompletedSteps> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }
      assertDraft(existing);
      const [stop] = await intakeStops(existing, step);
      if (stop) throw new IntakeCheckError(stop);

      const updatedSteps: CompletedSteps = {
        ...existing.completedSteps,
        [step]: true,
      };

      await db
        .update(claimsTable)
        .set({
          completedSteps: updatedSteps,
          updatedAt: new Date(),
          ...(existing.completedSteps?.[step]
            ? {}
            : { lastCustomerActivityAt: new Date() }),
        })
        .where(
          and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId))
        );

      logger.info(`Step marked complete: ${step} for claim: ${claimId}`);
      return updatedSteps;
    } catch (error) {
      if (error instanceof IntakeCheckError) throw error;
      logger.error('Error marking step complete:', error);
      throw error;
    }
  }

  /**
   * Mark a step as incomplete
   */
  static async markStepIncomplete(
    claimId: string,
    userId: string,
    step: ClaimStepName
  ): Promise<CompletedSteps> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }
      assertDraft(existing);

      const updatedSteps: CompletedSteps = {
        ...existing.completedSteps,
        [step]: false,
      };

      await db
        .update(claimsTable)
        .set({
          completedSteps: updatedSteps,
          updatedAt: new Date(),
        })
        .where(
          and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId))
        );

      logger.info(`Step marked incomplete: ${step} for claim: ${claimId}`);
      return updatedSteps;
    } catch (error) {
      logger.error('Error marking step incomplete:', error);
      throw error;
    }
  }

  /**
   * Get completed steps for a claim
   */
  static async getCompletedSteps(
    claimId: string,
    userId: string
  ): Promise<CompletedSteps> {
    const claim = await this.getClaim(claimId, userId);
    if (!claim) {
      throw new Error('Claim not found');
    }
    return claim.completedSteps;
  }

  // ==================== DOCUMENT MANAGEMENT ====================

  /**
   * Add a document to a claim
   */
  static async addDocument(
    claimId: string,
    userId: string,
    documentId: string,
    role: ClaimDocumentRole
  ): Promise<ClaimDocument> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }
      // The certified A1002 follows the order (orders.ts).
      const afterOrder =
        PAPERS_AFTER_ORDER.includes(role) && (await identityStepOpen(existing));
      if (!afterOrder) {
        const refusal = PAPERS_AFTER_ORDER.includes(role)
          ? await identityStepRefusal(existing)
          : null;
        if (refusal) throw new IdentityStepClosedError(refusal);
        assertDraft(existing);
      }

      // Verify the document belongs to the user
      const [doc] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
        .limit(1);

      if (!doc) {
        throw new Error('Document not found or does not belong to user');
      }

      // Extras are attached by ops (attachExtraDocument), never here.
      if (MULTI_DOCUMENT_ROLES.has(role)) {
        throw new Error(`Document role ${role} is reserved for ops`);
      }

      // GPR: a file the automatic check could not confirm is flagged for
      // staff; the client goes on (unchecked-uploads.ts).
      const uncheckedReason =
        existing.caseType === 'drv_refund'
          ? uncheckedReasonOnAttach(role, doc)
          : doc.uncheckedReason;
      if (uncheckedReason !== doc.uncheckedReason) {
        await db
          .update(documents)
          .set({ uncheckedReason })
          .where(eq(documents.id, documentId));
      }

      // Remove any existing document with the same role (replace pattern)
      await db
        .delete(claimDocuments)
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentRole, role)
          )
        );

      // Add the new document
      const [result] = await db
        .insert(claimDocuments)
        .values({
          claimId,
          documentId,
          documentRole: role,
        })
        .returning();

      await db
        .update(claimsTable)
        .set({ lastCustomerActivityAt: new Date() })
        .where(eq(claimsTable.id, claimId));

      if (role === 'abmeldung') {
        await this.fillFromAbmeldung(existing, doc.ocrData);
      }
      if (afterOrder) {
        await onOrderPaperReceived(claimId, role, {
          userId,
          documentId,
          fileName: doc.fileName,
        });
      }

      logger.info(`Document added to claim: ${claimId}, role: ${role}`);
      return {
        id: result.id,
        claimId: result.claimId,
        documentId: result.documentId,
        documentRole: result.documentRole as ClaimDocumentRole,
        createdAt: result.createdAt,
      };
    } catch (error) {
      logger.error('Error adding document to claim:', error);
      throw error;
    }
  }

  /**
   * An uploaded Abmeldebestätigung carries the last German address and the
   * move-out date (abmeldung-ocr). The client confirms them on the step
   * (F2 O06b) and saves them with the claim; this fills only the fields
   * still empty, so the pack has them even if that save never happens,
   * and a value the client typed is never overwritten.
   */
  private static async fillFromAbmeldung(
    claim: Claim,
    ocrData: unknown
  ): Promise<void> {
    const ocr = abmeldungFields(ocrData);
    if (!ocr) return;
    const patch: Partial<typeof claimsTable.$inferInsert> = {};
    if (!claim.germanStreet && ocr.streetAddress)
      patch.germanStreet = ocr.streetAddress;
    if (!claim.germanPostalCode && ocr.postalCode)
      patch.germanPostalCode = ocr.postalCode;
    if (!claim.germanCity && ocr.city) patch.germanCity = ocr.city;
    if (!claim.moveOutDate && ocr.moveOutDate)
      patch.moveOutDate = ocr.moveOutDate;
    if (!Object.keys(patch).length) return;
    await db
      .update(claimsTable)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(claimsTable.id, claim.id));
    logger.info('Claim filled from Abmeldung OCR', {
      claimId: claim.id,
      fields: Object.keys(patch),
    });
  }

  /**
   * Remove a document from a claim
   */
  static async removeDocument(
    claimId: string,
    userId: string,
    documentId: string
  ): Promise<boolean> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }
      // Submitted claims keep their documents; ops work from them.
      assertDraft(existing);

      const result = await db
        .delete(claimDocuments)
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentId, documentId)
          )
        )
        .returning();

      logger.info(`Document removed from claim: ${claimId}`);
      return result.length > 0;
    } catch (error) {
      logger.error('Error removing document from claim:', error);
      throw error;
    }
  }

  /**
   * Get all documents for a claim
   */
  static async getClaimDocuments(
    claimId: string,
    userId: string
  ): Promise<ClaimDocument[]> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }

      const result = await db
        .select({
          id: claimDocuments.id,
          claimId: claimDocuments.claimId,
          documentId: claimDocuments.documentId,
          documentRole: claimDocuments.documentRole,
          createdAt: claimDocuments.createdAt,
          document: {
            id: documents.id,
            fileName: documents.fileName,
            fileType: documents.fileType,
            s3Key: documents.s3Key,
            status: documents.status,
            uncheckedReason: documents.uncheckedReason,
            checkedAt: documents.checkedAt,
          },
        })
        .from(claimDocuments)
        .leftJoin(documents, eq(claimDocuments.documentId, documents.id))
        .where(eq(claimDocuments.claimId, claimId));

      return result.map((row) => ({
        id: row.id,
        claimId: row.claimId,
        documentId: row.documentId,
        documentRole: row.documentRole as ClaimDocumentRole,
        createdAt: row.createdAt,
        document: row.document
          ? {
              id: row.document.id,
              fileName: row.document.fileName,
              fileType: row.document.fileType,
              s3Key: row.document.s3Key,
              status: row.document.status,
              needsCheck:
                !!row.document.uncheckedReason && !row.document.checkedAt,
            }
          : undefined,
      }));
    } catch (error) {
      logger.error('Error getting claim documents:', error);
      throw error;
    }
  }

  // ==================== SIGNATURE ====================

  /**
   * Attach a signature to a claim
   */
  static async attachSignature(
    claimId: string,
    userId: string,
    signatureId: string
  ): Promise<Claim | null> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }
      assertDraft(existing);

      // The signature must be the claimant's own (POST /api/signatures).
      const [signature] = await db
        .select({ id: signatures.id })
        .from(signatures)
        .where(
          and(eq(signatures.id, signatureId), eq(signatures.userId, userId))
        )
        .limit(1);
      if (!signature) {
        throw new Error('Signature not found or does not belong to user');
      }

      const result = await db
        .update(claimsTable)
        .set({
          signatureId,
          signatureCompletedAt: new Date(),
          lastCustomerActivityAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
        .returning();

      if (result.length === 0) {
        return null;
      }

      logger.info(`Signature attached to claim: ${claimId}`);
      return mapRowToClaim(result[0]);
    } catch (error) {
      logger.error('Error attaching signature:', error);
      throw error;
    }
  }

  // ==================== WORKFLOW ====================

  /**
   * Transition workflow state
   */
  static async transitionState(
    claimId: string,
    userId: string,
    newState: ClaimWorkflowState,
    metadata?: Record<string, unknown>
  ): Promise<Claim | null> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }
      // The client moves through the wizard states only while drafting;
      // after submission the workflow belongs to ops.
      assertDraft(existing);

      const previousState = existing.workflowState;

      const result = await db.transaction(async (tx: any) => {
        // Update claim
        const [updatedClaim] = await tx
          .update(claimsTable)
          .set({
            workflowState: newState,
            workflowHistory: sql`${claimsTable.workflowHistory} || ${JSON.stringify(
              [
                {
                  state: newState,
                  previousState,
                  timestamp: new Date().toISOString(),
                  triggeredBy: 'user',
                },
              ]
            )}::jsonb`,
            updatedAt: new Date(),
          })
          .where(
            and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId))
          )
          .returning();

        // Record workflow state transition
        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: newState,
          previousState,
          triggeredBy: 'user',
          metadata: metadata || null,
        });

        return updatedClaim;
      });

      logger.info(
        `Claim workflow transitioned: ${claimId} from ${previousState} to ${newState}`
      );
      return mapRowToClaim(result);
    } catch (error) {
      logger.error('Error transitioning workflow state:', error);
      throw error;
    }
  }

  /**
   * Workflow history for the claim's owner. The metadata holds internal
   * notes, staff names and firm data, so it stays in the admin version.
   */
  static async getWorkflowHistory(
    claimId: string,
    userId: string
  ): Promise<OwnerWorkflowEntry[]> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        throw new Error('Claim not found');
      }

      const result = await db
        .select()
        .from(claimWorkflowStates)
        .where(eq(claimWorkflowStates.claimId, claimId))
        .orderBy(sql`${claimWorkflowStates.createdAt} DESC`);

      // The client's own view: staff reasons on uploads and letters
      // stay out, and a staff upload is not a step of the claim.
      const internal = [
        'decision_type_overridden',
        'decision_upload_rejected',
        'account_file_published',
        'account_file_withdrawn',
      ];
      const shown = result.filter(
        (row) => !internal.includes(String((row.metadata as any)?.action))
      );
      return shown.map((row) => ({
        id: row.id,
        claimId: row.claimId,
        state: row.state,
        previousState: row.previousState,
        createdAt: row.createdAt,
      }));
    } catch (error) {
      logger.error('Error getting workflow history:', error);
      throw error;
    }
  }

  // ==================== SUBMISSION ====================

  /**
   * Validate a claim for submission
   */
  static async validateForSubmission(
    claimId: string,
    userId: string
  ): Promise<ValidationResult> {
    try {
      const claim = await this.getClaim(claimId, userId);
      if (!claim) {
        throw new Error('Claim not found');
      }

      const missingSteps: ClaimStepName[] = [];
      const errors: string[] = [];

      // Universal checks — required for all claim types
      if (!claim.firstName) errors.push('First name is required');
      if (!claim.lastName) errors.push('Last name is required');
      if (!claim.dateOfBirth) errors.push('Date of birth is required');
      if (claim.dateOfBirth) {
        const age = calculateAge(claim.dateOfBirth);
        if (age === null) {
          errors.push('Date of birth is invalid');
        } else if (age < 18) {
          errors.push('Applicant must be at least 18 years old');
        }
      }
      if (!claim.nationality) errors.push('Nationality is required');
      // Spaces only: missing for GPR; the other services stay as they were.
      if (
        !(claim.caseType === 'drv_refund'
          ? claim.placeOfBirth?.trim()
          : claim.placeOfBirth)
      )
        errors.push('Place of birth is required');
      if (!claim.passportNumber) errors.push('Passport number is required');
      if (!claim.currentAddressLine1)
        errors.push('Current address is required');
      if (!claim.currentCity) errors.push('Current city is required');
      if (!claim.currentCountry) errors.push('Current country is required');
      if (!claim.signatureId) errors.push('Signature is required');
      // The VBL app collects the deposit before submission; DRV refunds
      // are fee-on-success and never pay here.
      if (
        PAID_UP_FRONT_CASE_TYPES.has(claim.caseType) &&
        claim.paymentStatus !== 'paid'
      ) {
        errors.push('Payment is required before submission');
      }

      // Check for passport document (required for all)
      const docs = await this.getClaimDocuments(claimId, userId);
      const hasPassport = docs.some((d) => d.documentRole === 'passport');
      if (!hasPassport) errors.push('Passport document is required');

      // bAV cash-out checks — what the client must provide for the
      // Abfindung letters of the claim's route (A: DRV refund granted, B:
      // Kleinstanwartschaft). The letter recipient's address is not the
      // client's: the provider matrix fills it at submission, otherwise
      // the claim waits for ops (see submitClaim).
      if (claim.caseType === 'bav_cashout') {
        errors.push(
          ...validateBavClientIntake(
            claim,
            docs.map((d) => d.documentRole)
          )
        );
      }

      // VddB/VddKO: the institution knows the claimant by the membership /
      // insurance number, so the stage flow asks for it.
      if (
        claim.caseType === 'vbl_refund' &&
        isStagePensionProvider(claim.pensionProvider) &&
        !claim.svNummer?.trim()
      ) {
        errors.push(`${claim.pensionProvider} membership number is required`);
      }

      // DRV refund (GPR app): the full account flow. Decided by the case
      // type, never by which address fields happen to be filled — a VBL
      // claim with a German address is still a VBL claim.
      if (claim.caseType === 'drv_refund') {
        if (!claim.claimType) errors.push('Claim type is required');
        errors.push(...(await intakeStops(claim, null)));
        // Surviving spouse (F2 S01–S13): the late spouse is the insured
        // person and the flow has no last-address step of its own.
        const survivor = isSurvivorClaim(claim);
        if (survivor) {
          errors.push(
            ...validateSurvivorIntake(
              claim,
              docs.map((d) => d.documentRole)
            )
          );
        } else {
          // The pack needs the last German address and the move-out date
          // on every path: with an uploaded Abmeldebestätigung they are
          // read from it and confirmed by the client (F2 O06b), otherwise
          // typed.
          const hasAbmeldung = docs.some((d) => d.documentRole === 'abmeldung');
          if (claim.abmeldungMethod === 'uploaded' && !hasAbmeldung)
            errors.push('Abmeldung document is required');
          if (!claim.germanStreet) errors.push('German address is required');
          if (!claim.germanCity) errors.push('German city is required');
          if (!claim.moveOutDate) errors.push('Move out date is required');
        }
        // Payout account: optional when the client chose "Add bank details
        // later" (the release step asks for it, GPR-Payout-Fields-v2
        // flow.defer); an unmapped currency may be saved without a number.
        if (!claim.bankDetailsDeferredAt) {
          if (!claim.accountHolderName)
            errors.push('Bank account holder name is required');
          if (!claim.bankName) errors.push('Bank name is required');
          const plan = intakePlan(
            countryCode(claim.bankCountry) ?? '',
            claim.requestedCurrency || claim.preferredCurrency
          );
          const numberNeeded = plan.fields.some(
            (f) => f.required && f.key !== 'swiftBic' && f.key !== 'routing'
          );
          if (
            (numberNeeded || plan.branch === 'incomplete') &&
            !claim.iban?.trim() &&
            !claim.accountNumber?.trim()
          )
            errors.push('IBAN or account number is required');
        }
        // Decides the reply form of an own refund; a survivor claim never
        // carries one (handover 17 Dec 2026).
        if (
          !survivor &&
          (claim.germanContributionMonths === null ||
            claim.germanContributionMonths === undefined)
        )
          errors.push('German contribution months are required');
        if (!claim.confirmationAccuracyAccepted)
          errors.push('Accuracy confirmation is required');
        if (!claim.confirmationAuthorizationAccepted)
          errors.push('Authorization confirmation is required');

        // Order first, then identity: the A1002 may follow (orders.ts).
        const orderFirst = isOrderFirst(claim);
        const hasCertifiedId = docs.some(
          (d) => d.documentRole === 'certified_id_form'
        );
        if (!hasCertifiedId && !orderFirst)
          errors.push('Certified identity form is required');

        // Check required steps for GPR
        const requiredSteps: ClaimStepName[] = [
          'claimType',
          ...(survivor
            ? (['lateSpouse', 'passportUpload', 'marriageCertificate'] as const)
            : (['passportUpload'] as const)),
          'currentAddress',
          ...(survivor ? [] : (['lastAddressInGermany'] as const)),
          'bankDetails',
          'signDocuments',
          'identityConfirmationForm',
          'reviewInformation',
          'finalConfirmation',
        ];

        for (const step of requiredSteps) {
          if (orderFirst && STEPS_AFTER_ORDER.includes(step)) continue;
          if (!claim.completedSteps[step]) {
            missingSteps.push(step);
          }
        }
      }

      return {
        isValid: missingSteps.length === 0 && errors.length === 0,
        missingSteps,
        errors,
      };
    } catch (error) {
      logger.error('Error validating claim:', error);
      throw error;
    }
  }

  /**
   * Submit a claim. Only a draft can be submitted, and VBL/bAV claims only
   * once the deposit is paid (DRV refunds are fee-on-success). The status
   * flip is conditional on status = 'draft', so a double click or a retried
   * request cannot submit — and dispatch — the same claim twice.
   *
   * For a GPR claim this is the order ("Order refund service with
   * obligation to pay"): the order row is written with the status. On an
   * order-first claim a retry gives back the order already placed.
   */
  static async submitClaim(
    claimId: string,
    userId: string,
    termsAcceptance: TermsAcceptance | null = null,
    choices: {
      earlyStart?: boolean;
      termsTextVersion?: string;
      consequencesTextVersion?: string;
    } = {}
  ): Promise<Claim> {
    try {
      const current = await this.getClaim(claimId, userId);
      if (!current) {
        throw new Error('Claim not found');
      }
      if (current.status !== 'draft') {
        if (isOrderFirst(current) && (await getOrder(claimId))) return current;
        throw new Error('Claim has already been submitted');
      }
      if (isOrderFirst(current) && !termsAcceptance) {
        throw new Error(
          'Claim validation failed: the Service Terms have to be accepted'
        );
      }

      // bAV: fill the letter address from the provider matrix when the
      // claim has none (non-fatal; validation reports what is still missing).
      try {
        await this.applyProviderAddress(claimId, userId);
      } catch (fillError) {
        logger.warn('Provider address fill failed', {
          claimId,
          error:
            fillError instanceof Error ? fillError.message : String(fillError),
        });
      }

      // Validate first
      const validation = await this.validateForSubmission(claimId, userId);
      if (!validation.isValid) {
        throw new Error(
          `Claim validation failed: ${validation.errors.join(', ')}`
        );
      }

      // "By submitting, you agree": this acceptance concluded the contract,
      // so it replaces the one from the claim start.
      const submittedAt = new Date();
      const terms = termsAcceptance
        ? termsAcceptanceRecord(termsAcceptance, submittedAt)
        : null;

      // Every route: the filing date of the eligibility check decides when
      // the identity step opens (services/identity-window). Not for a late
      // spouse's claim: that check was about the person's own refund.
      const { ClaimReviewService: Reviews } = await import('./claim-review');
      const fileFrom =
        isOrderFirst(current) && !current.fileFrom && !isSurvivorClaim(current)
          ? await Reviews.fileFromLead(userId)
          : null;

      const result = await db.transaction(async (tx: any) => {
        // Update claim status — only if it is still a draft (see above).
        const [updatedClaim] = await tx
          .update(claimsTable)
          .set({
            status: 'submitted',
            workflowState: 'submitted',
            submittedAt,
            lastCustomerActivityAt: submittedAt,
            ...(fileFrom ? { fileFrom } : {}),
            ...(terms?.columns ?? {}),
            workflowHistory: sql`${claimsTable.workflowHistory} || ${JSON.stringify(
              [
                {
                  state: 'submitted',
                  timestamp: new Date().toISOString(),
                  triggeredBy: 'user',
                  note: 'Claim submitted by user',
                },
              ]
            )}::jsonb`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(claimsTable.id, claimId),
              eq(claimsTable.userId, userId),
              eq(claimsTable.status, 'draft')
            )
          )
          .returning();
        if (!updatedClaim) {
          // A double click: the other request placed the order.
          if (isOrderFirst(current)) return null;
          throw new Error('Claim has already been submitted');
        }

        if (current.caseType === 'drv_refund') {
          await placeOrder(tx, {
            claimId,
            userId,
            placedAt: submittedAt,
            terms: termsAcceptance,
            earlyStart: choices.earlyStart ?? null,
            termsTextVersion: choices.termsTextVersion ?? null,
            consequencesTextVersion: choices.consequencesTextVersion ?? null,
          });
          await recordOrderSignature(tx, updatedClaim, submittedAt);
          await startIdentityWindow(
            { id: claimId, orderFlow: current.orderFlow },
            fileFrom ?? current.fileFrom ?? null,
            tx
          );
          await localPensionToV0901(tx, updatedClaim);
        }

        // Record workflow transition
        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: 'submitted',
          previousState: 'review',
          triggeredBy: 'user',
          // Listed in the client's account ("You submitted …").
          metadata: {
            action: 'user_submission',
            clientActivity: CLIENT_SUBMISSION_MARK,
          },
        });

        // Audit log
        await tx.insert(auditLogs).values({
          userId,
          action: 'claim_submitted',
          resource: 'claim',
          resourceId: claimId,
          details: {
            submittedAt: submittedAt.toISOString(),
            ...(choices.earlyStart === undefined
              ? {}
              : { earlyStart: choices.earlyStart }),
            ...(choices.termsTextVersion
              ? { termsTextVersion: choices.termsTextVersion }
              : {}),
            ...(choices.consequencesTextVersion
              ? { consequencesTextVersion: choices.consequencesTextVersion }
              : {}),
            ...(terms?.details ?? {}),
          },
          ipAddress: termsAcceptance?.ip ?? null,
        });
        await recordClaimEvent(
          'service_agreed',
          { id: claimId, userId, caseType: current.caseType },
          {
            source: 'claim_submission',
            occurredAt: submittedAt,
          },
          tx
        );
        await recordOpportunity(updatedClaim, submittedAt, tx);

        if (current.caseType === 'drv_refund') {
          await syncUploadTask(tx, claimId, {
            actorId: null,
            reason: 'Ordered with a file the automatic check did not confirm',
          });
        }

        return updatedClaim;
      });
      if (!result) return (await this.getClaim(claimId, userId))!;

      logger.info(`Claim submitted: ${claimId}`);
      if (current.caseType === 'drv_refund') {
        const { stopRemindersAfterOrder } =
          await import('./leads/gpr-eligibility');
        await stopRemindersAfterOrder(userId);
      }

      // Law-firm claims wait for the ATLAES check before the firm sees
      // them (claim-review.ts); set before dispatch hands them over.
      if (
        (result.handlingRoute ??
          defaultHandlingRoute(resolveCaseType(result))) === 'law_firm'
      ) {
        try {
          const { ClaimReviewService } = await import('./claim-review');
          await ClaimReviewService.startReview(claimId, {
            triggeredBy: 'user',
            userId,
          });
        } catch (reviewError) {
          logger.error('Failed to start the ATLAES check', {
            claimId,
            error:
              reviewError instanceof Error
                ? reviewError.message
                : String(reviewError),
          });
        }
      }

      await this.dispatchSubmittedClaim(claimId, userId, result);
      return (await this.getClaim(claimId, userId)) ?? mapRowToClaim(result);
    } catch (error) {
      logger.error('Error submitting claim:', error);
      throw error;
    }
  }

  /**
   * Sends a just-submitted claim on its way. Never fails the submission:
   * whatever cannot go out automatically puts the claim on a submission
   * hold (ClaimHoldService: stored on the claim, visible in the admin,
   * mailed to ops) instead of only being logged.
   *
   * - bAV cash-out: the Abfindung package (services/bav-letters), stored
   *   for the law firm or mailed via the lettershop on direct handling.
   *   Without a complete recipient address (no provider-matrix row) the
   *   claim waits for ops to enter it: no package, no lettershop job.
   * - DRV refund (GPR): never the VBL L203 or the lettershop. Via
   *   Vividius ('law_firm') the claim is handed to the default firm and
   *   its portal builds the DRV pack at the first download
   *   (LawFirmService.ensureSubmissionPack); on the direct route admin
   *   generates, releases and records the dispatch (DirectSubmissionService).
   * - VddB/VddKO: no claim form for these institutions exists yet, so the
   *   claim is held for manual submission; it is never mailed with the
   *   VBL L203.
   * - Everything else: the VBL L203 package, mailed via the lettershop
   *   unless the claim is handled by the law firm.
   *
   * Law-firm claims are assigned to the default firm here (released to it
   * unless a hold applies; see LawFirmService.assignClaimToDefaultFirm).
   */
  private static async dispatchSubmittedClaim(
    claimId: string,
    userId: string,
    row: any
  ): Promise<void> {
    const caseType = resolveCaseType(row);
    const handlingRoute = row.handlingRoute ?? defaultHandlingRoute(caseType);
    const hold = (
      kind: ClaimSubmissionHold,
      reason: string,
      detailLines: string[] = []
    ) =>
      ClaimHoldService.setHold(claimId, kind, reason, {
        triggeredBy: 'system',
        userId,
        detailLines,
      }).catch((holdError) =>
        logger.error('Failed to put the claim on hold', {
          claimId,
          kind,
          error:
            holdError instanceof Error ? holdError.message : String(holdError),
        })
      );

    if (caseType === 'drv_refund') {
      if (handlingRoute === 'law_firm') {
        // The firm's portal builds the DRV pack at its first download.
        await this.handToLawFirm(claimId);
        return;
      }
      logger.info(
        'DRV claim submitted: direct route, admin generates and releases the pack',
        { claimId, handlingRoute }
      );
      return;
    }

    if (caseType === 'bav_cashout') {
      const recipientErrors = validateBavRecipient(row);
      if (recipientErrors.length > 0) {
        const recipient =
          row.bavRecipientName || row.bavProviderName || 'the recipient';
        await hold(
          'awaiting_provider_data',
          `No postal address for the letter recipient "${recipient}"` +
            (row.bavProviderName
              ? ` (the provider matrix has no complete entry for "${row.bavProviderName}")`
              : '') +
            '. The letter package has not been generated.',
          [
            'Enter the recipient in the admin claim page (optionally saving it to the provider matrix); the package is generated when it is saved.',
          ]
        );
        // Assigned to the firm but not released until ops enter the address.
        if (handlingRoute === 'law_firm') await this.handToLawFirm(claimId);
        return;
      }
      try {
        const { BavLetterPackageService } = await import('./bav-letters');
        const pkg = await BavLetterPackageService.generateAndStoreForClaim(
          claimId,
          userId
        );
        if (handlingRoute === 'law_firm') {
          logger.info(
            'bAV package stored for the law firm; lettershop skipped',
            { claimId, templateId: pkg.templateId }
          );
        } else {
          await this.sendPackageToLettershopOnce(
            claimId,
            pkg.bytes,
            pkg.copy?.bytes ?? null,
            userId
          );
        }
      } catch (pkgError) {
        const message =
          pkgError instanceof Error ? pkgError.message : String(pkgError);
        logger.warn('Failed to generate bAV package after submission', {
          claimId,
          error: message,
        });
        await hold(
          'package_generation_failed',
          `The bAV letter package could not be generated: ${message}`
        );
      }
      if (handlingRoute === 'law_firm') await this.handToLawFirm(claimId);
      return;
    }

    // KVBW ZVK, VddB, VddKO: admin builds the direct pack (cover letter,
    // application, Postempfangsvollmacht) on the claim's direct-submission
    // card; recording the dispatch there clears this hold.
    const directProvider = directProviderCodeOf(row.pensionProvider);
    if (directProvider) {
      const provider = row.pensionProvider as string;
      await hold(
        'manual_submission_required',
        `${provider} claim: submitted by the client via the postal agent, not through the lettershop. Generate the pack on the claim's "Direct submission" card, release it, post it and record the dispatch.`,
        [
          `${provider} insurance number: ${row.svNummer || 'not given'}`,
          directProvider === 'KVBW_ZVK'
            ? 'Upload the completed, client-signed KVBW application form first.'
            : `Add the ${provider} form "Angaben zur Steuer-Identifikationsnummer" as an extra document.`,
        ]
      );
      return;
    }

    if (isStagePensionProvider(row.pensionProvider)) {
      const provider = row.pensionProvider as string;
      await hold(
        'manual_submission_required',
        `${provider} claim: there is no ${provider} claim form in the system yet, so the claim was not sent to the lettershop. Submit it to ${provider} manually.`,
        [
          `${provider} membership number: ${row.svNummer || 'not given'}`,
          'Mark the claim as manually submitted in the admin once it has been sent.',
        ]
      );
      return;
    }

    if (!isVblPensionProvider(row.pensionProvider)) {
      const provider = row.pensionProvider as string;
      await hold(
        'manual_submission_required',
        `${provider} claim: the only claim form in the system is the VBL L203, which is VBL's form and addressed to VBL in Karlsruhe, so the claim was not sent to the lettershop. Submit it to ${provider} manually.`,
        [
          `${provider} insurance number: ${row.svNummer || 'not given'}`,
          'Mark the claim as manually submitted in the admin once it has been sent.',
        ]
      );
      return;
    }

    // The combined VBL claim PDF (L203). Lazy imports: './claim-pdf'
    // imports this module, and lettershop.ts the claims schema/db.
    try {
      const { ClaimPdfService } = await import('./claim-pdf');
      const { bytes } = await ClaimPdfService.generateAndStoreForClaim(
        claimId,
        userId
      );
      // Claims routed to the law firm are NOT mailed: the package stays in
      // S3 for the law firm to pick up and submit themselves. A lettershop
      // failure is logged; the submission stands.
      if (handlingRoute === 'law_firm') {
        logger.info('Lettershop skipped: claim is handled by the law firm', {
          claimId,
        });
        await this.handToLawFirm(claimId);
      } else {
        await this.sendPackageToLettershopOnce(claimId, bytes, null, userId);
      }
    } catch (pdfError) {
      const message =
        pdfError instanceof Error ? pdfError.message : String(pdfError);
      logger.warn('Failed to generate claim PDF after submission', {
        claimId,
        error: message,
      });
      await hold(
        'package_generation_failed',
        `The claim PDF could not be generated, so nothing was sent to the lettershop: ${message}`,
        [
          'Complete the missing data and regenerate the PDF from the admin claim page; on direct handling it then goes to the lettershop.',
        ]
      );
      if (handlingRoute === 'law_firm') await this.handToLawFirm(claimId);
    }
  }

  /**
   * Assigns a just-submitted law-firm claim to the default firm (released
   * to it unless a hold applies). Non-fatal: the submission stands and ops
   * can assign via the routing switch. Lazy import: law-firm.ts imports
   * this module.
   */
  private static async handToLawFirm(claimId: string): Promise<void> {
    try {
      const { LawFirmService } = await import('./law-firm');
      await LawFirmService.assignClaimToDefaultFirm(claimId, null, {
        regeneratePackage: false,
      });
    } catch (error) {
      logger.error('Failed to hand the claim to the law firm', {
        claimId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Sends the generated package to the lettershop unless a job already
   * exists or is being created for the claim. The claim row is marked
   * 'pending' first with a conditional UPDATE, so concurrent callers (a
   * double-clicked regenerate) cannot both create a print job; the mark is
   * replaced by the job id on success and cleared on failure. Errors are
   * logged, never thrown (the submission or regeneration stands). Returns
   * true when a job was created.
   */
  private static async sendPackageToLettershopOnce(
    claimId: string,
    bytes: Uint8Array,
    copyBytes: Uint8Array | null,
    actorId: string
  ): Promise<boolean> {
    const [claimed] = await db
      .update(claimsTable)
      .set({ lettershopSubmissionId: LETTERSHOP_SEND_PENDING })
      .where(
        and(
          eq(claimsTable.id, claimId),
          sql`${claimsTable.lettershopSubmissionId} is null`,
          sql`${claimsTable.status} <> 'draft'`
        )
      )
      .returning({ id: claimsTable.id });
    if (!claimed) {
      logger.info('Lettershop send skipped: job exists or is in progress', {
        claimId,
      });
      return false;
    }
    const releaseMark = () =>
      db
        .update(claimsTable)
        .set({ lettershopSubmissionId: null })
        .where(
          and(
            eq(claimsTable.id, claimId),
            eq(claimsTable.lettershopSubmissionId, LETTERSHOP_SEND_PENDING)
          )
        );
    try {
      const { LettershopService } = await import('./lettershop');
      const sent = await LettershopService.sendClaimPdf(
        claimId,
        bytes,
        actorId
      );
      if (!sent) {
        await releaseMark();
        return false;
      }
      // sendClaimPdf stores the job id itself; this only replaces the mark
      // when it did not (e.g. a stubbed service in tests).
      await db
        .update(claimsTable)
        .set({ lettershopSubmissionId: sent.submissionId })
        .where(
          and(
            eq(claimsTable.id, claimId),
            eq(claimsTable.lettershopSubmissionId, LETTERSHOP_SEND_PENDING)
          )
        );
      if (copyBytes) {
        await LettershopService.sendClaimPdf(
          claimId,
          copyBytes,
          actorId,
          'copy'
        );
      }
      return true;
    } catch (lettershopError) {
      logger.warn('Failed to submit claim package to lettershop', {
        claimId,
        error:
          lettershopError instanceof Error
            ? lettershopError.message
            : String(lettershopError),
      });
      await releaseMark().catch(() => undefined);
      return false;
    }
  }

  // ==================== CONFIRM-STEP STOP ====================

  /**
   * Stop a refund application from the Confirm step, when the user answers
   * "Yes" to one of the four disqualifying questions.
   *
   * No schema migration is used: the stopped state reuses the existing
   * 'rejected' status/workflow value, disambiguated from an admin rejection by
   * the audit action ('claim_stopped_confirm') and the workflow-state metadata
   * (action: 'confirm_stop', including which question(s) triggered it and the
   * manual-refund signal). No Stripe refund is issued here — the stopped state
   * + audit entry is the ops signal for a manual full €199 deposit refund.
   */
  static async stopClaimFromConfirm(
    claimId: string,
    userId: string,
    reasons: string[]
  ): Promise<Claim | null> {
    try {
      const existing = await this.getClaim(claimId, userId);
      if (!existing) {
        return null;
      }

      // Only in-progress claims can be stopped this way. A claim that is
      // already submitted/processing/completed/rejected is terminal.
      if (
        existing.status === 'submitted' ||
        existing.status === 'processing' ||
        existing.status === 'completed' ||
        existing.status === 'rejected'
      ) {
        throw new Error(`Cannot stop a claim with status '${existing.status}'`);
      }

      const previousState = existing.workflowState;

      const result = await db.transaction(async (tx: any) => {
        const [updatedClaim] = await tx
          .update(claimsTable)
          .set({
            status: 'rejected',
            workflowState: 'rejected',
            workflowHistory: sql`${claimsTable.workflowHistory} || ${JSON.stringify(
              [
                {
                  state: 'rejected',
                  previousState,
                  timestamp: new Date().toISOString(),
                  triggeredBy: 'user',
                  note: 'Stopped at confirm step (disqualifying answer)',
                },
              ]
            )}::jsonb`,
            updatedAt: new Date(),
          })
          .where(
            and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId))
          )
          .returning();

        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: 'rejected',
          previousState,
          triggeredBy: 'user',
          metadata: {
            action: 'confirm_stop',
            reasons,
            refund: 'manual_deposit_199',
            source: 'confirm_step',
          },
        });

        await tx.insert(auditLogs).values({
          userId,
          action: 'claim_stopped_confirm',
          resource: 'claim',
          resourceId: claimId,
          details: { reasons, refund: 'manual_deposit_199' },
        });

        return updatedClaim;
      });

      // Client-update engine: no routine "still waiting" mail on a closed
      // claim. Non-fatal; the engine also checks the status itself.
      try {
        const { ClientUpdatesService } = await import('./client-updates');
        await ClientUpdatesService.onCaseClosed(claimId, 'client_stopped');
      } catch (error) {
        logger.error('Client-update close hook failed', { claimId, error });
      }
      logger.info(
        `Claim stopped at confirm step: ${claimId} (reasons: ${reasons.join(', ')})`
      );
      return mapRowToClaim(result);
    } catch (error) {
      logger.error('Error stopping claim at confirm step:', error);
      throw error;
    }
  }

  // ==================== ADMIN ====================

  /**
   * Get all claims with optional status filter and pagination (admin only)
   */
  static async getAllClaims(
    filters: ClaimListFilters & {
      sort?: 'submittedAt' | 'updatedAt' | 'createdAt';
      dir?: 'asc' | 'desc';
      page?: number;
      limit?: number;
    }
  ): Promise<{ claims: any[]; total: number; page: number; limit: number }> {
    try {
      const page = filters.page || 1;
      const limit = filters.limit || 20;
      const offset = (page - 1) * limit;
      const sortColumn =
        filters.sort === 'submittedAt'
          ? claimsTable.submittedAt
          : filters.sort === 'updatedAt'
            ? claimsTable.updatedAt
            : claimsTable.createdAt;
      const orderBy =
        filters.dir === 'asc'
          ? sql`${sortColumn} asc nulls last`
          : desc(sortColumn);

      const whereClause = claimListConditions(filters);

      // Get total count (joined so the email search applies here too)
      const [countResult] = await db
        .select({ value: count() })
        .from(claimsTable)
        .leftJoin(users, eq(claimsTable.userId, users.id))
        .where(whereClause);
      const total = countResult?.value || 0;

      // One profile per user: a second row must not repeat a claim, which
      // would push another one off the page.
      const profile = db
        .selectDistinctOn([profiles.userId], {
          userId: profiles.userId,
          firstName: profiles.firstName,
          lastName: profiles.lastName,
        })
        .from(profiles)
        .orderBy(profiles.userId, desc(profiles.updatedAt), profiles.id)
        .as('profile');

      // Get claims with user info
      const result = await db
        .select({
          id: claimsTable.id,
          userId: claimsTable.userId,
          status: claimsTable.status,
          workflowState: claimsTable.workflowState,
          claimType: claimsTable.claimType,
          firstName: claimsTable.firstName,
          lastName: claimsTable.lastName,
          submittedAt: claimsTable.submittedAt,
          paymentStatus: claimsTable.paymentStatus,
          pensionType: claimsTable.pensionType,
          caseType: claimsTable.caseType,
          applicationId: claimsTable.applicationId,
          handlingRoute: claimsTable.handlingRoute,
          lawFirmRef: claimsTable.lawFirmRef,
          lawFirmCaseState: claimsTable.lawFirmCaseState,
          bavSettlementList: claimsTable.bavSettlementList,
          pensionProvider: claimsTable.pensionProvider,
          bavProviderName: claimsTable.bavProviderName,
          submissionHold: claimsTable.submissionHold,
          submissionHoldReason: claimsTable.submissionHoldReason,
          reviewStatus: claimsTable.reviewStatus,
          fileFrom: claimsTable.fileFrom,
          createdAt: claimsTable.createdAt,
          updatedAt: claimsTable.updatedAt,
          userEmail: users.email,
          profileFirstName: profile.firstName,
          profileLastName: profile.lastName,
        })
        .from(claimsTable)
        .leftJoin(users, eq(claimsTable.userId, users.id))
        .leftJoin(profile, eq(profile.userId, users.id))
        .where(whereClause)
        .orderBy(orderBy)
        .limit(limit)
        .offset(offset);

      const claims = result.map((row) => ({
        id: row.id,
        userId: row.userId,
        status: row.status,
        workflowState: row.workflowState,
        claimType: row.claimType,
        caseType: resolveCaseType(row),
        applicantName:
          row.firstName && row.lastName
            ? `${row.firstName} ${row.lastName}`
            : row.profileFirstName && row.profileLastName
              ? `${row.profileFirstName} ${row.profileLastName}`
              : null,
        applicantEmail: row.userEmail,
        paymentStatus: row.paymentStatus,
        pensionType: row.pensionType,
        handlingRoute:
          row.handlingRoute ?? defaultHandlingRoute(resolveCaseType(row)),
        lawFirmRef: row.lawFirmRef,
        lawFirmCaseState:
          (row.handlingRoute ?? defaultHandlingRoute(resolveCaseType(row))) ===
          'law_firm'
            ? (row.lawFirmCaseState ?? 'new')
            : null,
        bavSettlementList: row.bavSettlementList ?? null,
        pensionProvider: row.pensionProvider ?? row.bavProviderName ?? null,
        submissionHold: row.submissionHold ?? null,
        submissionHoldReason: row.submissionHoldReason ?? null,
        reviewStatus: row.reviewStatus ?? null,
        fileFrom: row.fileFrom ?? null,
        submittedAt: row.submittedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));

      return { claims, total, page, limit };
    } catch (error) {
      logger.error('Error getting all claims:', error);
      throw new Error('Failed to get claims');
    }
  }

  /**
   * Get a claim by ID without ownership check (admin only)
   */
  static async getClaimAsAdmin(
    claimId: string
  ): Promise<(Claim & { termsAcceptedIp: string | null }) | null> {
    try {
      const result = await db
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .limit(1);

      if (result.length === 0) {
        return null;
      }

      return {
        ...mapRowToClaim(result[0]),
        termsAcceptedIp: result[0].termsAcceptedIp ?? null,
      };
    } catch (error) {
      logger.error('Error getting claim as admin:', error);
      throw new Error('Failed to get claim');
    }
  }

  /**
   * Get user info for a claim (admin only)
   */
  static async getClaimUserInfo(claimId: string): Promise<{
    email: string;
    firstName: string | null;
    lastName: string | null;
  } | null> {
    try {
      const result = await db
        .select({
          email: users.email,
          firstName: profiles.firstName,
          lastName: profiles.lastName,
        })
        .from(claimsTable)
        .innerJoin(users, eq(claimsTable.userId, users.id))
        .leftJoin(profiles, eq(profiles.userId, users.id))
        .where(eq(claimsTable.id, claimId))
        .limit(1);

      return result[0] || null;
    } catch (error) {
      logger.error('Error getting claim user info:', error);
      throw new Error('Failed to get claim user info');
    }
  }

  // Valid status transitions for admin
  private static readonly VALID_TRANSITIONS: Record<string, string[]> = {
    submitted: ['processing'],
    processing: ['completed', 'rejected'],
  };

  /**
   * Update claim status with forward-only transitions (admin only)
   */
  static async updateClaimStatus(
    claimId: string,
    newStatus: string,
    adminUserId: string,
    note?: string,
    /** Closing and reopening of GPR claims (eligibility-decisions.ts). */
    decision?: {
      /** Statuses it starts from, instead of the ordinary transitions. */
      from: string[];
      metadata: Record<string, unknown>;
      /** First in the transaction; locks and checks the claim. */
      before: (tx: any) => Promise<void>;
    }
  ): Promise<Claim> {
    try {
      const claim = await this.getClaimAsAdmin(claimId);
      if (!claim) {
        throw new Error('Claim not found');
      }

      const currentStatus = claim.status;
      const allowedTransitions = this.VALID_TRANSITIONS[currentStatus] || [];

      if (
        decision
          ? !decision.from.includes(currentStatus)
          : !allowedTransitions.includes(newStatus)
      ) {
        throw new Error(
          `Invalid transition: cannot move from '${currentStatus}' to '${newStatus}'. Allowed: ${allowedTransitions.join(', ') || 'none'}`
        );
      }

      const result = await db.transaction(async (tx: any) => {
        await decision?.before(tx);
        // Update claim status and workflow state
        const [updatedClaim] = await tx
          .update(claimsTable)
          .set({
            status: newStatus,
            workflowState: newStatus,
            workflowHistory: sql`${claimsTable.workflowHistory} || ${JSON.stringify(
              [
                {
                  state: newStatus,
                  previousState: currentStatus,
                  timestamp: new Date().toISOString(),
                  triggeredBy: 'admin',
                  note: note || `Status changed to ${newStatus}`,
                },
              ]
            )}::jsonb`,
            updatedAt: new Date(),
          })
          .where(eq(claimsTable.id, claimId))
          .returning();

        // Record workflow state
        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: newStatus,
          previousState: currentStatus,
          triggeredBy: 'admin',
          metadata: {
            adminUserId,
            note,
            action: 'status_update',
            ...decision?.metadata,
          },
        });

        // Audit log
        await tx.insert(auditLogs).values({
          userId: adminUserId,
          action: 'claim_status_updated',
          resource: 'claim',
          resourceId: claimId,
          details: {
            previousStatus: currentStatus,
            newStatus,
            note,
          },
        });
        await StaffTaskSources.reviewChanged(tx, claimId, {
          actorId: adminUserId,
          reason: `Claim ${newStatus}`,
        });
        if (newStatus === 'completed')
          await recordClaimEvent(
            'service_completed',
            { id: claimId, userId: claim.userId, caseType: claim.caseType },
            { source: 'claim_status', actorId: adminUserId },
            tx
          );

        return updatedClaim;
      });

      if (newStatus === 'rejected' || newStatus === 'completed') {
        const { LawFirmService } = await import('./law-firm');
        await LawFirmService.withdrawEnded(
          claimId,
          adminUserId,
          `claim ${newStatus}`
        );
      }

      // Client-update engine: no routine "still waiting" mail on a closed
      // claim, and a reopened one starts again. Non-fatal; the engine also
      // checks the status itself.
      try {
        const { ClientUpdatesService } = await import('./client-updates');
        await ClientUpdatesService.onStatusChanged(claimId, newStatus);
      } catch (error) {
        logger.error('Client-update status hook failed', { claimId, error });
      }
      logger.info(
        `Claim ${claimId} status updated: ${currentStatus} -> ${newStatus} by admin ${adminUserId}`
      );
      return mapRowToClaim(result);
    } catch (error) {
      logger.error('Error updating claim status:', error);
      throw error;
    }
  }

  /**
   * Set how a claim is handled after submission (admin only). Orthogonal
   * to status: allowed in any status, but once the letter has gone to the
   * lettershop the switch only affects future (re)sends, so that case is
   * refused to avoid a second physical letter.
   */
  static async setHandlingRoute(
    claimId: string,
    adminUserId: string,
    input: {
      handlingRoute: ClaimHandlingRoute;
      payoutTarget?: ClaimPayoutTarget | null;
      lawFirmRef?: string | null;
      note?: string;
    }
  ): Promise<Claim> {
    try {
      const claim = await this.getClaimAsAdmin(claimId);
      if (!claim) {
        throw new Error('Claim not found');
      }
      const previousRoute =
        claim.handlingRoute ?? defaultHandlingRoute(claim.caseType);
      const routeChanged = previousRoute !== input.handlingRoute;
      const leavesLawFirm =
        previousRoute === 'law_firm' && input.handlingRoute !== 'law_firm';
      // After the submission to the DRV (firm posting date or recorded
      // direct dispatch) the ordinary route switch is locked (direct-route
      // spec 29 Oct 2026): route, mandate and bank changes already
      // communicated to the DRV go through the correction workflow.
      const [submission] = await db
        .select({
          lawFirmSubmittedAt: claimsTable.lawFirmSubmittedAt,
          submissionDispatchedAt: claimsTable.submissionDispatchedAt,
        })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .limit(1);
      if (routeChanged && submission && submittedToDrv(submission)) {
        throw new Error(ROUTE_AFTER_POSTING);
      }
      if (
        claim.lettershopSubmissionId &&
        input.handlingRoute === 'law_firm' &&
        previousRoute !== 'law_firm'
      ) {
        throw new Error(
          'Invalid routing change: this claim was already sent to the lettershop'
        );
      }

      // The firm may still post the pack it has: its portal shows the stop
      // at once, the route changes after its answer.
      if (leavesLawFirm && claim.caseType === 'drv_refund') {
        const { CorrectionHoldsService } = await import('./correction-holds');
        if (
          await CorrectionHoldsService.stopForRouteChange(claimId, adminUserId)
        )
          throw new Error(`Invalid routing change: ${FIRM_HAS_PACK}`);
      }

      // Direct handling always pays the client and has no law-firm file.
      const payoutTarget =
        input.handlingRoute === 'law_firm'
          ? (input.payoutTarget ?? claim.payoutTarget ?? 'client')
          : null;
      const lawFirmRef =
        input.handlingRoute === 'law_firm'
          ? input.lawFirmRef?.trim() || claim.lawFirmRef || null
          : null;
      const now = new Date();
      // Another Aktenzeichen before the posting: the pack with the old one
      // is replaced, as when the firm changes it (setFirmReference).
      let newReference = false;
      let clearedPack: string | null = null;
      let heldPack: typeof claimsTable.$inferSelect | null = null;

      const result = await db.transaction(async (tx: any) => {
        // Decided under the lock: the firm may post or download meanwhile.
        const [locked] = await tx
          .select()
          .from(claimsTable)
          .where(eq(claimsTable.id, claimId))
          .for('update');
        if (routeChanged && submittedToDrv(locked))
          throw new Error(ROUTE_AFTER_POSTING);
        if (routeChanged)
          await guardRouteChange(
            tx,
            claimId,
            leavesLawFirm && claim.caseType === 'drv_refund',
            adminUserId
          );
        newReference =
          !routeChanged &&
          !!locked.submissionPackS3Key &&
          !locked.lawFirmSubmittedAt &&
          input.handlingRoute === 'law_firm' &&
          (locked.lawFirmRef ?? null) !== lawFirmRef;
        if (routeChanged || newReference) {
          clearedPack = locked.submissionPackS3Key;
          // The firm must not post the copy with the old number.
          if (newReference) {
            const { CorrectionHoldsService } =
              await import('./correction-holds');
            heldPack = await CorrectionHoldsService.holdForNewPack(
              tx,
              claimId,
              'The Aktenzeichen was changed by ATLAES',
              adminUserId
            );
          }
          await PackVersionsService.lockCurrent(tx, claimId);
          await PackVersionsService.supersede(tx, claimId, {
            reason: routeChanged ? 'route_changed' : 'reference_changed',
            note: input.note,
            actorId: adminUserId,
          });
        }
        const [updatedClaim] = await tx
          .update(claimsTable)
          .set({
            handlingRoute: input.handlingRoute,
            handlingRouteSetAt: now,
            handlingRouteSetBy: adminUserId,
            payoutTarget,
            lawFirmRef,
            // A route change before submission takes the old pack out of
            // dispatch: the frozen pack and the route-specific release
            // fields are cleared so the documents regenerate for the new
            // route (and new signatures are collected).
            ...(routeChanged
              ? {
                  submissionPackS3Key: null,
                  submissionPackGeneratedAt: null,
                  submissionPackManifest: null,
                  directPackReleasedAt: null,
                  directPackReleasedBy: null,
                  lawFirmReleasedAt: null,
                  lawFirmReleasedBy: null,
                  lawFirmRereleasedUntil: null,
                  lawFirmStoppedAt: null,
                  lawFirmDownloadedAt: null,
                }
              : {}),
            ...(newReference
              ? {
                  submissionPackS3Key: null,
                  submissionPackGeneratedAt: null,
                  submissionPackManifest: null,
                }
              : {}),
            // Off the law-firm route the ATLAES check no longer applies;
            // back on it, the case is checked again (new pack, new
            // signatures).
            ...(leavesLawFirm
              ? {
                  reviewStatus: null,
                  reviewStatusAt: null,
                  reviewApprovedBy: null,
                }
              : {}),
            updatedAt: now,
          })
          .where(eq(claimsTable.id, claimId))
          .returning();
        if (routeChanged && claim.caseType === 'drv_refund') {
          await syncSignatureTask(tx, claimId, adminUserId);
          await officeFactsChanged(tx, claimId);
        }
        if (routeChanged && locked.lawFirmStoppedAt)
          await askForNextUpdate(
            tx,
            claimId,
            locked.lawFirmStoppedAt,
            adminUserId
          );
        if (leavesLawFirm) {
          // A correction asked in the check is no longer the client's task.
          await closeRequests(
            tx,
            { claimId, kinds: ['correction'] },
            { actorId: adminUserId },
            'No longer handled by the law firm'
          );
        }

        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: claim.status,
          previousState: claim.status,
          triggeredBy: 'admin',
          metadata: {
            adminUserId,
            action: 'handling_route_update',
            previousRoute,
            handlingRoute: input.handlingRoute,
            payoutTarget,
            lawFirmRef,
            note: input.note,
            clearedPack,
          },
        });

        await tx.insert(auditLogs).values({
          userId: adminUserId,
          action: 'claim_handling_route_updated',
          resource: 'claim',
          resourceId: claimId,
          details: {
            previousRoute,
            handlingRoute: input.handlingRoute,
            payoutTarget,
            lawFirmRef,
            note: input.note,
          },
        });
        await StaffTaskSources.reviewChanged(tx, claimId, {
          actorId: adminUserId,
          reason: 'No longer handled by the law firm',
        });

        return updatedClaim;
      });

      logger.info(
        `Claim ${claimId} handling route updated: ${previousRoute} -> ${input.handlingRoute} by admin ${adminUserId}`
      );

      // Assign to the partner firm (regenerates the LAW package and
      // notifies the firm) or clear the assignment. Keyed on the stored
      // assignment, not on the previous route: a default law-firm claim
      // (NULL route) resolves to 'law_firm' already and would otherwise
      // never be assigned. Lazy import: the law-firm service imports this
      // module.
      const { LawFirmService } = await import('./law-firm');
      if (heldPack)
        await LawFirmService.notifyOpsOfCaseUpdate(heldPack, 'stopped');
      if (input.handlingRoute === 'law_firm' && !claim.lawFirmId) {
        await LawFirmService.assignClaimToDefaultFirm(claimId, adminUserId);
      } else if (
        input.handlingRoute !== 'law_firm' &&
        (previousRoute === 'law_firm' || claim.lawFirmId)
      ) {
        await LawFirmService.unassignClaim(claimId, adminUserId);
      }
      const refreshed = await this.getClaimAsAdmin(claimId);
      return refreshed ?? mapRowToClaim(result);
    } catch (error) {
      logger.error('Error updating claim handling route:', error);
      throw error;
    }
  }

  /**
   * Add an admin note to a claim
   */
  static async addAdminNote(
    claimId: string,
    adminUserId: string,
    note: string
  ): Promise<void> {
    try {
      const claim = await this.getClaimAsAdmin(claimId);
      if (!claim) {
        throw new Error('Claim not found');
      }

      await db.transaction(async (tx: any) => {
        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: claim.workflowState,
          previousState: claim.workflowState,
          triggeredBy: 'admin',
          metadata: { note, type: 'admin_note', adminUserId },
        });

        await tx.insert(auditLogs).values({
          userId: adminUserId,
          action: 'admin_note_added',
          resource: 'claim',
          resourceId: claimId,
          details: { note },
        });
      });

      logger.info(`Admin note added to claim ${claimId} by ${adminUserId}`);
    } catch (error) {
      logger.error('Error adding admin note:', error);
      throw error;
    }
  }

  /**
   * Get claim documents without ownership check (admin only)
   */
  static async getClaimDocumentsAsAdmin(
    claimId: string
  ): Promise<ClaimDocument[]> {
    try {
      const result = await db
        .select({
          id: claimDocuments.id,
          claimId: claimDocuments.claimId,
          documentId: claimDocuments.documentId,
          documentRole: claimDocuments.documentRole,
          createdAt: claimDocuments.createdAt,
          document: {
            id: documents.id,
            fileName: documents.fileName,
            fileType: documents.fileType,
            s3Key: documents.s3Key,
            status: documents.status,
          },
        })
        .from(claimDocuments)
        .leftJoin(documents, eq(claimDocuments.documentId, documents.id))
        .where(eq(claimDocuments.claimId, claimId));

      return result.map((row) => ({
        id: row.id,
        claimId: row.claimId,
        documentId: row.documentId,
        documentRole: row.documentRole as ClaimDocumentRole,
        createdAt: row.createdAt,
        document: row.document
          ? {
              id: row.document.id,
              fileName: row.document.fileName,
              fileType: row.document.fileType,
              s3Key: row.document.s3Key,
              status: row.document.status,
            }
          : undefined,
      }));
    } catch (error) {
      logger.error('Error getting claim documents as admin:', error);
      throw error;
    }
  }

  // ==================== bAV: PROVIDER MATRIX ====================

  /**
   * Copies the letter address from the provider matrix onto a bAV claim
   * whose recipient address is still empty (client answer item 7). Runs
   * at submission; ops can still edit the recipient fields afterwards.
   * Returns the patch applied, or null when nothing changed.
   */
  static async applyProviderAddress(
    claimId: string,
    userId?: string
  ): Promise<RecipientPatch | null> {
    const claim = userId
      ? await this.getClaim(claimId, userId)
      : await this.getClaimAsAdmin(claimId);
    if (!claim || claim.caseType !== 'bav_cashout') return null;
    const provider = await BavProviderService.findByName(claim.bavProviderName);
    if (!provider) return null;
    const patch = providerAddressPatch(claim, provider);
    if (!patch) return null;
    await db
      .update(claimsTable)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(claimsTable.id, claimId));
    logger.info('bAV recipient address filled from the provider matrix', {
      claimId,
      provider: provider.name,
    });
    return patch;
  }

  // ==================== bAV: RECIPIENT (OPS) ====================

  /**
   * Ops enter or correct the Abfindung letter recipient of a bAV claim
   * (client answer, 15 Sep 2026: the admin adds provider data per case and
   * it is reused afterwards). With `saveToProviderMatrix` the address is
   * also stored as the matrix row of the claim's provider (created or
   * updated), so later claims for that provider get it at submission. A
   * submitted claim then gets its package via completeBavPackage.
   */
  static async updateBavRecipientAsAdmin(
    claimId: string,
    adminUserId: string,
    input: BavRecipientInput
  ): Promise<{
    claim: Claim;
    provider: BavProvider | null;
    packageResult: BavPackageCompletion | null;
  }> {
    const claim = await this.getClaimAsAdmin(claimId);
    if (!claim) throw new Error('Claim not found');
    if (claim.caseType !== 'bav_cashout') {
      throw new Error('Invalid recipient: the claim is not a bAV cash-out');
    }
    const t = (v: string | null | undefined) =>
      typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
    const patch = {
      bavAddresseeType: input.addresseeType,
      bavRecipientName: t(input.name),
      bavRecipientDepartment: t(input.department),
      bavRecipientStreet: t(input.street),
      bavRecipientPostalCode: t(input.postalCode),
      bavRecipientCity: t(input.city),
      bavRecipientCountry: t(input.country),
      bavRecipientRef: t(input.reference),
    };
    const missing = validateBavRecipient(patch);
    if (missing.length > 0) {
      throw new Error(`Invalid recipient: ${missing.join(', ')}`);
    }
    if (
      input.addresseeType === 'provider' &&
      (claim.bavDurchfuehrungsweg === 'Direktzusage' ||
        claim.bavDurchfuehrungsweg === 'Unterstützungskasse')
    ) {
      throw new Error(
        'Invalid recipient: Direktzusage and Unterstützungskasse letters must be addressed to the employer'
      );
    }
    const matrixName = t(claim.bavProviderName) ?? patch.bavRecipientName!;
    if (input.saveToProviderMatrix && input.addresseeType !== 'provider') {
      throw new Error(
        'Invalid recipient: only a provider address can be saved to the provider matrix'
      );
    }

    await db.transaction(async (tx: any) => {
      await tx
        .update(claimsTable)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(claimsTable.id, claimId));
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          adminUserId,
          action: 'bav_recipient_update',
          recipient: patch,
          savedToProviderMatrix: !!input.saveToProviderMatrix,
        },
      });
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_bav_recipient_updated',
        resource: 'claim',
        resourceId: claimId,
        details: {
          recipient: patch,
          savedToProviderMatrix: !!input.saveToProviderMatrix,
        },
      });
    });

    let provider: BavProvider | null = null;
    if (input.saveToProviderMatrix) {
      const existing = await BavProviderService.findByName(matrixName);
      const row = {
        name: existing?.name ?? matrixName,
        defaultAddresseeType: 'provider' as const,
        department: patch.bavRecipientDepartment,
        street: patch.bavRecipientStreet,
        postalCode: patch.bavRecipientPostalCode,
        city: patch.bavRecipientCity,
        country: patch.bavRecipientCountry,
        requiresBankAddress: existing?.requiresBankAddress ?? false,
        notes: existing?.notes ?? null,
      };
      provider = existing
        ? await BavProviderService.update(existing.id, row)
        : await BavProviderService.create(row);
      logger.info('bAV provider matrix updated from a claim', {
        claimId,
        provider: row.name,
        created: !existing,
      });
    }

    const packageResult =
      claim.status === 'draft'
        ? null
        : await this.completeBavPackage(claimId, adminUserId);
    const refreshed = await this.getClaimAsAdmin(claimId);
    return { claim: refreshed ?? claim, provider, packageResult };
  }

  /**
   * (Re)generates the bAV package of a submitted claim as ops (the admin
   * regenerate path). Refuses, like every package build, while the letter
   * recipient is incomplete. On success a waiting claim continues where
   * submission stopped: on direct handling the package goes to the
   * lettershop (once), and the 'awaiting_provider_data' /
   * 'package_generation_failed' hold is cleared. A failed build leaves the
   * claim on hold and is returned, not thrown, unless `throwOnError`.
   */
  static async completeBavPackage(
    claimId: string,
    adminUserId: string,
    options: { throwOnError?: boolean } = {}
  ): Promise<BavPackageCompletion> {
    const claim = await this.getClaimAsAdmin(claimId);
    if (!claim) throw new Error('Claim not found');
    const wasHeld =
      claim.submissionHold === 'awaiting_provider_data' ||
      claim.submissionHold === 'package_generation_failed';
    const { BavLetterPackageService } = await import('./bav-letters');
    let result: Awaited<
      ReturnType<typeof BavLetterPackageService.generateAndStoreForClaim>
    >;
    try {
      result = await BavLetterPackageService.generateAndStoreForClaim(
        claimId,
        adminUserId,
        { asAdmin: true }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (options.throwOnError) throw error;
      logger.warn('bAV package generation by ops failed', {
        claimId,
        error: message,
      });
      // The recipient may be complete now while something else blocks the
      // package: keep the claim on hold under the actual reason.
      if (
        claim.submissionHold === 'awaiting_provider_data' &&
        !message.includes('Recipient')
      ) {
        await ClaimHoldService.setHold(
          claimId,
          'package_generation_failed',
          `The bAV letter package could not be generated: ${message}`,
          { triggeredBy: 'admin', userId: adminUserId, notify: false }
        );
      }
      return { generated: false, error: message, sentToLettershop: false };
    }

    // Sent once: the conditional mark inside sendPackageToLettershopOnce
    // keeps two concurrent regenerates from creating two print jobs.
    let sentToLettershop = false;
    if (
      wasHeld &&
      claim.status !== 'draft' &&
      claim.handlingRoute !== 'law_firm' &&
      !claim.lettershopSubmissionId
    ) {
      sentToLettershop = await this.sendPackageToLettershopOnce(
        claimId,
        result.bytes,
        result.copy?.bytes ?? null,
        adminUserId
      );
    }
    if (wasHeld) {
      await ClaimHoldService.clearHold(claimId, {
        triggeredBy: 'admin',
        userId: adminUserId,
        note: 'bAV letter package generated',
        only: ['awaiting_provider_data', 'package_generation_failed'],
      });
    }
    return {
      generated: true,
      pdfS3Key: result.pdfS3Key,
      templateId: result.templateId,
      signer: result.signer,
      copyS3Key: result.copy?.s3Key ?? null,
      missingPlaceholders: result.missingPlaceholders,
      sentToLettershop,
    };
  }

  /**
   * Ops regenerate the VBL L203 package of a submitted claim (the admin
   * regenerate path for vbl_refund). Mirrors completeBavPackage: a claim
   * held after a failed build continues where submission stopped — on
   * direct handling the package goes to the lettershop once — and the
   * 'package_generation_failed' hold is cleared. Throws on a failed build
   * ('Cannot generate PDF…'); the hold then stays.
   */
  static async completeVblPackage(
    claimId: string,
    adminUserId: string
  ): Promise<{ pdfS3Key: string; sentToLettershop: boolean }> {
    const claim = await this.getClaimAsAdmin(claimId);
    if (!claim) throw new Error('Claim not found');
    if (claim.caseType !== 'vbl_refund') {
      throw new Error('Invalid regenerate: the claim is not a VBL refund');
    }
    if (claim.status === 'draft') {
      throw new Error('Invalid regenerate: the claim has not been submitted');
    }
    const wasHeld = claim.submissionHold === 'package_generation_failed';
    // Lazy import: './claim-pdf' imports this module. Built as the
    // claimant (the PDF service reads the claim through ownership).
    const { ClaimPdfService } = await import('./claim-pdf');
    const { pdfS3Key, bytes } = await ClaimPdfService.generateAndStoreForClaim(
      claimId,
      claim.userId
    );
    let sentToLettershop = false;
    if (
      wasHeld &&
      claim.handlingRoute !== 'law_firm' &&
      !claim.lettershopSubmissionId
    ) {
      sentToLettershop = await this.sendPackageToLettershopOnce(
        claimId,
        bytes,
        null,
        adminUserId
      );
    }
    if (wasHeld) {
      await ClaimHoldService.clearHold(claimId, {
        triggeredBy: 'admin',
        userId: adminUserId,
        note: 'VBL claim package regenerated',
        only: ['package_generation_failed'],
      });
    }
    await db.insert(auditLogs).values({
      userId: adminUserId,
      action: 'claim_package_regenerated',
      resource: 'claim',
      resourceId: claimId,
      details: { pdfS3Key, sentToLettershop },
    });
    return { pdfS3Key, sentToLettershop };
  }

  /**
   * Ops close a submission hold that needs no package from us: a VddB/
   * VddKO claim submitted by hand, or a failed package ops handled
   * otherwise. A bAV claim waiting for provider data is resolved by
   * saving its recipient instead (updateBavRecipientAsAdmin).
   */
  static async resolveSubmissionHold(
    claimId: string,
    adminUserId: string,
    note: string
  ): Promise<Claim> {
    const claim = await this.getClaimAsAdmin(claimId);
    if (!claim) throw new Error('Claim not found');
    if (!claim.submissionHold) {
      throw new Error('Invalid hold: the claim is not on hold');
    }
    if (claim.submissionHold === 'awaiting_provider_data') {
      throw new Error(
        'Invalid hold: enter the letter recipient to release this claim'
      );
    }
    await ClaimHoldService.clearHold(claimId, {
      triggeredBy: 'admin',
      userId: adminUserId,
      note,
    });
    return (await this.getClaimAsAdmin(claimId)) ?? claim;
  }

  // ==================== bAV: PAYOUT / FEE SPLIT ====================

  /**
   * Records the Abfindung received on the Anderkonto and the fee split
   * (client answer item 5). Re-recording overwrites the previous figures.
   */
  static async recordBavPayout(
    claimId: string,
    adminUserId: string,
    input: BavPayoutInput
  ): Promise<{ claim: Claim; split: BavPayoutRecord['split'] }> {
    const claim = await this.getClaimAsAdmin(claimId);
    if (!claim) throw new Error('Claim not found');
    if (claim.caseType !== 'bav_cashout') {
      throw new Error('Invalid payout: only bAV cash-out claims have one');
    }
    if (claim.status === 'draft') {
      throw new Error('Invalid payout: the claim has not been submitted');
    }
    const record = buildBavPayoutRecord(input);
    const now = new Date();

    const result = await db.transaction(async (tx: any) => {
      const [updated] = await tx
        .update(claimsTable)
        .set({
          ...record.columns,
          bavPayoutRecordedAt: now,
          bavPayoutRecordedBy: adminUserId,
          updatedAt: now,
        })
        .where(eq(claimsTable.id, claimId))
        .returning();
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          action: 'bav_payout_recorded',
          adminUserId,
          valueDate: input.valueDate,
          ...record.split,
        },
      });
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_bav_payout_recorded',
        resource: 'claim',
        resourceId: claimId,
        details: { valueDate: input.valueDate, ...record.split },
      });
      return updated;
    });

    logger.info('bAV payout recorded', {
      claimId,
      amount: record.split.amountReceived,
      fee: record.split.fee,
      smallRefund: record.split.smallRefund,
    });
    // Client-update engine: funds on the Anderkonto end the waiting
    // sequence (or flag funds-before-decision). Non-fatal.
    try {
      const { ClientUpdatesService } = await import('./client-updates');
      await ClientUpdatesService.onFundsReceived(
        claimId,
        new Date(`${input.valueDate}T12:00:00Z`)
      );
    } catch (error) {
      logger.error('Client-update funds hook failed', { claimId, error });
    }
    return { claim: mapRowToClaim(result), split: record.split };
  }

  /** Year-end list of small-refund cases (no law-firm fee deducted). */
  static async getBavSettlementList(year: number): Promise<SettlementList> {
    const rows = await db
      .select({
        id: claimsTable.id,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        lawFirmRef: claimsTable.lawFirmRef,
        bavProviderName: claimsTable.bavProviderName,
        bavPayoutAmount: claimsTable.bavPayoutAmount,
        bavFeeEur: claimsTable.bavFeeEur,
        bavPayoutValueDate: claimsTable.bavPayoutValueDate,
      })
      .from(claimsTable)
      .where(
        and(
          eq(claimsTable.bavSettlementList, true),
          sql`extract(year from ${claimsTable.bavPayoutValueDate}) = ${year}`
        )
      )
      .orderBy(claimsTable.bavPayoutValueDate, claimsTable.lastName);
    const list: SettlementListRow[] = rows.map((r) => ({
      claimId: r.id,
      claimantName:
        r.firstName && r.lastName ? `${r.firstName} ${r.lastName}` : null,
      lawFirmRef: r.lawFirmRef,
      bavProviderName: r.bavProviderName,
      payoutAmount: Number(r.bavPayoutAmount ?? 0),
      feeEur: Number(r.bavFeeEur ?? 0),
      valueDate: String(r.bavPayoutValueDate),
    }));
    return summarizeSettlementList(year, list);
  }

  // ==================== bAV: EXTRA DOCUMENTS (ops) ====================

  static readonly EXTRA_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
  static readonly EXTRA_DOCUMENT_TYPES = new Set([
    'application/pdf',
    'image/jpeg',
    'image/jpg',
    'image/png',
  ]);

  /**
   * Attaches an extra document to a bAV claim (role 'bav_extra'); the
   * package merges these after the standard enclosures in upload order.
   * Ops regenerate the package via POST /admin/claims/:id/package/regenerate.
   *
   * KVBW ZVK / VddB / VddKO refunds (direct provider pack) take extras too
   * (tax-ID form, further evidence) and, as 'provider_form', the completed
   * application form a provider without a fillable form needs (KVBW).
   */
  static async attachExtraDocument(
    claimId: string,
    adminUserId: string,
    file: File,
    note?: string | null,
    role: 'bav_extra' | 'provider_form' = 'bav_extra'
  ): Promise<ClaimDocument> {
    const claim = await this.getClaimAsAdmin(claimId);
    if (!claim) throw new Error('Claim not found');
    const providerRefund =
      claim.caseType === 'vbl_refund' &&
      directProviderCodeOf(claim.pensionProvider) !== null;
    if (claim.caseType !== 'bav_cashout' && !providerRefund) {
      throw new Error(
        'Invalid document: only bAV cash-out and KVBW/VddB/VddKO refund claims take extras'
      );
    }
    if (role === 'provider_form' && !providerRefund) {
      throw new Error(
        'Invalid document: the application form upload is for KVBW/VddB/VddKO refunds'
      );
    }
    if (file.size > this.EXTRA_DOCUMENT_MAX_BYTES) {
      throw new Error('Invalid file: size exceeds 10MB limit');
    }
    if (!this.EXTRA_DOCUMENT_TYPES.has(file.type)) {
      throw new Error('Invalid file: allowed types are PDF, JPG, PNG');
    }
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `claims/${claimId}/extra/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, Buffer.from(await file.arrayBuffer()), file.type);

    const { row, doc } = await db.transaction(async (tx: any) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          userId: adminUserId,
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType: role,
          status: 'completed',
        })
        .returning();
      const [row] = await tx
        .insert(claimDocuments)
        .values({ claimId, documentId: doc.id, documentRole: role })
        .returning();
      // The pack content changes: a direct provider pack generated before
      // this upload must be regenerated before release.
      await tx
        .update(claimsTable)
        .set({ updatedAt: new Date() })
        .where(eq(claimsTable.id, claimId));
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_extra_document_added',
        resource: 'claim',
        resourceId: claimId,
        details: {
          claimDocumentId: row.id,
          documentId: doc.id,
          fileName: file.name,
          fileSize: file.size,
          note: note?.trim() || null,
        },
      });
      return { row, doc };
    });

    logger.info('Extra document attached to bAV claim', {
      claimId,
      documentId: doc.id,
    });
    return {
      id: row.id,
      claimId,
      documentId: doc.id,
      documentRole: 'bav_extra',
      createdAt: row.createdAt,
      document: {
        id: doc.id,
        fileName: doc.fileName,
        fileType: doc.fileType,
        s3Key: doc.s3Key,
        status: doc.status,
      },
    };
  }

  /** Detaches (and deletes) an ops-attached extra document. */
  static async removeExtraDocument(
    claimId: string,
    claimDocumentId: string,
    adminUserId: string
  ): Promise<boolean> {
    const [link] = await db
      .select({
        id: claimDocuments.id,
        documentId: claimDocuments.documentId,
        role: claimDocuments.documentRole,
        s3Key: documents.s3Key,
      })
      .from(claimDocuments)
      .leftJoin(documents, eq(claimDocuments.documentId, documents.id))
      .where(
        and(
          eq(claimDocuments.id, claimDocumentId),
          eq(claimDocuments.claimId, claimId),
          inArray(claimDocuments.documentRole, ['bav_extra', 'provider_form'])
        )
      )
      .limit(1);
    if (!link) return false;
    if (link.role === 'provider_form') {
      // Ops remove only the form they uploaded on a provider refund; a bAV
      // provider form is the client's upload.
      const claim = await this.getClaimAsAdmin(claimId);
      if (claim?.caseType !== 'vbl_refund') return false;
    }
    await db.transaction(async (tx: any) => {
      await tx.delete(claimDocuments).where(eq(claimDocuments.id, link.id));
      await tx.delete(documents).where(eq(documents.id, link.documentId));
      await tx
        .update(claimsTable)
        .set({ updatedAt: new Date() })
        .where(eq(claimsTable.id, claimId));
      await tx.insert(auditLogs).values({
        userId: adminUserId,
        action: 'claim_extra_document_removed',
        resource: 'claim',
        resourceId: claimId,
        details: { claimDocumentId: link.id, documentId: link.documentId },
      });
    });
    if (link.s3Key) {
      await deleteFile(link.s3Key).catch((error: unknown) =>
        logger.warn('Extra document file not deleted from S3', {
          claimId,
          s3Key: link.s3Key,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }
    return true;
  }

  /**
   * Get workflow history without ownership check (admin only)
   */
  static async getWorkflowHistoryAsAdmin(
    claimId: string
  ): Promise<WorkflowStateEntry[]> {
    try {
      const result = await db
        .select()
        .from(claimWorkflowStates)
        .where(eq(claimWorkflowStates.claimId, claimId))
        .orderBy(desc(claimWorkflowStates.createdAt));

      return result.map((row) => ({
        id: row.id,
        claimId: row.claimId,
        state: row.state,
        previousState: row.previousState,
        triggeredBy: row.triggeredBy,
        metadata: row.metadata as Record<string, unknown> | null,
        createdAt: row.createdAt,
      }));
    } catch (error) {
      logger.error('Error getting workflow history as admin:', error);
      throw error;
    }
  }

  /**
   * Get claim statistics (admin only)
   */
  static async getClaimStats(): Promise<Record<string, number>> {
    try {
      const result = await db
        .select({
          status: claimsTable.status,
          value: count(),
        })
        .from(claimsTable)
        .groupBy(claimsTable.status);

      const stats: Record<string, number> = {
        total: 0,
        draft: 0,
        ready: 0,
        submitted: 0,
        processing: 0,
        completed: 0,
        rejected: 0,
        lawFirm: 0,
      };

      for (const row of result) {
        const status = row.status || 'draft';
        stats[status] = row.value;
        stats.total += row.value;
      }

      // Claims handed to the partner firm (past draft), for the queue tile.
      // Effective route, same as the list filter (NULL = default route).
      const [lawFirmRow] = await db
        .select({ value: count() })
        .from(claimsTable)
        .where(
          and(
            sql`${effectiveHandlingRouteSql()} = 'law_firm'`,
            sql`${claimsTable.status} <> 'draft'`
          )
        );
      stats.lawFirm = lawFirmRow?.value ?? 0;

      return stats;
    } catch (error) {
      logger.error('Error getting claim stats:', error);
      throw new Error('Failed to get claim stats');
    }
  }

  /**
   * Get a document's S3 key for download (admin only). The document must
   * be attached to the given claim; any other id is "not found".
   */
  static async getDocumentForDownload(
    documentId: string,
    claimId: string
  ): Promise<{
    s3Key: string;
    fileName: string;
    fileType: string;
    documentRole: string;
  } | null> {
    try {
      const [doc] = await db
        .select({
          documentRole: claimDocuments.documentRole,
          s3Key: documents.s3Key,
          fileName: documents.fileName,
          fileType: documents.fileType,
        })
        .from(claimDocuments)
        .innerJoin(documents, eq(claimDocuments.documentId, documents.id))
        .where(
          and(
            eq(claimDocuments.claimId, claimId),
            eq(claimDocuments.documentId, documentId)
          )
        )
        .limit(1);

      return doc || null;
    } catch (error) {
      logger.error('Error getting document for download:', error);
      throw new Error('Failed to get document');
    }
  }
}
