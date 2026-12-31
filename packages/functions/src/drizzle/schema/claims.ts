import {
  pgSchema,
  index,
  uuid,
  varchar,
  boolean,
  timestamp,
  jsonb,
  integer,
  decimal,
  date,
  text,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import type { LateSpouseDetails } from '../../services/survivor-claim';
import { users, documents, signatures, lawFirms } from './shared';
import { applications as gprApplications } from './gpr';

export const claims = pgSchema('claims');

// Step names for completedSteps tracking
export type ClaimStepName =
  | 'claimType'
  | 'passportUpload'
  | 'lateSpouse' // surviving spouse: death certificate + late spouse's passport + confirm
  | 'marriageCertificate' // surviving spouse
  | 'currentAddress'
  | 'germanSocialInsurance'
  | 'lastAddressInGermany'
  | 'healthInsurance'
  | 'employment' // bAV cash-out
  | 'cashOutBasis' // bAV cash-out
  | 'bankDetails'
  | 'signDocuments'
  | 'identityConfirmationForm'
  | 'reviewInformation'
  | 'finalConfirmation';

// Workflow states for claims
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

// Claim status
export type ClaimStatus =
  | 'draft'
  | 'ready'
  | 'submitted'
  | 'processing'
  | 'completed'
  | 'rejected';

// Document roles for claim documents. Single source of truth — the route
// validators derive their enums from this list.
export const CLAIM_DOCUMENT_ROLES = [
  'passport',
  'payslip',
  'abmeldung',
  'bank_statement',
  'certified_id_form',
  'health_insurance',
  // bAV cash-out (private-sector company pension) enclosures, see the
  // client's "bAV-Abfindung Standardschreiben" spec section 9.8.
  'drv_refund_decision', // DRV Erstattungsbescheid (§ 210 SGB VI), route A
  'pension_statement', // Standmitteilung / Renteninformation / Versicherungsschein
  'provider_form', // provider's own Abfindung application form, signed
  'employer_consent', // employer's signed consent (e.g. BVV "Zustimmung Arbeitgeber")
  'employment_end_proof', // Kündigungsbestätigung, Arbeitszeugnis, last payslip
  'foreign_health_insurance', // insurance card/certificate from residence country
  'bank_proof', // bank confirmation letter
  // Extra documents ops attach to a bAV claim (client answer item 6); any
  // number per claim, merged after the standard enclosures in upload order.
  'bav_extra',
  // Surviving-spouse claims (Johannes' survivor intake handover, 17 Dec
  // 2026): the late spouse's records stay apart from the applicant's own
  // 'passport'.
  'death_certificate',
  'deceased_passport',
  'marriage_certificate',
] as const;
export type ClaimDocumentRole = (typeof CLAIM_DOCUMENT_ROLES)[number];

/** Roles that may exist more than once on a claim (no replace-on-upload). */
export const MULTI_DOCUMENT_ROLES: ReadonlySet<ClaimDocumentRole> =
  new Set<ClaimDocumentRole>(['bav_extra']);

// Which claim product the row belongs to. 'public' = VBL/ZVK/VddB/VddKO
// refund, 'private' = bAV cash-out (Abfindung). Null on legacy rows.
// Kept for backwards compatibility; `case_type` is the discriminator.
export type PensionType = 'public' | 'private';

// Case type ("one system", client answer item 8): which product a claim
// is. vbl_refund = VBL/ZVK public-sector refund (VBL app), bav_cashout =
// bAV Abfindung (VBL app, pension_type 'private'), drv_refund = DRV
// contribution refund (GPR app, carries application_id).
export const CLAIM_CASE_TYPES = [
  'vbl_refund',
  'bav_cashout',
  'drv_refund',
] as const;
export type ClaimCaseType = (typeof CLAIM_CASE_TYPES)[number];

export const CASE_TYPE_LABELS: Record<ClaimCaseType, string> = {
  vbl_refund: 'Pension refund',
  bav_cashout: 'Company pension',
  drv_refund: 'DRV refund',
};

/** Case type implied by the legacy pension_type value. */
export function caseTypeForPensionType(
  pensionType: string | null | undefined
): ClaimCaseType {
  return pensionType === 'private' ? 'bav_cashout' : 'vbl_refund';
}

/**
 * Effective case type of a row: the stored value, else the same rule the
 * 0014 backfill used (application link → DRV, private → bAV, else VBL).
 */
export function resolveCaseType(row: {
  caseType?: string | null;
  pensionType?: string | null;
  applicationId?: string | null;
}): ClaimCaseType {
  if (
    row.caseType &&
    (CLAIM_CASE_TYPES as readonly string[]).includes(row.caseType)
  ) {
    return row.caseType as ClaimCaseType;
  }
  if (row.pensionType === 'private') return 'bav_cashout';
  if (row.applicationId) return 'drv_refund';
  return 'vbl_refund';
}

/** Hosts of the GPR frontend; a POST /claims from there is a DRV refund. */
const GPR_ORIGIN_HOSTS = [
  'germanypensionrefund.com',
  'de.germanypensionrefund.com',
  'gpr.atlaes.de',
  'staging.gpr.atlaes.de',
  'localhost:3002',
];

/**
 * Case type for a new claim. An explicit value wins; an applicationId (GPR
 * calculator link) means a DRV refund, as does a request from the GPR
 * frontend; everything else is the VBL app, which starts as vbl_refund and
 * becomes bav_cashout once pensionType 'private' is saved (see
 * caseTypeForPensionType).
 */
export function deriveCaseTypeOnCreate(input: {
  caseType?: string | null;
  applicationId?: string | null;
  origin?: string | null;
}): ClaimCaseType {
  if (
    input.caseType &&
    (CLAIM_CASE_TYPES as readonly string[]).includes(input.caseType)
  ) {
    return input.caseType as ClaimCaseType;
  }
  if (input.applicationId) return 'drv_refund';
  const origin = (input.origin ?? '').toLowerCase();
  if (origin && GPR_ORIGIN_HOSTS.some((h) => origin.includes(h))) {
    return 'drv_refund';
  }
  return 'vbl_refund';
}

export function caseTypeLabel(caseType: string | null | undefined): string {
  return CASE_TYPE_LABELS[resolveCaseType({ caseType })];
}

/**
 * The number the other party knows the case by: VSNR for DRV refunds, the
 * provider's contract number for bAV cash-outs, nothing for VBL refunds
 * (the L203 carries the VBL number itself).
 */
export function caseIdentifier(row: {
  caseType?: string | null;
  pensionType?: string | null;
  applicationId?: string | null;
  vsnr?: string | null;
  bavContractReference?: string | null;
}): { label: string; value: string | null } | null {
  switch (resolveCaseType(row)) {
    case 'drv_refund':
      return { label: 'VSNR', value: row.vsnr?.trim() || null };
    case 'bav_cashout':
      return {
        label: 'Contract number',
        value: row.bavContractReference?.trim() || null,
      };
    default:
      return null;
  }
}

/** True for bAV cash-out claims (case_type, falling back to pension_type). */
export function isBavCashout(row: {
  caseType?: string | null;
  pensionType?: string | null;
  applicationId?: string | null;
}): boolean {
  return resolveCaseType(row) === 'bav_cashout';
}

// Formal address used in German letters. Required for bAV letters (the
// templates only have Herr/Frau forms); derived from passport gender where
// that is male/female, otherwise asked explicitly.
export type Salutation = 'herr' | 'frau';

// bAV implementation vehicle (Durchführungsweg). Drives the addressee
// (Direktzusage/Unterstützungskasse → employer) and the § 4 Abs. 5 BetrAVG
// wording in the letters. Stored verbatim as the German term.
export const BAV_DURCHFUEHRUNGSWEGE = [
  'Direktversicherung',
  'Pensionskasse',
  'Pensionsfonds',
  'Direktzusage',
  'Unterstützungskasse',
] as const;
export type BavDurchfuehrungsweg = (typeof BAV_DURCHFUEHRUNGSWEGE)[number];

// Route B (§ 3 Abs. 2 BetrAVG): what the statement shows for the value at
// retirement age. 'unknown' when only the current Deckungskapital is known.
export type BavBenefitForm = 'pension' | 'capital' | 'unknown';

// Route B statement document type, as named in the letter.
export const BAV_STATEMENT_TYPES = [
  'Standmitteilung',
  'Renteninformation',
  'Austrittsmitteilung',
  'Versicherungsschein',
] as const;
export type BavStatementType = (typeof BAV_STATEMENT_TYPES)[number];

// Who the Abfindung letter is addressed to.
export type BavAddresseeType = 'employer' | 'provider';

// How a claim is handled after submission, decided manually by ops:
// 'direct' — CompanyPension prints/mails via the lettershop;
// 'law_firm' — the package is handed to the partner law firm (Vividius),
// who submits it themselves. Orthogonal to `status`.
export const CLAIM_HANDLING_ROUTES = ['direct', 'law_firm'] as const;

/**
 * Route a claim takes when ops have not chosen one explicitly (client
 * answers, 15 and 25 Sep 2026): bAV cash-outs and DRV refunds go via the
 * partner law firm; VBL public-sector refunds go direct. A stored
 * handling_route always wins; NULL means "not chosen" and resolves here.
 * `pensionType` is the legacy fallback for rows without a case_type.
 */
export function defaultHandlingRoute(
  caseType: string | null | undefined,
  pensionType?: string | null
): (typeof CLAIM_HANDLING_ROUTES)[number] {
  switch (resolveCaseType({ caseType, pensionType })) {
    case 'bav_cashout':
    case 'drv_refund':
      return 'law_firm';
    default:
      return 'direct';
  }
}
export type ClaimHandlingRoute = (typeof CLAIM_HANDLING_ROUTES)[number];

/**
 * SQL for the effective handling route of a claims row: the stored value,
 * else defaultHandlingRoute over the resolved case type (bAV and DRV → law
 * firm, VBL → direct). Every list, count and scope that filters on the
 * route must use this, never the raw column, or default law-firm claims
 * (NULL route) drop out.
 */
export function effectiveHandlingRouteSql() {
  return sql`coalesce(${claimsTable.handlingRoute}, case when coalesce(${claimsTable.caseType}, case when ${claimsTable.pensionType} = 'private' then 'bav_cashout' when ${claimsTable.applicationId} is not null then 'drv_refund' else 'vbl_refund' end) in ('bav_cashout', 'drv_refund') then 'law_firm' else 'direct' end)`;
}

// Where the Abfindung is paid out (law-firm handling only): the client's
// own account or the law firm's Anderkonto. Direct handling always pays
// the client.
export const CLAIM_PAYOUT_TARGETS = ['client', 'law_firm'] as const;
export type ClaimPayoutTarget = (typeof CLAIM_PAYOUT_TARGETS)[number];

// Law-firm case state, kept by the firm itself in the portal. Separate
// from `status`, which stays an ops decision. Linear: each event moves
// the case forward; ops can read it, never set it.
export const LAW_FIRM_CASE_STATES = [
  'new',
  'downloaded',
  'submitted',
  'response_received',
  'closed',
] as const;
export type LawFirmCaseState = (typeof LAW_FIRM_CASE_STATES)[number];

// Events the firm can record; each maps onto the case state above.
export const LAW_FIRM_CASE_EVENTS = [
  'downloaded',
  'submitted',
  'response_received',
  'closed',
] as const;
export type LawFirmCaseEvent = (typeof LAW_FIRM_CASE_EVENTS)[number];

// How the firm sent the package to the provider.
export const LAW_FIRM_SUBMISSION_CHANNELS = [
  'post',
  'email',
  'fax',
  'portal',
] as const;
export type LawFirmSubmissionChannel =
  (typeof LAW_FIRM_SUBMISSION_CHANNELS)[number];

// Correspondence stored on a claim (document exchange with the law firm).
export const CORRESPONDENCE_DIRECTIONS = [
  'package_out', // our package, handed to the firm
  'copy_out', // the copy print for the other party
  'provider_in', // incoming mail from the provider/employer
  'firm_note', // a note from the firm without a file
] as const;
export type CorrespondenceDirection =
  (typeof CORRESPONDENCE_DIRECTIONS)[number];

export const CORRESPONDENCE_SOURCES = [
  'portal_upload',
  'email',
  'ops',
  'return_channel', // bulk letter upload, matched to the case (0029)
] as const;
export type CorrespondenceSource = (typeof CORRESPONDENCE_SOURCES)[number];

// Why a submitted claim is waiting for ops (claims.submission_hold):
// awaiting_provider_data — bAV claim whose letter recipient (provider
//   address) is incomplete; ops enter it in the admin, then the package is
//   generated. No package, lettershop job or law-firm release before that.
// manual_submission_required — VddB/VddKO or ZVK/KVBW claim: the only
//   claim form in the system is the VBL L203, so ops submit it by hand.
//   Never sent to the lettershop (the L203 and its VBL Karlsruhe address
//   belong to the wrong institution).
// package_generation_failed — the claim package could not be built after
//   submission (reason holds the error); ops fix the data and regenerate.
export const CLAIM_SUBMISSION_HOLDS = [
  'awaiting_provider_data',
  'manual_submission_required',
  'package_generation_failed',
  // The client withdrew (Widerruf) after submission: ops decide whether to
  // revoke the application with the provider. Set by ContractWithdrawalService.
  'withdrawal_received',
] as const;
export type ClaimSubmissionHold = (typeof CLAIM_SUBMISSION_HOLDS)[number];

// ATLAES check of a law-firm claim before release (claims.review_status):
// pending — submitted, waiting for ops to check the documents;
// changes_requested — ops asked the client for a correction (open
//   customer task); back to pending when the client uploads;
// approved — checked; released to the firm (on file_from when later).
export const CLAIM_REVIEW_STATUSES = [
  'pending',
  'changes_requested',
  'approved',
] as const;
export type ClaimReviewStatus = (typeof CLAIM_REVIEW_STATUSES)[number];

export const REVIEW_STATUS_LABELS: Record<ClaimReviewStatus, string> = {
  pending: 'Waiting for ATLAES check',
  changes_requested: 'Correction requested from the client',
  approved: 'Checked by ATLAES',
};

export const SUBMISSION_HOLD_LABELS: Record<ClaimSubmissionHold, string> = {
  awaiting_provider_data: 'Waiting for provider data',
  manual_submission_required: 'Manual submission required',
  package_generation_failed: 'Package generation failed',
  withdrawal_received: 'Withdrawal (Widerruf) received',
};

/** VddB / VddKO: stage and orchestra pension institutions. */
export const STAGE_PENSION_PROVIDERS = ['VddB', 'VddKO'] as const;

export function isStagePensionProvider(
  provider: string | null | undefined
): boolean {
  return (STAGE_PENSION_PROVIDERS as readonly string[]).includes(
    (provider ?? '').trim()
  );
}

/**
 * True when the public-sector claim belongs to the VBL itself (VBL,
 * VBLklassik, VBLextra), the only institution the L203 package and its
 * "VBL. Kundenservice, 76240 Karlsruhe" address are for. Rows without a
 * provider predate the provider choice, when every public claim was VBL.
 */
export function isVblPensionProvider(
  provider: string | null | undefined
): boolean {
  const value = (provider ?? '').trim();
  return value === '' || /^VBL/i.test(value);
}

// Task 15: type of health insurance selected/confirmed on the Health
// Insurance substep (bAV/private pension type only).
export type HealthInsuranceType = 'statutory' | 'private' | 'not_sure';

/** VBL bank-details step: "open a free EUR account for me" (0033). */
export interface EurAccountRequest {
  phone: string;
  consent: boolean;
  requestedAt?: string;
}

// Certifying authority types for identity verification
export type CertifyingAuthority =
  | 'notary_public'
  | 'local_government'
  | 'bank_branch'
  | 'police'
  | 'embassy'
  | 'justice_of_peace';

// Main claims table
export const claimsTable = claims.table(
  'claims',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    applicationId: uuid('application_id').references(() => gprApplications.id), // Link to GPR calculator results

    // Status & Workflow
    status: varchar('status', { length: 50 }).default('draft'), // draft, ready, submitted, processing, completed, rejected
    workflowState: varchar('workflow_state', { length: 50 }).default(
      'personal_info'
    ),
    workflowHistory: jsonb('workflow_history').default([]),
    completedSteps: jsonb('completed_steps').default({}), // Track each sub-step completion for navigation

    // Section 1: Personal Information - Claim Type
    claimType: varchar('claim_type', { length: 50 }), // 'own_refund' | 'surviving_spouse'

    // Section 1: Personal Information - Passport Data (OCR extracted)
    firstName: varchar('first_name', { length: 100 }),
    lastName: varchar('last_name', { length: 100 }),
    dateOfBirth: date('date_of_birth'),
    gender: varchar('gender', { length: 20 }), // 'male' | 'female' | 'other'
    placeOfBirth: varchar('place_of_birth', { length: 100 }),
    nationality: varchar('nationality', { length: 100 }),
    passportNumber: varchar('passport_number', { length: 50 }),
    passportIssueDate: date('passport_issue_date'),
    passportExpiryDate: date('passport_expiry_date'),

    // Section 1: Personal Information - Current Address
    currentAddressLine1: varchar('current_address_line1', { length: 255 }),
    currentAddressLine2: varchar('current_address_line2', { length: 255 }),
    currentCity: varchar('current_city', { length: 100 }),
    currentPostalCode: varchar('current_postal_code', { length: 20 }),
    currentCountry: varchar('current_country', { length: 100 }),

    // Section 1: Personal Information - German Social Insurance
    svNummer: varchar('sv_nummer', { length: 50 }), // Optional

    // Public-sector institution chosen in the VBL app (VBL, VBLklassik,
    // VBLextra, a ZVK, KVBW, VddB, VddKO); svNummer holds its membership /
    // insurance number. bAV claims keep their provider in bav_provider_name.
    pensionProvider: varchar('pension_provider', { length: 100 }),
    // VddB/VddKO stage employment answers (StageDetails), migration 0023.
    stageDetails: jsonb('stage_details'),

    // Section 2: Documents - Last German Address
    germanStreet: varchar('german_street', { length: 255 }),
    germanPostalCode: varchar('german_postal_code', { length: 20 }),
    germanCity: varchar('german_city', { length: 100 }),
    moveOutDate: date('move_out_date'),
    abmeldungMethod: varchar('abmeldung_method', { length: 50 }), // 'uploaded' | 'manual' | 'service_requested'
    deregistrationServiceRequested: boolean(
      'deregistration_service_requested'
    ).default(false), // €50 service

    // Task 15: Health Insurance (bAV/private pension type only). All
    // nullable — OCR-extracted or manually confirmed on the substep.
    healthInsuranceType: varchar('health_insurance_type', { length: 20 }), // 'statutory' | 'private' | 'not_sure'
    healthInsuranceProviderName: varchar('health_insurance_provider_name', {
      length: 255,
    }),
    healthInsuranceProviderAddress: varchar(
      'health_insurance_provider_address',
      {
        length: 500,
      }
    ),
    healthInsuranceInsuredSinceMonth: varchar(
      'health_insurance_insured_since_month',
      { length: 20 }
    ),
    healthInsuranceInsuredSinceYear: varchar(
      'health_insurance_insured_since_year',
      { length: 4 }
    ),
    healthInsurancePlaceOfBirth: varchar('health_insurance_place_of_birth', {
      length: 100,
    }),
    healthInsuranceCountryOfBirth: varchar(
      'health_insurance_country_of_birth',
      {
        length: 100,
      }
    ),
    healthInsuranceNumber: varchar('health_insurance_number', { length: 50 }),

    // Case type discriminator (ClaimCaseType). Set on create and kept in
    // step with pension_type; migration 0014 backfilled existing rows.
    caseType: varchar('case_type', { length: 20 }),
    // First-touch marketing attribution captured by the GPR site (utm_*,
    // gclid, fbclid, via, referrer, landing page); see apps/gpr/lib/attribution.ts.
    attribution: jsonb('attribution'),
    // Referral partner (services/partners.ts, migration 0040): the
    // account's partner (first introduction), else this claim's
    // attribution. Changed only by an audited staff correction.
    partner: varchar('partner', { length: 40 }),
    placement: varchar('placement', { length: 100 }),

    // Product discriminator: 'public' (VBL/ZVK refund) | 'private' (bAV
    // cash-out). Null on rows created before the column existed. Kept for
    // backwards compatibility; case_type is authoritative.
    pensionType: varchar('pension_type', { length: 20 }),

    // bAV cash-out intake (pension_type = 'private'). All nullable; the
    // submission validator enforces what each route needs. Placeholder names
    // in the client's letter spec are noted per column.
    salutation: varchar('salutation', { length: 10 }), // 'herr' | 'frau' → client_gender
    taxId: varchar('tax_id', { length: 20 }), // German Steuer-ID → tax_id
    healthInsuranceEndDate: date('health_insurance_end_date'), // → de_health_insurance_end_date (falls back to move_out_date)

    // Employment with the German employer that granted the bAV
    employerName: varchar('employer_name', { length: 255 }), // → employer_name
    // GPR: every employer the client named, the last one first; the first is
    // also in employer_name. Empty on older claims (migration 0091).
    employerNames: text('employer_names')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    employmentEndDate: date('employment_end_date'), // → employment_end_date
    employerPersonnelNumber: varchar('employer_personnel_number', {
      length: 50,
    }), // → employer_personnel_number

    // The bAV scheme itself
    bavProviderName: varchar('bav_provider_name', { length: 255 }), // → provider_name (empty for Direktzusage)
    bavDurchfuehrungsweg: varchar('bav_durchfuehrungsweg', { length: 30 }), // → durchfuehrungsweg
    bavContractReferenceLabel: varchar('bav_contract_reference_label', {
      length: 50,
    }), // → contract_reference_label ("Vertrags-Nr.", "Versicherungsnummer", …)
    bavContractReference: varchar('bav_contract_reference', { length: 100 }), // → contract_reference
    bavProviderFormTitle: varchar('bav_provider_form_title', { length: 255 }), // → provider_form_title (with a provider_form document)

    // Route A (§ 3 Abs. 3 BetrAVG): DRV contribution refund already granted
    drvRefundReceived: boolean('drv_refund_received'), // true → route A, false → route B
    drvOffice: varchar('drv_office', { length: 255 }), // → drv_office (from Bescheid OCR)
    drvDecisionDate: date('drv_decision_date'), // → drv_decision_date
    // Admin-chosen bAV claim status (migration 0035): 'vested' (§ 3 Abs. 3
    // after the DRV refund) | 'non_vested' (provider's payout procedure).
    // NULL = derived from drv_refund_received.
    bavClaimStatus: varchar('bav_claim_status', { length: 20 }),
    // Non-vested letters: German subject, e.g. "Antrag auf Beitragserstattung".
    bavApplicationTitle: varchar('bav_application_title', { length: 255 }),
    // VddB/VddKO refund: the benefit applied for (provider-refund/
    // providers.ts STAGE_BENEFITS). Null = derived from the stage answers.
    providerRefundBenefit: varchar('provider_refund_benefit', { length: 40 }),

    // Route B (§ 3 Abs. 2 BetrAVG): Kleinstanwartschaft per statement
    bavStatementType: varchar('bav_statement_type', { length: 50 }), // → statement_type
    bavStatementDate: date('bav_statement_date'), // → statement_date
    bavBenefitForm: varchar('bav_benefit_form', { length: 10 }), // 'pension' | 'capital' | 'unknown' → benefit_form
    bavBenefitAmount: decimal('bav_benefit_amount', {
      precision: 12,
      scale: 2,
    }), // → benefit_amount (EUR; monthly for pension, one-off for capital)

    // Letter addressee. Defaults come from the Durchführungsweg / provider
    // matrix; ops can override per claim.
    bavAddresseeType: varchar('bav_addressee_type', { length: 20 }), // 'employer' | 'provider' → addressee_type
    bavRecipientName: varchar('bav_recipient_name', { length: 255 }), // → recipient_name
    bavRecipientDepartment: varchar('bav_recipient_department', {
      length: 255,
    }), // → recipient_department
    bavRecipientStreet: varchar('bav_recipient_street', { length: 255 }), // → recipient_street
    bavRecipientPostalCode: varchar('bav_recipient_postal_code', {
      length: 20,
    }), // → recipient_postal_code
    bavRecipientCity: varchar('bav_recipient_city', { length: 100 }), // → recipient_city
    bavRecipientCountry: varchar('bav_recipient_country', { length: 100 }), // ops-entered; not printed (letters assume Germany)
    bavRecipientRef: varchar('bav_recipient_ref', { length: 100 }), // → recipient_ref ("Ihr Zeichen")

    // Section 3: Payment Details - Bank Details
    preferredCurrency: varchar('preferred_currency', { length: 10 }), // 'AUD', 'EUR', 'USD', etc.
    accountHolderName: varchar('account_holder_name', { length: 255 }),
    bankName: varchar('bank_name', { length: 255 }),
    accountNumber: varchar('account_number', { length: 50 }),
    bsb: varchar('bsb', { length: 20 }), // Australian bank state branch
    swiftBic: varchar('swift_bic', { length: 20 }),
    iban: varchar('iban', { length: 50 }), // For EU banks
    bankStreet: varchar('bank_street', { length: 255 }),
    bankCity: varchar('bank_city', { length: 100 }),
    bankPostalCode: varchar('bank_postal_code', { length: 20 }),
    bankCountry: varchar('bank_country', { length: 100 }),
    // GPR intake payout profiles (migration 0046, GPR-Payout-Fields-v2):
    // the local clearing code of the currency profile (BSB, IFSC, ACH
    // routing number, sort code, …; AUD also fills bsb), the account type
    // (INR/IDR), the client's own currency choice (preferredCurrency is the
    // proposed transfer currency: EUR on the fallback) and "Add bank
    // details later".
    bankRoutingCode: varchar('bank_routing_code', { length: 40 }),
    bankAccountType: varchar('bank_account_type', { length: 20 }),
    requestedCurrency: varchar('requested_currency', { length: 10 }),
    bankDetailsDeferredAt: timestamp('bank_details_deferred_at', {
      withTimezone: true,
    }),
    // VBL bank-details step: the client asked us to open a free EUR account
    // for the payout instead of giving an account (migration 0033).
    eurAccountRequest: jsonb('eur_account_request').$type<EurAccountRequest>(),

    // Section 4: Signature
    signatureId: uuid('signature_id').references(() => signatures.id),
    signatureCompletedAt: timestamp('signature_completed_at', {
      withTimezone: true,
    }),

    // Section 5: ID Verification
    identityFormDownloadedAt: timestamp('identity_form_downloaded_at', {
      withTimezone: true,
    }),
    certifyingAuthority: varchar('certifying_authority', { length: 50 }), // Type of authority that certified identity
    identityVerifiedAt: timestamp('identity_verified_at', {
      withTimezone: true,
    }),
    // Authority certifying the identity confirmation form when it differs
    // from the signature's (GPR ID step; migration 0033).
    identityCertifyingAuthority: text('identity_certifying_authority'),

    // Section 6: Review & Submit - Confirmations
    confirmationAccuracyAccepted: boolean(
      'confirmation_accuracy_accepted'
    ).default(false),
    confirmationAuthorizationAccepted: boolean(
      'confirmation_authorization_accepted'
    ).default(false),

    // Terms & Conditions acceptance (migration 0047): set at the claim start
    // ("Yes, I agree") and again on submit, which concluded the contract.
    termsVersion: varchar('terms_version', { length: 40 }),
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
    termsAcceptedIp: varchar('terms_accepted_ip', { length: 45 }),

    // Payment tracking (VBL/GPR parity)
    paymentStatus: varchar('payment_status', { length: 50 }).default('pending'),
    stripePaymentId: varchar('stripe_payment_id', { length: 255 }),
    serviceFee: decimal('service_fee', { precision: 10, scale: 2 }), // For deregistration service (€50)
    paidAt: timestamp('paid_at', { withTimezone: true }),

    // The client's own last step on this claim (migration 0071): a new
    // answer, completed step, upload, signature or the submission. Staff
    // edits, sign-ins and automatic jobs do not move it. NULL = the intake
    // has not been started.
    lastCustomerActivityAt: timestamp('last_customer_activity_at', {
      withTimezone: true,
    }),

    // GPR step order (migration 0082): 'order_first' = ordered before the
    // certified A1002 is uploaded; NULL = the old order (services/orders).
    orderFlow: varchar('order_flow', { length: 20 }),

    // Created by staff for the payout of a mandate from before the platform
    // (migration 0129, services/payout-customers): no intake, order, filing
    // or client updates.
    payoutOnly: boolean('payout_only').notNull().default(false),

    // Submission
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    pdfS3Key: varchar('pdf_s3_key', { length: 500 }),
    lettershopSubmissionId: varchar('lettershop_submission_id', {
      length: 255,
    }),

    // Handling route (ops decision; see ClaimHandlingRoute). Submission reads
    // it: 'direct' goes to the lettershop, 'law_firm' parks the package for
    // the partner law firm. Set through PUT /api/admin/claims/:id/routing.
    // NULL = not chosen yet → defaultHandlingRoute(caseType) applies.
    handlingRoute: varchar('handling_route', { length: 20 }),
    handlingRouteSetAt: timestamp('handling_route_set_at', {
      withTimezone: true,
    }),
    handlingRouteSetBy: uuid('handling_route_set_by').references(
      () => users.id
    ),
    payoutTarget: varchar('payout_target', { length: 20 }), // 'client' | 'law_firm' (law_firm handling only)
    lawFirmRef: varchar('law_firm_ref', { length: 100 }), // law firm's file number ("Unser Zeichen")

    // Law-firm assignment (set when handling switches to 'law_firm') and the
    // firm's own case state (see LawFirmCaseState). Scoped portal queries
    // filter on handling_route = 'law_firm' AND law_firm_id = <firm>.
    lawFirmId: uuid('law_firm_id').references(() => lawFirms.id),
    lawFirmAssignedAt: timestamp('law_firm_assigned_at', {
      withTimezone: true,
    }),
    lawFirmCaseState: varchar('law_firm_case_state', { length: 30 }),
    lawFirmDownloadedAt: timestamp('law_firm_downloaded_at', {
      withTimezone: true,
    }),
    lawFirmSubmittedAt: timestamp('law_firm_submitted_at', {
      withTimezone: true,
    }),
    // When the firm saved the submission date (migration 0026); the
    // 24-hour re-download window counts from here.
    lawFirmSubmissionSavedAt: timestamp('law_firm_submission_saved_at', {
      withTimezone: true,
    }),
    lawFirmSubmissionChannel: varchar('law_firm_submission_channel', {
      length: 20,
    }),
    lawFirmResponseAt: timestamp('law_firm_response_at', {
      withTimezone: true,
    }),
    lawFirmClosedAt: timestamp('law_firm_closed_at', { withTimezone: true }),

    // Release to the firm (platform brief 2026-09-16): the firm sees a case
    // from release until 24 hours after the submission date is saved; ops
    // can re-release a submitted case for 24 hours. The overdue warning goes
    // out once when no submission date exists 7 days after the download.
    lawFirmReleasedAt: timestamp('law_firm_released_at', {
      withTimezone: true,
    }),
    lawFirmReleasedBy: uuid('law_firm_released_by').references(() => users.id),
    lawFirmRereleasedUntil: timestamp('law_firm_rereleased_until', {
      withTimezone: true,
    }),
    lawFirmOverdueWarnedAt: timestamp('law_firm_overdue_warned_at', {
      withTimezone: true,
    }),
    // Stopped by ATLAES after the firm downloaded the pack (migration 0089,
    // services/firm-stop.ts); empty again once released.
    lawFirmStoppedAt: timestamp('law_firm_stopped_at', { withTimezone: true }),

    // DRV refund pack data (V0901/A1310/A1002) not covered by the intake
    // fields above; collected in the account flow before release.
    vsnr: varchar('vsnr', { length: 20 }),
    // Ops let the pack go without a VSNR (migration 0042): the client has
    // none and the DRV finds the account by name, birth data and the last
    // German address. Null = a VSNR is required.
    vsnrWaivedAt: timestamp('vsnr_waived_at', { withTimezone: true }),
    sex: varchar('sex', { length: 10 }), // 'male' | 'female' | 'none' | 'diverse'
    birthName: varchar('birth_name', { length: 255 }),
    // Other previous surnames (V0901 section 2 "Frühere Namen", not on
    // A1002); the passport step collects them with birthName (0046).
    formerNames: varchar('former_names', { length: 255 }),
    phone: varchar('phone', { length: 50 }),
    germanContributionMonths: integer('german_contribution_months'),
    // Per-case V0901 answer overrides set by ops (5.1/6.1/6.3/8.1, see
    // services/drv-pack/v0901-answers.ts); NULL = annotated defaults.
    v0901Answers: jsonb('v0901_answers').$type<Record<string, boolean>>(),

    // Surviving-spouse claims (migration 0061): the late spouse — the
    // insured person — as confirmed by the client (services/survivor-claim
    // LateSpouseDetails), and the issue date of the marriage certificate,
    // which must lie after the date of death.
    lateSpouse: jsonb('late_spouse').$type<LateSpouseDetails>(),
    marriageCertificateIssueDate: date('marriage_certificate_issue_date'),

    // Submission pack generated at the firm's first download and frozen as
    // the submitted version (later client-data corrections do not touch it).
    submissionPackS3Key: varchar('submission_pack_s3_key', { length: 500 }),
    submissionPackGeneratedAt: timestamp('submission_pack_generated_at', {
      withTimezone: true,
    }),
    submissionPackManifest: jsonb('submission_pack_manifest'),

    // Direct client submission (handling_route 'direct', migration 0035):
    // admin releases the signed pack for dispatch, then records who sent
    // it, how and the actual submission date. Release alone is not
    // "submitted".
    directPackReleasedAt: timestamp('direct_pack_released_at', {
      withTimezone: true,
    }),
    directPackReleasedBy: uuid('direct_pack_released_by'),
    submissionDispatchedAt: timestamp('submission_dispatched_at', {
      withTimezone: true,
    }),
    submissionDispatchedBy: varchar('submission_dispatched_by', {
      length: 200,
    }),
    submissionDispatchMethod: varchar('submission_dispatch_method', {
      length: 40,
    }),
    submissionDispatchRecordedAt: timestamp('submission_dispatch_recorded_at', {
      withTimezone: true,
    }),
    submissionDispatchRecordedBy: uuid('submission_dispatch_recorded_by'),

    // Letter-only copy print for the other party (bAV packages), stored
    // next to pdf_s3_key so the firm can download both.
    copyPdfS3Key: varchar('copy_pdf_s3_key', { length: 500 }),

    // bAV cash-out payout on the Anderkonto (client answer item 5): what
    // arrived, the fee split per drv-pack/fee.ts, and whether the law-firm
    // fee was deducted or the case goes on the year-end settlement list
    // (small-refund rule). Recorded by ops via POST /admin/claims/:id/bav-payout.
    bavPayoutAmount: decimal('bav_payout_amount', { precision: 12, scale: 2 }),
    bavPayoutValueDate: date('bav_payout_value_date'),
    bavFeeEur: decimal('bav_fee_eur', { precision: 12, scale: 2 }),
    bavLawFirmFeeDeducted: boolean('bav_law_firm_fee_deducted'),
    bavSettlementList: boolean('bav_settlement_list'),
    bavPayoutRecordedAt: timestamp('bav_payout_recorded_at', {
      withTimezone: true,
    }),
    bavPayoutRecordedBy: uuid('bav_payout_recorded_by').references(
      () => users.id
    ),

    // Client payout release (migration 0020, services/payout-flow). Set when
    // the client signs the Zahlungserklärung: the case then enters the
    // law-firm payout queue. Lines/figures live on claims.payout_releases
    // (row payout_release_id). Flags are for ATLAES Admin.
    payoutReleasedAt: timestamp('payout_released_at', { withTimezone: true }),
    payoutReleaseId: uuid('payout_release_id'),
    payoutZeDocumentId: uuid('payout_ze_document_id').references(
      () => documents.id
    ),
    payoutZeS3Key: varchar('payout_ze_s3_key', { length: 500 }),
    payoutSmallRefund: boolean('payout_small_refund'), // "small refund – annual settlement"
    payoutDetailsReviewRequired: boolean('payout_details_review_required')
      .notNull()
      .default(false), // "payout details need review"
    payoutAmountMismatch: boolean('payout_amount_mismatch')
      .notNull()
      .default(false), // OCR amount ≠ received amount (non-blocking)

    // Deregistration surcharge (migration 0028, drv-pack/fee.ts): set by ops
    // when the client cannot provide an Abmeldebestätigung; adds EUR 50 incl.
    // VAT to the ATLAES fee at "funds received".
    deregistrationSurcharge: boolean('deregistration_surcharge')
      .notNull()
      .default(false),
    deregistrationSurchargeReason: text('deregistration_surcharge_reason'),
    deregistrationSurchargeSetBy: uuid(
      'deregistration_surcharge_set_by'
    ).references(() => users.id, { onDelete: 'set null' }),
    deregistrationSurchargeSetAt: timestamp('deregistration_surcharge_set_at', {
      withTimezone: true,
    }),

    // Submission hold (migration 0023, see ClaimSubmissionHold): the claim
    // is submitted and paid but nothing goes out automatically until ops
    // resolve the hold. NULL = no hold.
    submissionHold: varchar('submission_hold', { length: 40 }),
    submissionHoldReason: text('submission_hold_reason'),
    submissionHoldAt: timestamp('submission_hold_at', { withTimezone: true }),

    // ATLAES check before the law firm (migration 0041, services/
    // claim-review.ts): a law-firm claim reaches the firm only once ops
    // approved it. NULL = not needed (direct route, drafts, closed cases).
    reviewStatus: varchar('review_status', { length: 20 }),
    reviewStatusAt: timestamp('review_status_at', { withTimezone: true }),
    reviewApprovedBy: uuid('review_approved_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    // Checklist items ops ticked when approving ({ key: true }).
    reviewChecklist: jsonb('review_checklist'),
    // The last correction asked of the client.
    reviewNote: text('review_note'),
    // Earliest filing date (eligibility result PROCEED_FROM_DATE): an
    // approved claim is released to the firm on this day, not before.
    fileFrom: date('file_from'),
    // The "nothing changed?" mail about two months before file_from.
    fileFromConfirmSentAt: timestamp('file_from_confirm_sent_at', {
      withTimezone: true,
    }),

    // Escrow payout (migration 0036, services/payout-emails). Payout hold:
    // no payout invitation, reminders or signing while set (NULL = none).
    // Contact pause: client travelling/ill/unavailable; routine payout
    // reminders pause until the next-contact date, deadline alerts don't.
    payoutHoldReason: text('payout_hold_reason'),
    payoutHoldAt: timestamp('payout_hold_at', { withTimezone: true }),
    payoutHoldBy: uuid('payout_hold_by'),
    contactPauseReason: text('contact_pause_reason'),
    contactPausedAt: timestamp('contact_paused_at', { withTimezone: true }),
    nextContactDate: date('next_contact_date'),
    // The decision went to the client directly (EM at once) / the client
    // says it has not arrived (admin obtains a copy).
    decisionDirectToClientAt: timestamp('decision_direct_to_client_at', {
      withTimezone: true,
    }),
    decisionNotReceivedAt: timestamp('decision_not_received_at', {
      withTimezone: true,
    }),

    // Timestamps
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    userIdx: index('claims_user_id_idx').on(table.userId),
    lawFirmIdx: index('claims_law_firm_id_idx').on(table.lawFirmId),
    caseTypeIdx: index('claims_case_type_idx').on(table.caseType),
    partnerIdx: index('claims_partner_idx').on(table.partner),
    submissionHoldIdx: index('claims_submission_hold_idx').on(
      table.submissionHold
    ),
    reviewStatusIdx: index('claims_review_status_idx').on(table.reviewStatus),
  })
);

