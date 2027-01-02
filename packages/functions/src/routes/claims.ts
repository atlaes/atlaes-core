import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { logger } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { originOf, siteOf } from '../middleware/service-site';
import { validateUuidParams } from '../middleware/validate-uuid';
import { clientIp } from '../middleware/rate-limiter';
import {
  ClaimsApplicationService,
  ClaimData,
  type Claim,
} from '../services/claims-application';
import {
  IdentityStepClosedError,
  recordIdentityFormDownload,
} from '../services/order-papers';
import {
  identityStepView,
  type IdentityStepView,
} from '../services/identity-window/state';
import { identityQuestionRoutes } from './document-reminders';
import identityStepRoutes from './identity-step';
import intakeCheckRoutes from './intake-checks';
import { IntakeCheckError } from '../services/intake-checks';
import { isOrderFirst } from '../services/orders';
import {
  publishedStatuses,
  type ClientRejectionStatus,
} from '../services/drv-rejections/published';
import {
  ClientUpdatesService,
  type AccountStatus,
} from '../services/client-updates';
import {
  BAV_DURCHFUEHRUNGSWEGE,
  BAV_STATEMENT_TYPES,
  CLAIM_CASE_TYPES,
  CLAIM_DOCUMENT_ROLES,
  ClaimDocumentRole,
  deriveCaseTypeOnCreate,
  MULTI_DOCUMENT_ROLES,
  ClaimStepName,
  ClaimWorkflowState,
} from '../drizzle/schema/claims';
import { MAX_CLAIM_EMPLOYERS } from '../utils/employers';
import { CLAIM_ENTRIES } from '../services/service-events';
import { lateSpouseSchema } from '../services/survivor-claim';
import { onSite, otherSiteOf } from '../services/service-scope';
import { ClaimPdfService } from '../services/claim-pdf';
import { recordSentMail } from '../services/contact-history/sent-mail';
import { mailBrandForClaim } from '../services/mail-brand';
import { getPresignedUrl } from '../utils/s3';
import { partnerField, touchSchema, touchesField } from '../services/partners';
import { claimStartField, recordClaimSource } from '../services/lead-sources';
import {
  buildClientA1002,
  ClientA1002Error,
} from '../services/drv-pack/client-a1002';

const claims = new Hono();

// ============================================================
// Validation Schemas
// ============================================================

// Create claim schema. `caseType` is optional: the GPR app passes an
// applicationId (→ drv_refund) or nothing (→ drv_refund by request origin);
// the VBL app passes nothing (→ vbl_refund, later bav_cashout when it saves
// pensionType 'private').
// First visit's fields at the top, the visit list in `touches` (apps/gpr
// lib/attribution.ts). Over-long or malformed values are clipped or
// dropped; attribution never fails a claim.
const attributionSchema = touchSchema.extend({
  partner: partnerField,
  capturedAt: z
    .unknown()
    .optional()
    .transform((v) => (typeof v === 'string' ? v.slice(0, 40) : null)),
  touches: touchesField,
  // What started the claim (services/lead-sources.ts).
  claimStart: claimStartField,
});

// Authority certifying the identity confirmation form (GPR ID step). Free
// text, so a later authority type needs no backend change; null clears.
const identityCertifyingAuthoritySchema = z
  .string()
  .trim()
  .max(100)
  .nullable()
  .optional();

// The Terms & Conditions version the page showed when the client agreed
// (TERMS_VERSION_ID in apps/gpr/content/pages/terms.ts, e.g. 2026-12-17).
const termsVersionSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\w.-]+$/, 'Invalid terms version');

const createClaimSchema = z.object({
  applicationId: z.string().uuid().optional(),
  caseType: z.enum(CLAIM_CASE_TYPES).optional(),
  attribution: attributionSchema.nullable().optional(),
  identityCertifyingAuthority: identityCertifyingAuthoritySchema,
  termsVersion: termsVersionSchema.optional(),
  // Opened from the claims page or an e-mail link; anything else is unknown.
  entry: z.enum(CLAIM_ENTRIES).optional().catch(undefined),
});

