import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { logger, toErrorMeta } from '../utils/logger';
import { authMiddleware } from '../middleware/auth';
import { adminMiddleware } from '../middleware/admin';
import {
  denyWithout,
  requireCapability,
  staffRoleOf,
} from '../middleware/roles';
import { ContractWithdrawalService } from '../services/contract-withdrawal';
import { ClosedCaseError, ClosedCasesService } from '../services/closed-cases';
import { portalClientIp } from '../services/totp/portal-guard';
import { can } from '../utils/staff-roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { CLAIM_HOLDS, ClaimsListService } from '../services/claims-list';
import { LIST_ONLY_FILTERS } from '../services/claims-list/filters';
import { CLAIM_VIEWS, CLOSED_KINDS } from '../services/claims-list/rule';
import {
  ClaimCompletionError,
  completeGprClaim,
} from '../services/claim-completion';
import { ClaimsApplicationService } from '../services/claims-application';
import {
  CLAIM_CASE_TYPES,
  CLAIM_HANDLING_ROUTES,
  CLAIM_PAYOUT_TARGETS,
  CLAIM_SUBMISSION_HOLDS,
} from '../drizzle/schema/claims';
import { claimLetters } from './drv-letters-admin';
import { getPresignedUrl } from '../utils/s3';
import { ClientUpdatesService } from '../services/client-updates';
import { LawFirmService } from '../services/law-firm';
import {
  isReleasedByPersonOnly,
  releaseByPerson,
} from '../services/firm-release';
import { PayoutFlowService } from '../services/payout-flow';
import { withMaskedClaimBank } from '../services/payout-flow/release-detail';
import { AdminOverviewService } from '../services/admin-overview';
import { directFilingRefusal } from '../services/direct-filing';
import {
  FOLLOW_UP_LISTS,
  FOLLOW_UP_RANGES,
  FollowUpsService,
  type FollowUpList,
  type FollowUpRange,
} from '../services/follow-ups';
import { BavProviderService } from '../services/bav-letters/providers';
import {
  V0901AnswersError,
  V0901AnswersService,
} from '../services/v0901-answers-admin';
import { v0901AnswersSchema } from '../services/drv-pack/v0901-answers';
import {
  DrvPackDataError,
  DrvPackDataService,
  drvPackDataSchema,
} from '../services/drv-pack-data-admin';
import { LAW_FIRM_MEMBER_ROLES } from '../drizzle/schema/shared';
import {
  AbmeldungAdminError,
  AbmeldungAdminService,
} from '../services/abmeldung-admin';
import { deregistrationChargeOf } from '../services/deregistration-charge';
import {
  ClientDetailsError,
  ClientDetailsService,
  clientDetailsSchema,
} from '../services/client-details-admin';
import { claimFileForStaff } from '../services/claim-document-versions';
import { getLateSpouse, LateSpouseError } from '../services/late-spouse-admin';

const admin = new Hono();

// All routes require auth + admin
admin.use('*', authMiddleware, adminMiddleware);
admin.route('/', claimLetters);

// ============================================================
// Dashboard Stats
// ============================================================

admin.get('/stats', async (c) => {
  try {
    const stats = await ClaimsApplicationService.getClaimStats();
    return c.json({ success: true, stats });
  } catch (error) {
    logger.error('Admin stats error:', error);
    return c.json({ success: false, error: 'Failed to get stats' }, 500);
  }
});

// ============================================================
// Ops home: needs attention + recent activity
// ============================================================

admin.get('/overview', async (c) => {
  try {
    const overview = await AdminOverviewService.getOverview();
    return c.json({ success: true, ...overview });
  } catch (error) {
    logger.error('Admin overview error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load overview' }, 500);
  }
});

// ============================================================
// Claims List
// ============================================================

admin.get('/claims', async (c) => {
  try {
    const status = c.req.query('status') || undefined;
    const handlingRoute = c.req.query('handlingRoute') || undefined;
    const pensionType = c.req.query('pensionType') || undefined;
    const caseTypeRaw = c.req.query('caseType');
    const caseType = (CLAIM_CASE_TYPES as readonly string[]).includes(
      caseTypeRaw ?? ''
    )
      ? caseTypeRaw
      : undefined;
    const holdRaw = c.req.query('submissionHold') ?? '';
    const submissionHold =
      holdRaw === 'any' ||
      (CLAIM_SUBMISSION_HOLDS as readonly string[]).includes(holdRaw)
        ? holdRaw
        : undefined;
    const reviewRaw = c.req.query('reviewStatus') ?? '';
    const reviewStatus = [
      'open',
      'pending',
      'changes_requested',
      'approved',
    ].includes(reviewRaw)
      ? reviewRaw
      : undefined;
    const search = (c.req.query('search') || '').slice(0, 100) || undefined;
    const sortRaw = c.req.query('sort');
    const sort =
      sortRaw === 'submittedAt' ||
      sortRaw === 'updatedAt' ||
      sortRaw === 'createdAt' ||
      sortRaw === 'next'
        ? sortRaw
        : undefined;
    const dir = c.req.query('dir') === 'asc' ? 'asc' : 'desc';
    const pageRaw = parseInt(c.req.query('page') || '1', 10);
    const page = Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
    const limitRaw = parseInt(c.req.query('limit') || '20', 10);
    const limit = Number.isInteger(limitRaw)
      ? Math.min(100, Math.max(1, limitRaw))
      : 20;

    const one = <T extends string>(name: string, of: readonly T[]) =>
      of.find((v) => v === c.req.query(name));
    const text = (name: string) =>
      (c.req.query(name) || '').slice(0, 300) || undefined;

    const result = await ClaimsListService.list({
      view: one('view', CLAIM_VIEWS),
      listOnly: one('listOnly', LIST_ONLY_FILTERS),
      intake: one('intake', ['only', 'without']),
      closedAs: one('closedAs', [...CLOSED_KINDS, 'open_points']),
      hold: one('hold', CLAIM_HOLDS),
      office: text('office'),
      owner: text('owner'),
      status,
      handlingRoute,
      pensionType,
      caseType,
      submissionHold,
      reviewStatus,
      search,
      sort,
      dir,
      page,
      limit,
    });

    return c.json({ success: true, ...result });
  } catch (error) {
    logger.error('Admin claims list error:', error);
    return c.json({ success: false, error: 'Failed to get claims' }, 500);
  }
});