// bAV provider matrix (client answer item 7): where the Abfindung letter
// for a known provider goes. Matched case-insensitively on `name` against
// claims.bav_provider_name at submission; ops can still override the
// recipient fields per claim.
export const bavProviders = claims.table(
  'bav_providers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    shortName: varchar('short_name', { length: 60 }), // dropdown label, e.g. "KVBW ZVK"
    defaultAddresseeType: varchar('default_addressee_type', { length: 20 }), // BavAddresseeType
    department: varchar('department', { length: 255 }),
    street: varchar('street', { length: 255 }),
    postalCode: varchar('postal_code', { length: 20 }),
    city: varchar('city', { length: 100 }),
    country: varchar('country', { length: 100 }),
    requiresBankAddress: boolean('requires_bank_address')
      .notNull()
      .default(false),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    nameIdx: index('bav_providers_name_idx').on(table.name),
  })
);

// Junction table linking claims to uploaded documents
export const claimDocuments = claims.table('claim_documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  claimId: uuid('claim_id')
    .notNull()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  documentId: uuid('document_id')
    .notNull()
    .references(() => documents.id),
  documentRole: varchar('document_role', { length: 50 }).notNull(), // one of CLAIM_DOCUMENT_ROLES
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

// Document exchange with the law firm. Files reuse shared.documents with
// claim-scoped S3 keys (claims/<id>/correspondence/...), so ownership is
// tied to the claim, not the claimant. `documentId` is null for
// 'firm_note' rows.
export const claimCorrespondence = claims.table(
  'claim_correspondence',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claimsTable.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').references(() => documents.id),
    direction: varchar('direction', { length: 20 }).notNull(), // CorrespondenceDirection
    source: varchar('source', { length: 20 }).notNull(), // CorrespondenceSource
    lawFirmId: uuid('law_firm_id').references(() => lawFirms.id),
    uploadedBy: uuid('uploaded_by').references(() => users.id),
    receivedDate: date('received_date'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  },
  (table) => ({
    claimIdx: index('claim_correspondence_claim_id_idx').on(table.claimId),
  })
);

// Workflow state transitions for audit trail
export const claimWorkflowStates = claims.table('claim_workflow_states', {
  id: uuid('id').defaultRandom().primaryKey(),
  claimId: uuid('claim_id')
    .notNull()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  state: varchar('state', { length: 50 }).notNull(),
  previousState: varchar('previous_state', { length: 50 }),
  triggeredBy: varchar('triggered_by', { length: 50 }), // 'user', 'system', 'admin'
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

// EU-legal electronic contract withdrawal. One row per withdrawn claim
// (unique on claim_id), created only when the user confirms the withdrawal
// on the second confirmation screen — via either the public identification
// path or the logged-in path. Stores the EXACT declaration wording shown to
// the user plus the immutable policy version, so the record is self-contained
// legal evidence of what was agreed and when. The revocation-task columns are
// nullable ops fields, filled in later when CompanyPension actually notifies
// the pension institution that its Postempfangsvollmacht (authority to
// receive correspondence) has been revoked.
export const contractWithdrawals = claims.table('contract_withdrawals', {
  id: uuid('id').defaultRandom().primaryKey(),
  // A withdrawal always resolves to a real claim (public identification only
  // succeeds when it matches one), and every claim has an owner user, so both
  // are NOT NULL. userId records WHOSE claim was withdrawn (the claim owner),
  // which keeps the record attributable and auditable even on the public,
  // unauthenticated path — it does not assert the actor was logged in (the
  // path is recorded separately in the audit log / metadata).
  // Unique — prevents a duplicate withdrawal for the same claim.
  claimId: uuid('claim_id')
    .notNull()
    .unique()
    .references(() => claimsTable.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),

  // Snapshot of the identified contract details shown to the user.
  fullName: varchar('full_name', { length: 255 }),
  email: varchar('email', { length: 255 }),
  pensionTypeOrInstitution: varchar('pension_type_or_institution', {
    length: 255,
  }),
  contractDate: timestamp('contract_date', { withTimezone: true }), // when the CompanyPension contract/claim was created
  paymentDate: timestamp('payment_date', { withTimezone: true }), // claim.paidAt at withdrawal time

  // Immutable legal snapshot.
  policyVersion: varchar('policy_version', { length: 100 }).notNull(),
  declarationText: text('declaration_text').notNull(), // exact rendered wording shown to the user
  applicationAlreadySubmitted: boolean('application_already_submitted')
    .notNull()
    .default(false),

  // Postempfangsvollmacht / POA revocation task. `revocationRequired` is set
  // when the refund application (and thus the correspondence authorization)
  // had already been submitted at withdrawal time; the remaining columns are
  // filled in by ops when the revocation notice is actually sent.
  revocationRequired: boolean('revocation_required').notNull().default(false),
  revocationTaskCreatedAt: timestamp('revocation_task_created_at', {
    withTimezone: true,
  }),
  revocationMethodSent: varchar('revocation_method_sent', { length: 50 }), // 'post' | 'email' | 'fax' | ...
  revocationInstitution: varchar('revocation_institution', { length: 255 }),
  revocationDestination: varchar('revocation_destination', { length: 500 }), // address / email the notice was sent to
  revocationNoticeCopy: text('revocation_notice_copy'), // copy of the notice text sent
  revocationDeliveryStatus: varchar('revocation_delivery_status', {
    length: 50,
  }), // 'pending' | 'sent' | 'delivered' | 'failed' | ...

  // When the withdrawal was received (declaration effective time).
  receivedAt: timestamp('received_at', { withTimezone: true })
    .notNull()
    .defaultNow(),

  // Migration 0067. A manager found it not effective (e.g. outside the 14
  // days), with the reason: the claim goes on. Empty = the withdrawal counts.
  notEffectiveAt: timestamp('not_effective_at', { withTimezone: true }),
  notEffectiveBy: uuid('not_effective_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  notEffectiveReason: text('not_effective_reason'),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// Relations
export const contractWithdrawalsRelations = relations(
  contractWithdrawals,
  ({ one }) => ({
    claim: one(claimsTable, {
      fields: [contractWithdrawals.claimId],
      references: [claimsTable.id],
    }),
    user: one(users, {
      fields: [contractWithdrawals.userId],
      references: [users.id],
    }),
  })
);

export const claimsTableRelations = relations(claimsTable, ({ one, many }) => ({
  user: one(users, {
    fields: [claimsTable.userId],
    references: [users.id],
  }),
  gprApplication: one(gprApplications, {
    fields: [claimsTable.applicationId],
    references: [gprApplications.id],
  }),
  signature: one(signatures, {
    fields: [claimsTable.signatureId],
    references: [signatures.id],
  }),
  documents: many(claimDocuments),
  workflowStates: many(claimWorkflowStates),
  correspondence: many(claimCorrespondence),
  lawFirm: one(lawFirms, {
    fields: [claimsTable.lawFirmId],
    references: [lawFirms.id],
  }),
}));

export const claimCorrespondenceRelations = relations(
  claimCorrespondence,
  ({ one }) => ({
    claim: one(claimsTable, {
      fields: [claimCorrespondence.claimId],
      references: [claimsTable.id],
    }),
    document: one(documents, {
      fields: [claimCorrespondence.documentId],
      references: [documents.id],
    }),
    uploader: one(users, {
      fields: [claimCorrespondence.uploadedBy],
      references: [users.id],
    }),
  })
);

export const claimDocumentsRelations = relations(claimDocuments, ({ one }) => ({
  claim: one(claimsTable, {
    fields: [claimDocuments.claimId],
    references: [claimsTable.id],
  }),
  document: one(documents, {
    fields: [claimDocuments.documentId],
    references: [documents.id],
  }),
}));

export const claimWorkflowStatesRelations = relations(
  claimWorkflowStates,
  ({ one }) => ({
    claim: one(claimsTable, {
      fields: [claimWorkflowStates.claimId],
      references: [claimsTable.id],
    }),
  })
);