// Optional so clients that send no body (VBL, older GPR bundles) still submit.
const submitClaimSchema = z
  .object({
    termsVersion: termsVersionSchema.optional(),
    // GPR order: the wording of the Service Terms tick and of the
    // pension-consequences sentence (apps/gpr/components/claims/order-copy.ts).
    termsTextVersion: termsVersionSchema.optional(),
    consequencesTextVersion: termsVersionSchema.optional(),
    // GPR order: "Start work before the 14-day withdrawal period ends".
    earlyStart: z.boolean().optional(),
  })
  .strict();

// Update claim schema (all fields optional for partial updates)
const updateClaimSchema = z.object({
  // Claim Type
  claimType: z.enum(['own_refund', 'surviving_spouse']).optional(),

  // Personal Information (Passport data)
  firstName: z.string().max(100).optional(),
  lastName: z.string().max(100).optional(),
  dateOfBirth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .optional(),
  gender: z.enum(['male', 'female', 'other']).optional(),
  placeOfBirth: z.string().max(100).optional(),
  nationality: z.string().max(100).optional(),
  passportNumber: z.string().max(50).optional(),
  passportIssueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  passportExpiryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  // Previous surnames (passport step, migration 0046): surname at birth
  // (A1002/V0901 "Geburtsname") and other previous surnames (V0901
  // "Frühere Namen"). Empty string clears.
  birthName: z.string().trim().max(255).optional(),
  formerNames: z.string().trim().max(255).optional(),

  // Surviving-spouse claims (migration 0061): the late spouse as confirmed
  // on S03b (sent whole; replaces the stored object) and the marriage
  // certificate's issue date. null clears.
  lateSpouse: lateSpouseSchema.nullable().optional(),
  marriageCertificateIssueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .nullable()
    .optional(),

  // Current Address
  currentAddressLine1: z.string().max(255).optional(),
  currentAddressLine2: z.string().max(255).optional(),
  currentCity: z.string().max(100).optional(),
  currentPostalCode: z.string().max(20).optional(),
  currentCountry: z.string().max(100).optional(),

  // German Social Insurance / VBL, ZVK, VddB or VddKO membership number
  svNummer: z.string().max(50).optional(),
  // DRV refund: total months of German pension contributions (V0901 pack:
  // decides the Willenserklärung for non-agreement states at 60 months).
  germanContributionMonths: z.number().int().min(1).max(600).optional(),

  // Public-sector institution (VBL, a ZVK, KVBW, VddB, VddKO) and the
  // VddB/VddKO stage employment answers
  pensionProvider: z.string().trim().max(100).optional(),
  stageDetails: z
    .object({
      stageName: z.string().max(255).optional(),
      rolePosition: z.string().max(255).optional(),
      employmentEndDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      permanentlyStopped: z.enum(['yes', 'no']).optional(),
      reasonForLeaving: z.string().max(100).optional(),
      reasonForLeavingOther: z.string().max(500).optional(),
      currentOccupation: z.string().max(255).optional(),
      unableToWorkHealth: z.enum(['yes', 'no']).optional(),
    })
    .optional(),

  // Last German Address
  germanStreet: z.string().max(255).optional(),
  germanPostalCode: z.string().max(20).optional(),
  germanCity: z.string().max(100).optional(),
  moveOutDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    // Not after today anywhere in the world (UTC+14 is a day ahead).
    .refine(
      (d) =>
        d <= new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10),
      'The move-out date cannot be in the future'
    )
    .optional(),
  abmeldungMethod: z
    .enum(['uploaded', 'manual', 'service_requested'])
    .optional(),
  deregistrationServiceRequested: z.boolean().optional(),

  // Health Insurance (Task 15, bAV/private pension type only)
  healthInsuranceType: z.enum(['statutory', 'private', 'not_sure']).optional(),
  healthInsuranceProviderName: z.string().max(255).optional(),
  healthInsuranceProviderAddress: z.string().max(500).optional(),
  healthInsuranceInsuredSinceMonth: z.string().max(20).optional(),
  healthInsuranceInsuredSinceYear: z.string().max(4).optional(),
  healthInsurancePlaceOfBirth: z.string().max(100).optional(),
  healthInsuranceCountryOfBirth: z.string().max(100).optional(),
  healthInsuranceNumber: z.string().max(50).optional(),

  // Product discriminator
  pensionType: z.enum(['public', 'private']).optional(),

  // bAV cash-out intake (pensionType = 'private')
  salutation: z.enum(['herr', 'frau']).optional(),
  // German Steuer-ID: 11 digits, spaces between groups tolerated
  // ("98 765 432 109"). Empty string clears the field.
  taxId: z
    .string()
    .trim()
    .regex(/^(\d\s?){11}$|^$/, 'Tax ID must be 11 digits')
    .optional(),
  healthInsuranceEndDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  employerName: z.string().max(255).optional(),
  employerNames: z
    .array(z.string().max(255))
    .max(MAX_CLAIM_EMPLOYERS)
    .optional(),
  employmentEndDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  employerPersonnelNumber: z.string().max(50).optional(),
  bavProviderName: z.string().max(255).optional(),
  bavDurchfuehrungsweg: z.enum(BAV_DURCHFUEHRUNGSWEGE).optional(),
  bavContractReferenceLabel: z.string().max(50).optional(),
  bavContractReference: z.string().max(100).optional(),
  bavProviderFormTitle: z.string().max(255).optional(),
  drvRefundReceived: z.boolean().optional(),
  drvOffice: z.string().max(255).optional(),
  drvDecisionDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  bavStatementType: z.enum(BAV_STATEMENT_TYPES).optional(),
  bavStatementDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  bavBenefitForm: z.enum(['pension', 'capital', 'unknown']).optional(),
  // Decimal string in EUR with a dot as decimal separator ("41.20").
  bavBenefitAmount: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Amount must be a decimal like 41.20')
    .optional(),
  bavAddresseeType: z.enum(['employer', 'provider']).optional(),
  bavRecipientName: z.string().max(255).optional(),
  bavRecipientDepartment: z.string().max(255).optional(),
  bavRecipientStreet: z.string().max(255).optional(),
  bavRecipientPostalCode: z.string().max(20).optional(),
  bavRecipientCity: z.string().max(100).optional(),
  bavRecipientRef: z.string().max(100).optional(),

  // Bank Details
  preferredCurrency: z.string().max(10).optional(),
  accountHolderName: z.string().max(255).optional(),
  bankName: z.string().max(255).optional(),
  accountNumber: z.string().max(50).optional(),
  bsb: z.string().max(20).optional(),
  swiftBic: z.string().max(20).optional(),
  iban: z.string().max(50).optional(),
  bankStreet: z.string().max(255).optional(),
  bankCity: z.string().max(100).optional(),
  bankPostalCode: z.string().max(20).optional(),
  bankCountry: z.string().max(100).optional(),
  // GPR intake payout profiles (migration 0046): local clearing code,
  // account type, the client's own currency choice, and "Add bank details
  // later" (true sets bank_details_deferred_at, false clears it).
  bankRoutingCode: z.string().max(40).optional(),
  bankAccountType: z.string().max(20).optional(),
  requestedCurrency: z.string().max(10).optional(),
  bankDetailsDeferred: z.boolean().optional(),
  // VBL: "open a free EUR account for me" instead of an own account
  // (migration 0033). null withdraws the request.
  eurAccountRequest: z
    .object({
      phone: z.string().trim().min(1).max(50),
      consent: z.boolean(),
      requestedAt: z.string().max(40).optional(),
    })
    .nullable()
    .optional(),

  // ID Verification
  certifyingAuthority: z
    .enum([
      'notary_public',
      'local_government',
      'bank_branch',
      'police',
      'embassy',
      'justice_of_peace',
    ])
    .optional(),
  identityCertifyingAuthority: identityCertifyingAuthoritySchema,

  // Confirmations (also set from the GPR final-confirmation step)
  confirmationAccuracyAccepted: z.boolean().optional(),
  confirmationAuthorizationAccepted: z.boolean().optional(),
});