// ============================================================
// Claim Detail
// ============================================================

admin.get('/claims/:id', validateUuidParams('id'), async (c) => {
  try {
    const claimId = c.req.param('id');

    const [claim, documents, workflow, userInfo, withdrawal, closedCase] =
      await Promise.all([
        ClaimsApplicationService.getClaimAsAdmin(claimId),
        ClaimsApplicationService.getClaimDocumentsAsAdmin(claimId),
        ClaimsApplicationService.getWorkflowHistoryAsAdmin(claimId),
        ClaimsApplicationService.getClaimUserInfo(claimId),
        ContractWithdrawalService.view(claimId),
        ClosedCasesService.view(claimId),
      ]);

    if (!claim) {
      return c.json({ success: false, error: 'Claim not found' }, 404);
    }

    return c.json({
      success: true,
      claim: withMaskedClaimBank(claim),
      documents,
      workflow,
      userInfo,
      withdrawal,
      closedCase,
    });
  } catch (error) {
    logger.error('Admin claim detail error:', error);
    return c.json({ success: false, error: 'Failed to get claim' }, 500);
  }
});

// ============================================================
// Closed case: give case managers their ordinary access back for this one
// claim, and end that again (services/closed-cases.ts). Managers only.
// ============================================================

admin.post(
  '/claims/:id/closed-access',
  validateUuidParams('id'),
  requireCapability('closed_cases.manage'),
  async (c) => {
    const parsed = z
      .object({ reason: z.string().trim().min(1).max(1000) })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ success: false, error: 'Give the reason.' }, 400);
    try {
      const closedCase = await ClosedCasesService.restore(
        c.req.param('id') as string,
        parsed.data.reason,
        { id: c.get('user').id, ipAddress: portalClientIp(c) }
      );
      return c.json({ success: true, closedCase });
    } catch (error) {
      return closedAccessFail(c, error);
    }
  }
);

admin.delete(
  '/claims/:id/closed-access',
  validateUuidParams('id'),
  requireCapability('closed_cases.manage'),
  async (c) => {
    try {
      await ClosedCasesService.end(c.req.param('id') as string, {
        id: c.get('user').id,
        ipAddress: portalClientIp(c),
      });
      return c.json({ success: true });
    } catch (error) {
      return closedAccessFail(c, error);
    }
  }
);

function closedAccessFail(c: Context, error: unknown) {
  if (error instanceof ClosedCaseError)
    return c.json({ success: false, error: error.message }, error.status);
  logger.error('Closed case access error:', error);
  return c.json({ success: false, error: 'Failed to change the access' }, 500);
}

// ============================================================
// Claim Documents
// ============================================================

admin.get('/claims/:id/documents', validateUuidParams('id'), async (c) => {
  try {
    const claimId = c.req.param('id');
    const documents =
      await ClaimsApplicationService.getClaimDocumentsAsAdmin(claimId);

    return c.json({ success: true, documents });
  } catch (error) {
    logger.error('Admin claim documents error:', error);
    return c.json({ success: false, error: 'Failed to get documents' }, 500);
  }
});

// Extra documents ops attach to a bAV claim (multipart: file, note?). They
// are merged after the standard enclosures on the next package
// regeneration (POST /claims/:id/package/regenerate).
admin.post('/claims/:id/documents', validateUuidParams('id'), async (c) => {
  try {
    const user = c.get('user');
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || !(file instanceof File)) {
      return c.json({ success: false, error: 'No file provided' }, 400);
    }
    const note = form.get('note');
    // 'provider_form': the completed application form of a provider
    // refund without a fillable form (KVBW ZVK); default an extra.
    const role =
      form.get('role') === 'provider_form' ? 'provider_form' : 'bav_extra';
    const document = await ClaimsApplicationService.attachExtraDocument(
      c.req.param('id'),
      user.id,
      file,
      typeof note === 'string' ? note.slice(0, 1000) : null,
      role
    );
    return c.json({ success: true, document }, 201);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to attach document';
    const statusCode = message.startsWith('Invalid')
      ? 400
      : message === 'Claim not found'
        ? 404
        : 500;
    if (statusCode === 500) logger.error('Admin attach document error:', error);
    return c.json({ success: false, error: message }, statusCode);
  }
});

admin.delete(
  '/claims/:id/documents/:docId',
  validateUuidParams('id', 'docId'),
  async (c) => {
    try {
      const user = c.get('user');
      const removed = await ClaimsApplicationService.removeExtraDocument(
        c.req.param('id'),
        c.req.param('docId'),
        user.id
      );
      if (!removed) {
        return c.json(
          { success: false, error: 'Extra document not found' },
          404
        );
      }
      return c.json({ success: true });
    } catch (error) {
      logger.error('Admin remove document error:', error);
      return c.json(
        { success: false, error: 'Failed to remove document' },
        500
      );
    }
  }
);