// Add document schema. Ops-only roles (bav_extra) are attached through
// the admin API, never by the claimant.
const addDocumentSchema = z.object({
  documentId: z.string().uuid(),
  documentRole: z
    .enum(CLAIM_DOCUMENT_ROLES)
    .refine(
      (r) => !MULTI_DOCUMENT_ROLES.has(r),
      'Document role reserved for ops'
    ),
});

// Attach signature schema
const attachSignatureSchema = z.object({
  signatureId: z.string().uuid(),
});

// Confirm-step stop schema — `reasons` are the answer keys that triggered the
// stop (at least one).
const stopClaimSchema = z.object({
  reasons: z.array(z.string().max(100)).min(1).max(10),
});

// Workflow transition schema
const workflowTransitionSchema = z.object({
  state: z.enum([
    'personal_info',
    'documents',
    'payment_details',
    'signature',
    'id_verification',
    'review',
  ]),
  metadata: z.record(z.unknown()).optional(),
});

// Step completion schema
const stepCompletionSchema = z.object({
  completed: z.boolean(),
});

// Valid step names
const validStepNames: ClaimStepName[] = [
  'claimType',
  'passportUpload',
  'lateSpouse',
  'marriageCertificate',
  'currentAddress',
  'germanSocialInsurance',
  'lastAddressInGermany',
  'healthInsurance',
  'employment',
  'cashOutBasis',
  'bankDetails',
  'signDocuments',
  'identityConfirmationForm',
  'reviewInformation',
  'finalConfirmation',
];

// ============================================================
// Health Check
// ============================================================

claims.get('/health', async (c) => {
  return c.json({
    success: true,
    service: 'Claims',
    status: 'healthy',
    timestamp: new Date().toISOString(),
  });
});

// ============================================================
// Claim CRUD Endpoints
// ============================================================

// Create a new claim
claims.post(
  '/',
  authMiddleware,
  zValidator('json', createClaimSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const {
        applicationId,
        caseType,
        attribution,
        identityCertifyingAuthority,
        termsVersion,
        entry,
      } = c.req.valid('json');

      const newCaseType = deriveCaseTypeOnCreate({
        caseType,
        applicationId,
        origin: c.req.header('origin') ?? c.req.header('referer'),
      });
      // Each site starts claims of its own service only.
      if (!onSite(siteOf(c), { caseType: newCaseType })) {
        return c.json(
          {
            success: false,
            error: 'This application cannot be started on this site',
          },
          400
        );
      }

      const { claimStart, ...visits } = attribution ?? { claimStart: null };
      const claim = await ClaimsApplicationService.createClaim(
        user.id,
        applicationId,
        newCaseType,
        attribution ? visits : null,
        { identityCertifyingAuthority: identityCertifyingAuthority || null },
        termsVersion ? { version: termsVersion, ip: clientIp(c) } : null,
        entry ?? null
      );
      if (newCaseType === 'drv_refund')
        await recordClaimSource(
          { id: claim.id, userId: user.id },
          visits,
          claimStart
        );

      logger.info(`Claim created: ${claim.id} for user: ${user.id}`);

      return c.json({
        success: true,
        claim,
      });
    } catch (error) {
      logger.error('Create claim error:', error);
      return c.json(
        {
          success: false,
          error: 'Failed to create claim',
          details: error instanceof Error ? error.message : 'Unknown error',
        },
        500
      );
    }
  }
);

/**
 * Adds the state `/account` shows, so the client's list and claim page never
 * say something else. DRV refunds only; other claims stay as they are.
 * `identityStep`: ordered, and the client has to do the identity step now.
 * `identityPhase` and `identityWaiting`: where that step stands, also while
 * it waits for its day (services/identity-window).
 */
async function withAccountStatus(list: Claim[]): Promise<
  Array<
    Claim & {
      accountStatus?: AccountStatus;
      rejection?: ClientRejectionStatus;
    } & Partial<IdentityStepView>
  >
> {
  const statuses = await ClientUpdatesService.accountStatuses(
    list
      .filter((c) => c.caseType === 'drv_refund' && c.status !== 'draft')
      .map((c) => c.id)
  );
  const rejections = await publishedStatuses([...statuses.keys()]);
  return Promise.all(
    list.map(async (c) => {
      const accountStatus = statuses.get(c.id);
      const rejection =
        accountStatus === 'decision' || accountStatus === 'payout'
          ? undefined
          : rejections.get(c.id);
      return {
        ...c,
        ...(accountStatus ? { accountStatus } : {}),
        ...(rejection ? { rejection } : {}),
        ...(isOrderFirst(c) ? await identityStepView(c) : {}),
      };
    })
  );
}