// ============================================================
// Document Download (pre-signed URL)
// ============================================================

admin.get(
  '/claims/:id/documents/:docId/download',
  validateUuidParams('id', 'docId'),
  async (c) => {
    try {
      const documentId = c.req.param('docId');

      // Scoped to the claim in the URL: a document id from another claim
      // is not served here.
      const doc =
        (await ClaimsApplicationService.getDocumentForDownload(
          documentId,
          c.req.param('id')
        )) ??
        // An earlier version, or sent for a request.
        (await claimFileForStaff(c.req.param('id'), documentId));
      if (!doc) {
        return c.json({ success: false, error: 'Document not found' }, 404);
      }
      // The signed payment instruction shows the client's full account.
      if (doc.documentRole.startsWith('zahlungserklaerung')) {
        const denied = await denyWithout(c, 'payout.bank_details');
        if (denied) return denied;
        await PayoutFlowService.audit(
          { id: c.get('user').id },
          'payout_instruction_opened',
          c.req.param('id') as string,
          { documentId }
        );
      }

      const url = await getPresignedUrl(doc.s3Key);

      return c.json({
        success: true,
        downloadUrl: url,
        fileName: doc.fileName,
        fileType: doc.fileType,
      });
    } catch (error) {
      logger.error('Admin document download error:', error);
      return c.json(
        { success: false, error: 'Failed to generate download URL' },
        500
      );
    }
  }
);

// ============================================================
// Workflow History
// ============================================================

admin.get('/claims/:id/workflow', validateUuidParams('id'), async (c) => {
  try {
    const claimId = c.req.param('id');
    const history =
      await ClaimsApplicationService.getWorkflowHistoryAsAdmin(claimId);

    return c.json({ success: true, history });
  } catch (error) {
    logger.error('Admin workflow history error:', error);
    return c.json(
      { success: false, error: 'Failed to get workflow history' },
      500
    );
  }
});

// ============================================================
// Status Update
// ============================================================

const updateStatusSchema = z.object({
  status: z.enum(['processing', 'completed', 'rejected']),
  note: z.string().max(1000).optional(),
  // GPR: the key of the list of changes the manager checked.
  confirmedChanges: z.string().max(64).optional(),
});