// Get all claims for user: on a client site those of its service
claims.get('/', authMiddleware, async (c) => {
  try {
    const user = c.get('user');
    const site = siteOf(c);
    const all = await ClaimsApplicationService.getUserClaims(user.id);
    const userClaims = all.filter((claim) => onSite(site, claim));

    return c.json({
      success: true,
      claims: await withAccountStatus(userClaims),
      otherSite: otherSiteOf(site, originOf(c), all),
    });
  } catch (error) {
    logger.error('Get claims error:', error);
    return c.json(
      {
        success: false,
        error: 'Failed to get claims',
      },
      500
    );
  }
});

// Get single claim by ID
claims.get('/:id', authMiddleware, validateUuidParams('id'), async (c) => {
  try {
    const user = c.get('user');
    const claimId = c.req.param('id');

    const claim = await ClaimsApplicationService.getClaim(claimId, user.id);

    if (!claim) {
      return c.json(
        {
          success: false,
          error: 'Claim not found',
        },
        404
      );
    }

    const [withStatus] = await withAccountStatus([claim]);
    return c.json({
      success: true,
      claim: withStatus,
    });
  } catch (error) {
    logger.error('Get claim error:', error);
    return c.json(
      {
        success: false,
        error: 'Failed to get claim',
      },
      500
    );
  }
});

// Update claim
claims.put(
  '/:id',
  authMiddleware,
  validateUuidParams('id'),
  zValidator('json', updateClaimSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const data = c.req.valid('json') as Partial<ClaimData>;

      const claim = await ClaimsApplicationService.updateClaim(
        claimId,
        user.id,
        data
      );

      if (!claim) {
        return c.json(
          {
            success: false,
            error: 'Claim not found',
          },
          404
        );
      }

      logger.info(`Claim updated: ${claimId} by user: ${user.id}`);

      return c.json({
        success: true,
        claim,
      });
    } catch (error) {
      logger.error('Update claim error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to update claim',
        },
        error instanceof Error && error.message.includes('Cannot update')
          ? 400
          : 500
      );
    }
  }
);

// Delete draft claim
claims.delete('/:id', authMiddleware, validateUuidParams('id'), async (c) => {
  try {
    const user = c.get('user');
    const claimId = c.req.param('id');

    const deleted = await ClaimsApplicationService.deleteClaim(
      claimId,
      user.id
    );

    if (!deleted) {
      return c.json(
        {
          success: false,
          error: 'Claim not found',
        },
        404
      );
    }

    logger.info(`Claim deleted: ${claimId} by user: ${user.id}`);

    return c.json({
      success: true,
      message: 'Claim deleted successfully',
    });
  } catch (error) {
    logger.error('Delete claim error:', error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to delete claim',
      },
      error instanceof Error && error.message.includes('Only draft') ? 400 : 500
    );
  }
});

// ============================================================
// Document Management Endpoints
// ============================================================

// Add document to claim
claims.post(
  '/:id/documents',
  authMiddleware,
  validateUuidParams('id'),
  zValidator('json', addDocumentSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const { documentId, documentRole } = c.req.valid('json');

      const claimDocument = await ClaimsApplicationService.addDocument(
        claimId,
        user.id,
        documentId,
        documentRole as ClaimDocumentRole
      );

      logger.info(`Document added to claim: ${claimId}, role: ${documentRole}`);

      return c.json({
        success: true,
        claimDocument,
      });
    } catch (error) {
      logger.error('Add document error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to add document',
        },
        error instanceof IdentityStepClosedError
          ? 409
          : error instanceof Error && error.message === 'Claim not found'
            ? 404
            : error instanceof Error &&
                (error.message.includes('Cannot update') ||
                  error.message.includes('does not belong'))
              ? 400
              : 500
      );
    }
  }
);

// Get all documents for claim
claims.get(
  '/:id/documents',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      const documents = await ClaimsApplicationService.getClaimDocuments(
        claimId,
        user.id
      );

      return c.json({
        success: true,
        documents,
      });
    } catch (error) {
      logger.error('Get documents error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to get documents',
        },
        error instanceof Error && error.message.includes('not found')
          ? 404
          : 500
      );
    }
  }
);

// Remove document from claim
claims.delete(
  '/:id/documents/:docId',
  authMiddleware,
  validateUuidParams('id', 'docId'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const documentId = c.req.param('docId');

      const removed = await ClaimsApplicationService.removeDocument(
        claimId,
        user.id,
        documentId
      );

      if (!removed) {
        return c.json(
          {
            success: false,
            error: 'Document not found on claim',
          },
          404
        );
      }

      logger.info(`Document removed from claim: ${claimId}`);

      return c.json({
        success: true,
        message: 'Document removed successfully',
      });
    } catch (error) {
      logger.error('Remove document error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to remove document',
        },
        error instanceof Error &&
          error.message === 'Cannot update a submitted claim'
          ? 409
          : 500
      );
    }
  }
);

// ============================================================
// Signature Endpoint
// ============================================================

// Attach signature to claim
claims.post(
  '/:id/signature',
  authMiddleware,
  validateUuidParams('id'),
  zValidator('json', attachSignatureSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const { signatureId } = c.req.valid('json');

      const claim = await ClaimsApplicationService.attachSignature(
        claimId,
        user.id,
        signatureId
      );

      if (!claim) {
        return c.json(
          {
            success: false,
            error: 'Claim not found',
          },
          404
        );
      }

      logger.info(`Signature attached to claim: ${claimId}`);

      return c.json({
        success: true,
        claim,
      });
    } catch (error) {
      logger.error('Attach signature error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to attach signature',
        },
        error instanceof Error && error.message === 'Claim not found'
          ? 404
          : error instanceof Error &&
              (error.message.includes('Cannot update') ||
                error.message.includes('does not belong'))
            ? 400
            : 500
      );
    }
  }
);

// ============================================================
// Confirm-step Stop Endpoint
// ============================================================

// Stop a refund application from the Confirm step (disqualifying "Yes"
// answer). Marks the claim stopped (rejected + distinctive audit/metadata),
// records which question(s) triggered it, and emails the user. Does NOT issue
// a Stripe refund — the stopped state + audit entry is the ops signal for a
// manual full €199 deposit refund.
claims.post(
  '/:id/stop',
  authMiddleware,
  validateUuidParams('id'),
  zValidator('json', stopClaimSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const { reasons } = c.req.valid('json');

      const claim = await ClaimsApplicationService.stopClaimFromConfirm(
        claimId,
        user.id,
        reasons
      );

      if (!claim) {
        return c.json(
          {
            success: false,
            error: 'Claim not found',
          },
          404
        );
      }

      // Email is best-effort — a delivery failure must not fail the stop.
      try {
        const { sendClaimStoppedEmail } = await import('../services/email');
        if (await sendClaimStoppedEmail(user.email, mailBrandForClaim(claim)))
          await recordSentMail(claimId, 'claim_stopped_emailed');
      } catch (emailError) {
        logger.warn('Failed to send claim-stopped email', {
          claimId,
          error:
            emailError instanceof Error
              ? emailError.message
              : String(emailError),
        });
      }

      logger.info(
        `Claim stopped at confirm step: ${claimId} by user: ${user.id}`
      );

      return c.json({
        success: true,
        claim,
        message: 'Claim stopped',
      });
    } catch (error) {
      logger.error('Stop claim error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to stop claim',
        },
        error instanceof Error && error.message.startsWith('Cannot stop')
          ? 400
          : 500
      );
    }
  }
);

// ============================================================
// Step Completion Endpoints
// ============================================================

// Get step completion status
claims.get(
  '/:id/steps',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      const completedSteps = await ClaimsApplicationService.getCompletedSteps(
        claimId,
        user.id
      );

      return c.json({
        success: true,
        completedSteps,
      });
    } catch (error) {
      logger.error('Get steps error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to get step status',
        },
        error instanceof Error && error.message.includes('not found')
          ? 404
          : 500
      );
    }
  }
);