admin.put(
  '/claims/:id/status',
  validateUuidParams('id'),
  zValidator('json', updateStatusSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const { status, note, confirmedChanges } = c.req.valid('json');

      let gprCompletion = false;
      if (status !== 'processing') {
        // GPR: closed with a reason, by whom may decide it.
        const target = await ClaimsApplicationService.getClaimAsAdmin(claimId);
        gprCompletion =
          target?.caseType === 'drv_refund' && status === 'completed';
        if (target?.caseType === 'drv_refund' && status === 'rejected')
          return c.json(
            {
              success: false,
              error:
                'A GPR claim is closed under “Eligibility” on the claim page. Please request an eligibility review there.',
              code: 'use_eligibility_review',
            },
            409
          );
      }

      if (gprCompletion) {
        const denied = await denyWithout(c, 'claims.decide');
        if (denied) return denied;
      }

      const claim = gprCompletion
        ? await completeGprClaim(claimId, user.id, note, confirmedChanges)
        : await ClaimsApplicationService.updateClaimStatus(
            claimId,
            status,
            user.id,
            note
          );

      return c.json({ success: true, claim: withMaskedClaimBank(claim) });
    } catch (error) {
      if (error instanceof ClaimCompletionError)
        return c.json(
          {
            success: false,
            error: error.message,
            code: error.code,
            ...error.confirm,
          },
          error.status
        );
      logger.error('Admin status update error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to update status';
      const statusCode = message.includes('Invalid transition') ? 400 : 500;
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

// ============================================================
// Generated package (letter PDF)
// ============================================================

// Presigned URL for the claim's generated package (VBL or bAV), for ops
// to check it or hand it to the law firm.
admin.get('/claims/:id/package', validateUuidParams('id'), async (c) => {
  try {
    const claimId = c.req.param('id');
    const claim = await ClaimsApplicationService.getClaimAsAdmin(claimId);
    if (!claim) {
      return c.json({ success: false, error: 'Claim not found' }, 404);
    }
    if (!claim.pdfS3Key) {
      return c.json(
        { success: false, error: 'No package has been generated yet' },
        404
      );
    }
    const downloadUrl = await getPresignedUrl(claim.pdfS3Key);
    return c.json({ success: true, pdfS3Key: claim.pdfS3Key, downloadUrl });
  } catch (error) {
    logger.error('Admin package download error:', error);
    return c.json({ success: false, error: 'Failed to get package' }, 500);
  }
});

// Regenerate the claim package (e.g. after ops changed the handling route,
// the recipient address or the claimant's data): the bAV Abfindung package
// or the VBL L203. Refused (400) while the data is incomplete. A claim
// waiting for provider data or after a failed build continues where
// submission stopped (hold cleared; on direct handling the package goes to
// the lettershop once). DRV refund packs are built at the firm's download.
admin.post(
  '/claims/:id/package/regenerate',
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const claim = await ClaimsApplicationService.getClaimAsAdmin(claimId);
      if (!claim) {
        return c.json({ success: false, error: 'Claim not found' }, 404);
      }
      if (claim.caseType === 'vbl_refund') {
        const result = await ClaimsApplicationService.completeVblPackage(
          claimId,
          user.id
        );
        const downloadUrl = await getPresignedUrl(result.pdfS3Key);
        return c.json({
          success: true,
          pdfS3Key: result.pdfS3Key,
          downloadUrl,
          templateId: null,
          signer: null,
          copyS3Key: null,
          missingPlaceholders: [],
          sentToLettershop: result.sentToLettershop,
        });
      }
      if (claim.caseType !== 'bav_cashout') {
        return c.json(
          {
            success: false,
            error:
              'DRV refund packs are generated when the law firm downloads the case',
          },
          400
        );
      }
      const result = await ClaimsApplicationService.completeBavPackage(
        claimId,
        user.id,
        { throwOnError: true }
      );
      const downloadUrl = await getPresignedUrl(result.pdfS3Key!);
      return c.json({
        success: true,
        pdfS3Key: result.pdfS3Key,
        downloadUrl,
        templateId: result.templateId,
        signer: result.signer,
        copyS3Key: result.copyS3Key ?? null,
        missingPlaceholders: result.missingPlaceholders,
        sentToLettershop: result.sentToLettershop,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to regenerate package';
      const statusCode =
        message.startsWith('Cannot generate') || message.startsWith('Invalid')
          ? 400
          : 500;
      if (statusCode === 500) {
        logger.error('Admin package regenerate error:', error);
      }
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

// Ops enter the bAV letter recipient (client answer 15 Sep 2026: provider
// data is added per case by the admin and reused). Optionally saved to the
// provider matrix; a submitted claim then gets its package generated.
const bavRecipientSchema = z.object({
  addresseeType: z.enum(['employer', 'provider']),
  name: z.string().trim().min(1).max(255),
  department: z.string().trim().max(255).nullable().optional(),
  // Optional: large-customer postal codes (VBL "76240 Karlsruhe") have none.
  street: z.string().trim().max(255).nullable().optional(),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  country: z.string().trim().max(100).nullable().optional(),
  reference: z.string().trim().max(100).nullable().optional(),
  saveToProviderMatrix: z.boolean().optional(),
});

/** JSON body parsed with a schema (no zValidator: see the tsc note). */
async function parseJsonBody<T extends z.ZodTypeAny>(c: any, schema: T) {
  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    body = null;
  }
  return schema.safeParse(body) as z.SafeParseReturnType<unknown, z.infer<T>>;
}

admin.put('/claims/:id/bav-recipient', validateUuidParams('id'), async (c) => {
  try {
    const user = c.get('user');
    const parsed = await parseJsonBody(c, bavRecipientSchema);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: 'Invalid recipient',
          details: parsed.error.flatten(),
        },
        400
      );
    }
    const result = await ClaimsApplicationService.updateBavRecipientAsAdmin(
      c.req.param('id') as string,
      user.id,
      // '' is stored as NULL (no street line on the letter).
      { ...parsed.data, street: parsed.data.street ?? '' }
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to save recipient';
    const statusCode = message.startsWith('Invalid')
      ? 400
      : message === 'Claim not found'
        ? 404
        : 500;
    if (statusCode === 500) logger.error('Admin bAV recipient error:', error);
    return c.json({ success: false, error: message }, statusCode);
  }
});

// bAV letter settings (owner spec 29 Oct 2026): claim status Vested /
// Non-Vested (null = derived from the DRV refund answer) and the
// non-vested application title. GET returns the selected template, the
// attachment list and every missing field; PUT saves and, before
// submission, regenerates the pack.
const bavLetterSettingsSchema = z.object({
  status: z.enum(['vested', 'non_vested']).nullable(),
  applicationTitle: z.string().trim().max(255).nullable().optional(),
});

function bavLetterSettingsError(c: any, error: unknown) {
  const message =
    error instanceof Error ? error.message : 'Failed to load letter settings';
  const statusCode = message.startsWith('Invalid')
    ? 400
    : message === 'Claim not found'
      ? 404
      : 500;
  if (statusCode === 500)
    logger.error('Admin bAV letter settings error:', error);
  return c.json({ success: false, error: message }, statusCode);
}

admin.get(
  '/claims/:id/bav-letter-settings',
  validateUuidParams('id'),
  async (c) => {
    try {
      const { BavLetterPackageService } =
        await import('../services/bav-letters');
      const preview = await BavLetterPackageService.previewForClaim(
        c.req.param('id') as string
      );
      return c.json({ success: true, settings: preview });
    } catch (error) {
      return bavLetterSettingsError(c, error);
    }
  }
);

admin.put(
  '/claims/:id/bav-letter-settings',
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const parsed = await parseJsonBody(c, bavLetterSettingsSchema);
      if (!parsed.success) {
        return c.json(
          {
            success: false,
            error: 'Invalid settings',
            details: parsed.error.flatten(),
          },
          400
        );
      }
      const { BavLetterPackageService } =
        await import('../services/bav-letters');
      const result = await BavLetterPackageService.updateLetterSettings(
        c.req.param('id') as string,
        user.id,
        {
          status: parsed.data.status,
          applicationTitle: parsed.data.applicationTitle ?? null,
        }
      );
      return c.json({
        success: true,
        settings: result.preview,
        regenerated: result.regenerated,
        regenerationError: result.regenerationError,
        signedContentChanged: result.signedContentChanged,
      });
    } catch (error) {
      return bavLetterSettingsError(c, error);
    }
  }
);

// V0901 answers 5.1/6.1/6.3/8.1 per case (owner answer, 20 Oct 2026).
// Body: { [key]: true | false | null } — null resets to the default.
admin.get('/claims/:id/v0901-answers', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      ...(await V0901AnswersService.get(c.req.param('id') as string)),
    });
  } catch (error) {
    if (error instanceof V0901AnswersError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin V0901 answers error', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load answers' }, 500);
  }
});