// Update step completion status
claims.put(
  '/:id/steps/:stepName',
  authMiddleware,
  validateUuidParams('id'),
  zValidator('json', stepCompletionSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const stepName = c.req.param('stepName') as ClaimStepName;
      const { completed } = c.req.valid('json');

      // Validate step name
      if (!validStepNames.includes(stepName)) {
        return c.json(
          {
            success: false,
            error: `Invalid step name. Valid steps: ${validStepNames.join(', ')}`,
          },
          400
        );
      }

      if (completed) {
        await ClaimsApplicationService.markStepComplete(
          claimId,
          user.id,
          stepName
        );
      } else {
        await ClaimsApplicationService.markStepIncomplete(
          claimId,
          user.id,
          stepName
        );
      }

      // Re-fetch the full claim so the frontend gets a complete object
      const updatedClaim = await ClaimsApplicationService.getClaim(
        claimId,
        user.id
      );

      logger.info(
        `Step ${stepName} ${completed ? 'completed' : 'uncompleted'} for claim: ${claimId}`
      );

      return c.json({
        success: true,
        claim: updatedClaim,
        // Kept alongside the full claim for clients that only read the map.
        completedSteps: updatedClaim?.completedSteps ?? {},
      });
    } catch (error) {
      if (error instanceof IntakeCheckError)
        return c.json({ success: false, error: error.message }, error.status);
      logger.error('Update step error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to update step status',
        },
        error instanceof Error && error.message.includes('not found')
          ? 404
          : error instanceof Error && error.message.includes('Cannot update')
            ? 400
            : 500
      );
    }
  }
);

// ============================================================
// Workflow Endpoints
// ============================================================

// Transition workflow state
claims.post(
  '/:id/workflow',
  authMiddleware,
  validateUuidParams('id'),
  zValidator('json', workflowTransitionSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const { state, metadata } = c.req.valid('json');

      const claim = await ClaimsApplicationService.transitionState(
        claimId,
        user.id,
        state as ClaimWorkflowState,
        metadata
      );

      if (!claim) {
        return c.json(
          {
            success: false,
            error: 'Claim not found',
          },
          404
        );
      }

      logger.info(`Claim ${claimId} workflow transitioned to: ${state}`);

      return c.json({
        success: true,
        claim,
      });
    } catch (error) {
      logger.error('Workflow transition error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to transition workflow',
        },
        error instanceof Error &&
          error.message === 'Cannot update a submitted claim'
          ? 409
          : 500
      );
    }
  }
);

// Get workflow history
claims.get(
  '/:id/workflow/history',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      const history = await ClaimsApplicationService.getWorkflowHistory(
        claimId,
        user.id
      );

      return c.json({
        success: true,
        history,
      });
    } catch (error) {
      logger.error('Get workflow history error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to get workflow history',
        },
        error instanceof Error && error.message.includes('not found')
          ? 404
          : 500
      );
    }
  }
);

// ============================================================
// Validation and Submission Endpoints
// ============================================================

// Validate claim for submission
claims.get(
  '/:id/validate',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      const validation = await ClaimsApplicationService.validateForSubmission(
        claimId,
        user.id
      );

      return c.json({
        success: true,
        validation,
      });
    } catch (error) {
      logger.error('Validate claim error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to validate claim',
        },
        error instanceof Error && error.message.includes('not found')
          ? 404
          : 500
      );
    }
  }
);

// Submit claim
claims.post(
  '/:id/submit',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      // The body is optional: an empty or missing body is no acceptance.
      const raw = await c.req.text();
      let body: unknown = {};
      if (raw.trim()) {
        try {
          body = JSON.parse(raw);
        } catch {
          return c.json({ success: false, error: 'Invalid JSON body' }, 400);
        }
      }
      const parsed = submitClaimSchema.safeParse(body);
      if (!parsed.success) {
        return c.json({ success: false, error: 'Invalid terms version' }, 400);
      }
      const {
        termsVersion,
        earlyStart,
        termsTextVersion,
        consequencesTextVersion,
      } = parsed.data;

      const claim = await ClaimsApplicationService.submitClaim(
        claimId,
        user.id,
        termsVersion ? { version: termsVersion, ip: clientIp(c) } : null,
        { earlyStart, termsTextVersion, consequencesTextVersion }
      );

      logger.info(`Claim submitted: ${claimId} by user: ${user.id}`);
      // Which step follows the order; the page asks again if this failed.
      const [withStatus] = await withAccountStatus([claim]).catch(() => [
        claim,
      ]);

      return c.json({
        success: true,
        claim: withStatus,
        message: 'Claim submitted successfully',
      });
    } catch (error) {
      logger.error('Submit claim error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to submit claim';
      // 409: already submitted (double click / retry); 400: not ready.
      const statusCode = message.includes('already been submitted')
        ? 409
        : message.includes('validation failed') ||
            message.includes('Payment is required')
          ? 400
          : message === 'Claim not found'
            ? 404
            : 500;
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

// ============================================================
// Identity Form Download (for ID Verification step)
// ============================================================

// Record identity form download
claims.post(
  '/:id/identity-form-downloaded',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      const result = await recordIdentityFormDownload(claimId, user.id);
      if (result !== 'recorded') {
        return c.json(
          {
            success: false,
            error:
              result === 'not_found'
                ? 'Claim not found'
                : 'Cannot update a submitted claim',
          },
          result === 'not_found' ? 404 : 409
        );
      }

      logger.info(`Identity form download recorded for claim: ${claimId}`);

      return c.json({
        success: true,
        message: 'Identity form download recorded',
      });
    } catch (error) {
      logger.error('Record identity form download error:', error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : 'Failed to record download',
        },
        500
      );
    }
  }
);

// ============================================================
// Claim PDF Generation/Download
// ============================================================

// Generate (or regenerate) the combined claim PDF and return a download URL
claims.post(
  '/:id/generate-pdf',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');

      // bAV cash-out claims get the Abfindung package, everything else the
      // VBL L203 package.
      const existing = await ClaimsApplicationService.getClaim(
        claimId,
        user.id
      );
      if (!existing) {
        return c.json({ success: false, error: 'Claim not found' }, 404);
      }
      let pdfS3Key: string;
      if (existing.pensionType === 'private') {
        const { BavLetterPackageService } =
          await import('../services/bav-letters');
        ({ pdfS3Key } = await BavLetterPackageService.generateAndStoreForClaim(
          claimId,
          user.id
        ));
      } else {
        ({ pdfS3Key } = await ClaimPdfService.generateAndStoreForClaim(
          claimId,
          user.id
        ));
      }
      const downloadUrl = await getPresignedUrl(pdfS3Key);

      logger.info(`Claim PDF generated: ${claimId} for user: ${user.id}`);

      return c.json({
        success: true,
        data: { pdfS3Key, downloadUrl },
      });
    } catch (error) {
      logger.error('Generate claim PDF error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to generate claim PDF';
      let status: 400 | 404 | 500 = 500;
      if (
        error instanceof Error &&
        error.message.startsWith('Claim not found')
      ) {
        status = 404;
      } else if (
        error instanceof Error &&
        (error.message.includes('missing') ||
          error.message.startsWith('Cannot generate'))
      ) {
        status = 400;
      }
      return c.json(
        {
          success: false,
          error: message,
          details: message,
        },
        status
      );
    }
  }
);

// Get a presigned download URL for the already-generated claim PDF
claims.get('/:id/pdf', authMiddleware, validateUuidParams('id'), async (c) => {
  try {
    const user = c.get('user');
    const claimId = c.req.param('id');

    const claim = await ClaimsApplicationService.getClaim(claimId, user.id);

    if (!claim) {
      return c.json(
        {
          success: false,
          error: 'Claim not found',
        },
        404
      );
    }

    if (!claim.pdfS3Key) {
      return c.json(
        {
          success: false,
          error: 'PDF not generated yet',
        },
        404
      );
    }

    const downloadUrl = await getPresignedUrl(claim.pdfS3Key);

    return c.json({
      success: true,
      data: { downloadUrl },
    });
  } catch (error) {
    logger.error('Get claim PDF error:', error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to get claim PDF',
      },
      500
    );
  }
});

// Form A1002 (certificate of life and nationality) for the client's own DRV
// refund claim, Part A pre-filled; the client has it certified and uploads
// it on the identity-confirmation step.
claims.get(
  '/:id/forms/a1002',
  authMiddleware,
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const form = await buildClientA1002(c.req.param('id') as string, user.id);
      return new Response(Buffer.from(form.bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${form.fileName}"`,
          'Cache-Control': 'private, no-store',
        },
      });
    } catch (error) {
      if (error instanceof ClientA1002Error) {
        return c.json({ success: false, error: error.message }, error.status);
      }
      logger.error('A1002 form error:', error);
      return c.json(
        { success: false, error: 'Failed to generate form A1002' },
        500
      );
    }
  }
);

// "Has anything changed?" and "Resend email" of the identity step.
claims.route('/', identityStepRoutes);
claims.route('/', intakeCheckRoutes);
// "I need help" and "I need more time" beside the certificate.
claims.route('/', identityQuestionRoutes);

export default claims;