admin.put('/claims/:id/v0901-answers', validateUuidParams('id'), async (c) => {
  try {
    const parsed = await parseJsonBody(c, v0901AnswersSchema);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: 'Invalid answers',
          details: parsed.error.flatten(),
        },
        400
      );
    }
    return c.json({
      success: true,
      ...(await V0901AnswersService.update(
        c.req.param('id') as string,
        c.get('user').id,
        parsed.data
      )),
    });
  } catch (error) {
    if (error instanceof V0901AnswersError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin V0901 answers update error', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to save answers' }, 500);
  }
});

// DRV pack data ops complete on a GPR case (VSNR, sex, contribution
// months, move-out date, last German address) until the pack is frozen.
// Follow-up lists: dated actions pulled out of the cases. ?list=office
// (pension office) | client (client updates and tasks); ?range=due
// (overdue + today) | week | all; ?owner=<key from `owners`>. `counts` are
// the rows of both lists for that range and owner.
admin.get('/follow-ups', async (c) => {
  const list = c.req.query('list') ?? 'office';
  const range = c.req.query('range') ?? 'due';
  if (
    !(FOLLOW_UP_LISTS as readonly string[]).includes(list) ||
    !(FOLLOW_UP_RANGES as readonly string[]).includes(range)
  ) {
    return c.json({ success: false, error: 'Unknown list or range' }, 400);
  }
  try {
    return c.json({
      success: true,
      ...(await FollowUpsService.list(
        list as FollowUpList,
        range as FollowUpRange,
        new Date(),
        {
          caller: !can(await staffRoleOf(c), 'cases.work'),
          owner: c.req.query('owner') || undefined,
          callerId: c.get('user').id,
        }
      )),
    });
  } catch (error) {
    logger.error('Admin follow-ups error', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load follow-ups' }, 500);
  }
});

admin.get('/follow-ups/counts', async (c) => {
  try {
    const due = await FollowUpsService.dueCounts(new Date(), {
      caller: !can(await staffRoleOf(c), 'cases.work'),
      callerId: c.get('user').id,
    });
    return c.json({ success: true, due });
  } catch (error) {
    logger.error('Admin follow-up counts error', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to count follow-ups' }, 500);
  }
});

admin.get('/claims/:id/drv-pack-data', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      ...(await DrvPackDataService.get(c.req.param('id') as string)),
    });
  } catch (error) {
    if (error instanceof DrvPackDataError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin DRV pack data error', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load pack data' }, 500);
  }
});

admin.put('/claims/:id/drv-pack-data', validateUuidParams('id'), async (c) => {
  try {
    const parsed = await parseJsonBody(c, drvPackDataSchema);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? 'Invalid DRV pack data',
          details: parsed.error.flatten(),
        },
        400
      );
    }
    return c.json({
      success: true,
      ...(await DrvPackDataService.update(
        c.req.param('id') as string,
        c.get('user').id,
        parsed.data
      )),
    });
  } catch (error) {
    if (error instanceof DrvPackDataError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin DRV pack data update error', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to save pack data' }, 500);
  }
});

// Ops attach the client's deregistration certificate to a GPR case
// (multipart: file). OCR fills the pack's empty German address and
// move-out date; the client can download the file in their account.
admin.post('/claims/:id/abmeldung', validateUuidParams('id'), async (c) => {
  try {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || !(file instanceof File)) {
      return c.json({ success: false, error: 'No file provided' }, 400);
    }
    const result = await AbmeldungAdminService.attach(
      c.req.param('id') as string,
      c.get('user').id,
      file,
      form.get('paidService') === 'true'
    );
    return c.json({ success: true, ...result }, 201);
  } catch (error) {
    if (error instanceof AbmeldungAdminError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin Abmeldung upload error', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Failed to attach the certificate' },
      500
    );
  }
});

// Is the EUR 50 missing for a deregistration the client ordered or ATLAES did?
admin.get(
  '/claims/:id/deregistration-charge',
  validateUuidParams('id'),
  async (c) => {
    try {
      const charge = await deregistrationChargeOf(c.req.param('id') as string);
      return c.json({ success: true, charge });
    } catch (error) {
      logger.error('Admin deregistration charge error', toErrorMeta(error));
      return c.json(
        { success: false, error: 'Failed to check the deregistration charge' },
        500
      );
    }
  }
);

// Surviving-spouse claims: the late spouse's confirmed details next to what
// the documents say. `applicable: false` for every other claim.
admin.get('/claims/:id/late-spouse', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      ...(await getLateSpouse(c.req.param('id') as string)),
    });
  } catch (error) {
    if (error instanceof LateSpouseError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin late spouse error', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Failed to load the late spouse’s details' },
      500
    );
  }
});

// Client contact details ops change when the client reports a move or a
// new e-mail/phone (clients cannot after submitting).
admin.get('/claims/:id/client-details', validateUuidParams('id'), async (c) => {
  try {
    return c.json({
      success: true,
      ...(await ClientDetailsService.get(c.req.param('id') as string)),
    });
  } catch (error) {
    if (error instanceof ClientDetailsError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin client details error', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Failed to load client details' },
      500
    );
  }
});

admin.put('/claims/:id/client-details', validateUuidParams('id'), async (c) => {
  try {
    const parsed = await parseJsonBody(c, clientDetailsSchema);
    if (!parsed.success) {
      return c.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message ?? 'Invalid client details',
          details: parsed.error.flatten(),
        },
        400
      );
    }
    return c.json({
      success: true,
      ...(await ClientDetailsService.update(
        c.req.param('id') as string,
        c.get('user').id,
        parsed.data
      )),
    });
  } catch (error) {
    if (error instanceof ClientDetailsError) {
      return c.json({ success: false, error: error.message }, error.status);
    }
    logger.error('Admin client details update error', toErrorMeta(error));
    return c.json(
      { success: false, error: 'Failed to save client details' },
      500
    );
  }
});

// Ops close a submission hold handled outside the system (a VddB/VddKO
// claim submitted by hand, a package problem solved otherwise).
const resolveHoldSchema = z.object({
  note: z.string().trim().min(1).max(1000),
});

admin.post(
  '/claims/:id/submission-hold/resolve',
  validateUuidParams('id'),
  async (c) => {
    try {
      const user = c.get('user');
      const parsed = await parseJsonBody(c, resolveHoldSchema);
      if (!parsed.success) {
        return c.json(
          { success: false, error: 'Invalid hold: a note is required' },
          400
        );
      }
      const claim = await ClaimsApplicationService.resolveSubmissionHold(
        c.req.param('id') as string,
        user.id,
        parsed.data.note
      );
      return c.json({ success: true, claim: withMaskedClaimBank(claim) });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to resolve hold';
      const statusCode = message.startsWith('Invalid')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      if (statusCode === 500) logger.error('Admin hold resolve error:', error);
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

const notEffectiveSchema = z.object({
  reason: z.string().trim().min(1).max(1000),
});

/**
 * The client's withdrawal was not effective (e.g. after the 14 days): the
 * claim goes on, to the firm and to its payout. Managers only, with the
 * capability that also lifts a payout stop.
 */
admin.post(
  '/claims/:id/withdrawal/not-effective',
  validateUuidParams('id'),
  async (c) => {
    try {
      const denied = await denyWithout(
        c,
        'payout_hold.release',
        'A withdrawal recorded as not effective reopens the filing and the payout.'
      );
      if (denied) return denied;
      const parsed = await parseJsonBody(c, notEffectiveSchema);
      if (!parsed.success) {
        return c.json({ success: false, error: 'A reason is required' }, 400);
      }
      const claimId = c.req.param('id') as string;
      await ContractWithdrawalService.markNotEffective(
        claimId,
        c.get('user'),
        parsed.data.reason
      );
      return c.json({
        success: true,
        withdrawal: await ContractWithdrawalService.view(claimId),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to save the decision';
      const statusCode = message.startsWith('Invalid')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      if (statusCode === 500)
        logger.error('Admin withdrawal error:', toErrorMeta(error));
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

// ============================================================
// bAV payout on the Anderkonto + fee split (client answer item 5)
// ============================================================

const bavPayoutSchema = z.object({
  amountEur: z.number().positive().max(10_000_000),
  valueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'valueDate: YYYY-MM-DD'),
});

admin.post(
  '/claims/:id/bav-payout',
  validateUuidParams('id'),
  zValidator('json', bavPayoutSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const result = await ClaimsApplicationService.recordBavPayout(
        c.req.param('id'),
        user.id,
        c.req.valid('json')
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to record payout';
      const statusCode = message.startsWith('Invalid')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      if (statusCode === 500) logger.error('Admin bAV payout error:', error);
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

// Year-end settlement list: small-refund cases where no law-firm fee was
// deducted. `year` defaults to the current year.
admin.get(
  '/bav/settlement-list',
  requireCapability('finance.view'),
  async (c) => {
    try {
      const yearRaw = parseInt(c.req.query('year') || '', 10);
      const year =
        Number.isInteger(yearRaw) && yearRaw >= 2000 && yearRaw <= 2100
          ? yearRaw
          : new Date().getFullYear();
      const list = await ClaimsApplicationService.getBavSettlementList(year);
      return c.json({ success: true, ...list });
    } catch (error) {
      logger.error('Admin settlement list error:', error);
      return c.json(
        { success: false, error: 'Failed to load settlement list' },
        500
      );
    }
  }
);

// ============================================================
// bAV provider matrix (client answer item 7)
// ============================================================

const bavProviderSchema = z.object({
  name: z.string().trim().min(1).max(255),
  shortName: z.string().trim().max(60).nullable().optional(),
  defaultAddresseeType: z.enum(['employer', 'provider']).nullable().optional(),
  department: z.string().max(255).nullable().optional(),
  street: z.string().max(255).nullable().optional(),
  postalCode: z.string().max(20).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  country: z.string().max(100).nullable().optional(),
  requiresBankAddress: z.boolean().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

function providerError(c: any, error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  const statusCode = message.startsWith('Invalid') ? 400 : 500;
  if (statusCode === 500) logger.error(`${fallback}:`, error);
  return c.json({ success: false, error: message }, statusCode);
}

admin.get('/bav/providers', async (c) => {
  try {
    const providers = await BavProviderService.list();
    return c.json({ success: true, providers });
  } catch (error) {
    return providerError(c, error, 'Failed to list providers');
  }
});

admin.post(
  '/bav/providers',
  zValidator('json', bavProviderSchema),
  async (c) => {
    try {
      const provider = await BavProviderService.create(c.req.valid('json'));
      return c.json({ success: true, provider }, 201);
    } catch (error) {
      return providerError(c, error, 'Failed to create provider');
    }
  }
);

admin.put(
  '/bav/providers/:id',
  validateUuidParams('id'),
  zValidator('json', bavProviderSchema),
  async (c) => {
    try {
      const provider = await BavProviderService.update(
        c.req.param('id'),
        c.req.valid('json')
      );
      if (!provider) {
        return c.json({ success: false, error: 'Provider not found' }, 404);
      }
      return c.json({ success: true, provider });
    } catch (error) {
      return providerError(c, error, 'Failed to update provider');
    }
  }
);

admin.delete('/bav/providers/:id', validateUuidParams('id'), async (c) => {
  try {
    const removed = await BavProviderService.remove(c.req.param('id'));
    if (!removed) {
      return c.json({ success: false, error: 'Provider not found' }, 404);
    }
    return c.json({ success: true });
  } catch (error) {
    return providerError(c, error, 'Failed to delete provider');
  }
});

// ============================================================
// Handling Route (direct vs law firm)
// ============================================================

const updateRoutingSchema = z.object({
  handlingRoute: z.enum(CLAIM_HANDLING_ROUTES),
  payoutTarget: z.enum(CLAIM_PAYOUT_TARGETS).nullable().optional(),
  lawFirmRef: z.string().max(100).nullable().optional(),
  note: z.string().max(1000).optional(),
});

admin.put(
  '/claims/:id/routing',
  validateUuidParams('id'),
  zValidator('json', updateRoutingSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const input = c.req.valid('json');

      const refused = await directFilingRefusal(claimId, input.handlingRoute);
      if (refused) return c.json({ success: false, error: refused }, 409);
      const claim = await ClaimsApplicationService.setHandlingRoute(
        claimId,
        user.id,
        input
      );

      return c.json({ success: true, claim: withMaskedClaimBank(claim) });
    } catch (error) {
      logger.error('Admin routing update error:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to update routing';
      const statusCode = message.includes('Invalid routing')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

// Law-firm release / re-release (platform brief 2026-09-16) and the
// overdue-submission check (call daily from a scheduler).
admin.post(
  '/claims/:id/law-firm/release',
  validateUuidParams('id'),
  requireCapability('claims.release'),
  async (c) => {
    try {
      const user = c.get('user');
      const id = c.req.param('id') as string;
      if (await isReleasedByPersonOnly(id)) {
        // GPR (services/firm-release.ts). The client is asked for a new
        // A1002 only when the call says so.
        const body = await c.req.json().catch(() => null);
        const result = await releaseByPerson(id, user.id, new Date(), {
          askClient: body?.askClient === true,
        });
        return result.released || result.asked
          ? c.json({ success: true, ...result })
          : c.json({ success: false, error: result.message, ...result }, 409);
      }
      const result = await LawFirmService.releaseToFirm(id, user.id);
      return c.json({ success: true, ...result });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to release case';
      const statusCode = message.startsWith('Invalid')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      if (statusCode === 500) logger.error('Admin release error:', error);
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

admin.post(
  '/claims/:id/law-firm/rerelease',
  validateUuidParams('id'),
  requireCapability('claims.release'),
  async (c) => {
    try {
      const user = c.get('user');
      const result = await LawFirmService.rereleaseToFirm(
        c.req.param('id'),
        user.id
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to re-release case';
      const statusCode = message.startsWith('Invalid')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      if (statusCode === 500) logger.error('Admin re-release error:', error);
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

const postingDateSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(1).max(1000),
});

/** What the correction form has to warn about. */
admin.get(
  '/claims/:id/law-firm/posting-date',
  validateUuidParams('id'),
  async (c) => {
    try {
      const editedDrafts = await ClientUpdatesService.editedPostingDrafts(
        c.req.param('id') as string
      );
      return c.json({ success: true, editedDrafts });
    } catch (error) {
      const missing =
        error instanceof Error && error.message === 'Claim not found';
      if (!missing)
        logger.error('Admin posting date check error:', toErrorMeta(error));
      return c.json(
        {
          success: false,
          error: missing ? 'Claim not found' : 'Failed to check the drafts',
        },
        missing ? 404 : 500
      );
    }
  }
);

/** Corrects the posting date the firm recorded; the firm cannot (ch. 11). */
admin.post(
  '/claims/:id/law-firm/posting-date',
  validateUuidParams('id'),
  async (c) => {
    try {
      const parsed = postingDateSchema.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return c.json(
          { success: false, error: 'A date and a reason are required' },
          400
        );
      }
      const result = await LawFirmService.correctPostingDate(
        c.req.param('id') as string,
        c.get('user'),
        parsed.data
      );
      return c.json({ success: true, ...result });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to correct the date';
      const statusCode = message.startsWith('Invalid')
        ? 400
        : message === 'Claim not found'
          ? 404
          : 500;
      if (statusCode === 500)
        logger.error('Admin posting date error:', toErrorMeta(error));
      return c.json({ success: false, error: message }, statusCode);
    }
  }
);

admin.post('/law-firm/overdue-check', async (c) => {
  try {
    const sent = await LawFirmService.warnOverdueSubmissions();
    return c.json({ success: true, warningsSent: sent });
  } catch (error) {
    logger.error('Overdue check error:', error);
    return c.json({ success: false, error: 'Overdue check failed' }, 500);
  }
});

// ============================================================
// Admin Notes
// ============================================================

const addNoteSchema = z.object({
  note: z.string().min(1).max(2000),
});

admin.post(
  '/claims/:id/notes',
  validateUuidParams('id'),
  zValidator('json', addNoteSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const claimId = c.req.param('id');
      const { note } = c.req.valid('json');

      await ClaimsApplicationService.addAdminNote(claimId, user.id, note);

      return c.json({ success: true, message: 'Note added' });
    } catch (error) {
      logger.error('Admin add note error:', error);
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to add note',
        },
        500
      );
    }
  }
);

// ============================================================
// Law firm: correspondence the firm uploaded, case events
// ============================================================

admin.get('/claims/:id/correspondence', validateUuidParams('id'), async (c) => {
  try {
    const claimId = c.req.param('id');
    const [correspondence, events] = await Promise.all([
      LawFirmService.listCorrespondence(claimId),
      LawFirmService.listCaseEvents(claimId),
    ]);
    return c.json({ success: true, correspondence, events });
  } catch (error) {
    logger.error('Admin correspondence list error:', error);
    return c.json(
      { success: false, error: 'Failed to get correspondence' },
      500
    );
  }
});

admin.get(
  '/claims/:id/correspondence/:corrId/download',
  validateUuidParams('id', 'corrId'),
  async (c) => {
    try {
      const result = await LawFirmService.getCorrespondenceDownload(
        c.req.param('id'),
        c.req.param('corrId'),
        null
      );
      if (!result) {
        return c.json({ success: false, error: 'Not found' }, 404);
      }
      return c.json({ success: true, ...result });
    } catch (error) {
      logger.error('Admin correspondence download error:', error);
      return c.json(
        { success: false, error: 'Failed to generate download URL' },
        500
      );
    }
  }
);

// ============================================================
// Law firms and their members (invitation only)
// ============================================================

admin.get('/law-firms', async (c) => {
  try {
    const firms = await LawFirmService.listFirms();
    return c.json({ success: true, firms });
  } catch (error) {
    logger.error('Admin law firms list error:', error);
    return c.json({ success: false, error: 'Failed to get law firms' }, 500);
  }
});

// Everything under a firm's members (invite, rights, remove): managers only.
admin.use(
  '/law-firms/:id/members/*',
  requireCapability('law_firm_members.manage')
);

admin.get('/law-firms/:id/members', validateUuidParams('id'), async (c) => {
  try {
    const firm = await LawFirmService.getFirm(c.req.param('id'));
    if (!firm) {
      return c.json({ success: false, error: 'Law firm not found' }, 404);
    }
    const members = await LawFirmService.listMembers(firm.id);
    return c.json({ success: true, firm, members });
  } catch (error) {
    logger.error('Admin law firm members error:', error);
    return c.json({ success: false, error: 'Failed to get members' }, 500);
  }
});

const inviteMemberSchema = z.object({
  email: z.string().email(),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  role: z.enum(LAW_FIRM_MEMBER_ROLES).optional(),
  // Payouts are not part of an invitation: a separate, deliberate step.
  rights: z
    .object({
      filing: z.boolean(),
      letters: z.boolean(),
      statements: z.boolean(),
    })
    .partial()
    .strict()
    .optional(),
});

admin.post(
  '/law-firms/:id/members',
  validateUuidParams('id'),
  zValidator('json', inviteMemberSchema),
  async (c) => {
    try {
      const user = c.get('user');
      const member = await LawFirmService.inviteMember(
        c.req.param('id'),
        user.id,
        c.req.valid('json')
      );
      return c.json({ success: true, member }, 201);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to invite member';
      const status = message.startsWith('Invalid')
        ? 400
        : message === 'Law firm not found'
          ? 404
          : 500;
      if (status === 500) logger.error('Admin invite member error:', error);
      return c.json({ success: false, error: message }, status);
    }
  }
);

const memberRightsSchema = z
  .object({
    filing: z.boolean(),
    letters: z.boolean(),
    statements: z.boolean(),
    payouts: z.boolean(),
  })
  .partial()
  .strict()
  .refine((r) => Object.keys(r).length > 0, 'No right given');

admin.patch(
  '/law-firms/:id/members/:memberId/rights',
  validateUuidParams('id', 'memberId'),
  async (c) => {
    const parsed = memberRightsSchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) return c.json(parsed, 400);
    try {
      const member = await LawFirmService.setMemberRights(
        c.req.param('id') as string,
        c.req.param('memberId') as string,
        c.get('user').id,
        parsed.data
      );
      if (!member) {
        return c.json({ success: false, error: 'Member not found' }, 404);
      }
      return c.json({ success: true, member });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.startsWith('Invalid')) {
        return c.json({ success: false, error: message }, 409);
      }
      logger.error('Admin member rights error:', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to save rights' }, 500);
    }
  }
);

admin.delete(
  '/law-firms/:id/members/:memberId',
  validateUuidParams('id', 'memberId'),
  async (c) => {
    try {
      const user = c.get('user');
      const removed = await LawFirmService.removeMember(
        c.req.param('id'),
        c.req.param('memberId'),
        user.id
      );
      if (!removed) {
        return c.json({ success: false, error: 'Member not found' }, 404);
      }
      return c.json({ success: true });
    } catch (error) {
      logger.error('Admin remove member error:', error);
      return c.json({ success: false, error: 'Failed to remove member' }, 500);
    }
  }
);

export default admin;
