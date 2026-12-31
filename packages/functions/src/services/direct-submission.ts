/**
 * Direct client submission of a DRV refund (owner spec "GPR direct
 * route", 29 Oct 2026). Admin workflow on a case whose submission route
 * is "Direct client submission" (handling_route 'direct'):
 *
 *   1. generate  — builds the direct pack (drv-pack/direct-pack) from the
 *                  case data, the client's bank record, the online
 *                  signature and the uploads; stored on the case
 *                  (submission_pack_*) with route 'direct' in the manifest.
 *                  Regenerating replaces it until the pack is released.
 *   2. download  — preview for admin; never marks anything submitted.
 *   3. release   — freezes the completed pack for dispatch. Blocked while
 *                  unsigned, incomplete, superseded by later case changes,
 *                  on hold, or not on the direct route.
 *   4. dispatch  — admin records who sent it, how and the actual
 *                  submission date. This is the "submitted to the DRV"
 *                  event (mirrors the firm saving its posting date): it
 *                  writes the workflow/audit rows and starts the
 *                  client-update clock (ClientUpdatesService.onSubmitted).
 *   5. payment   — the DRV pays the client directly; admin records the
 *                  client's confirmation of receipt (separate from the
 *                  Bescheid, which stays in the payout decision flow).
 *
 * No escrow release, payout queue line or ZE exists on this route
 * (payout-flow / payout-queue refuse them).
 *
 * The same workflow runs for KVBW ZVK, VddB and VddKO refunds (owner spec
 * "Provider refund direct route", 29 Oct 2026; provider-refund/pack):
 * those claims land on the 'manual_submission_required' hold at
 * submission, and recording the dispatch clears it. The GPR client-update
 * engine is not started for them.
 */

import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { getPresignedUrl, uploadFile } from '../utils/s3';
import { auditLogs, documents } from '../drizzle/schema/shared';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { IDENTITY_CHANGE_UNCHECKED } from './claim-review-rules';
import { hasUncheckedChange } from './identity-window/state';
import { signaturesMissing } from './identity-correction-state';
import { syncSignatureTask } from './identity-signature-task';
import {
  drvDirectPackClientFromClaim,
  submissionPackKey,
} from './law-firm-pack';
import { resolveCarrierForPack } from './drv-pack/resolve-carrier';
import {
  buildDirectSubmissionPack,
  DirectPackIncompleteError,
  type DirectPackManifest,
} from './drv-pack/direct-pack';
import {
  SUBMISSION_ROUTE_LABELS,
  submissionRouteOf,
  submittedToDrv,
  type SubmissionRoute,
} from './drv-pack/route';
import {
  OpsSettingsService,
  postalAgentLines,
  type PostalAgent,
} from './ops-settings';
import {
  buildProviderRefundPack,
  directProviderCodeOf,
  ProviderPackIncompleteError,
  providerRefundMapping,
  type ProviderPackManifest,
} from './provider-refund/pack';
import {
  PROVIDER_REFUND_PROVIDERS,
  STAGE_BENEFIT_INFO,
  isStageBenefit,
  stageBenefitsFor,
  type ProviderRefundCode,
  type StageBenefit,
} from './provider-refund/providers';
import { ClaimHoldService } from './claim-holds';
import {
  outOfDateSince,
  packContent,
  packOutOfDate,
} from './document-signing/pack-current';
import { addFirmTask } from './firm-task';
import { held, ownFormFor, type OwnForm } from './manual-application/state';
import { PREPARED_BY_HAND } from './manual-application/rules';
import { keepFirstFiling } from './filings';
import { missingPapersOf } from './orders';
import { openUncheckedUploads } from './unchecked-uploads';
import { isIsoDate, todayBerlin } from './payout-flow/deadlines';

export const DISPATCH_METHODS = [
  'post',
  'einschreiben',
  'fax',
  'drv_online',
  'courier',
  'other',
] as const;
export type DispatchMethod = (typeof DISPATCH_METHODS)[number];

export const DISPATCH_METHOD_LABELS: Record<DispatchMethod, string> = {
  post: 'Post',
  einschreiben: 'Einschreiben',
  fax: 'Fax',
  drv_online: 'DRV online service',
  courier: 'Courier',
  other: 'Other',
};

/** Presigned admin download links expire after 15 minutes. */
const DOWNLOAD_TTL_SECONDS = 15 * 60;

export class DirectSubmissionError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
    readonly details: string[] = []
  ) {
    super(message);
    this.name = 'DirectSubmissionError';
  }
}

const outOfDateError = () =>
  new DirectSubmissionError(
    'This pack is out of date: the client’s details or the signature changed since. Withdraw the release if there is one, then generate the pack again.',
    409
  );

export interface Actor {
  id: string;
  email?: string;
}

type ClaimRow = typeof claimsTable.$inferSelect;

export interface DirectSubmissionState {
  claimId: string;
  caseType: string;
  /** 'drv': GPR DRV refund; 'provider': KVBW ZVK / VddB / VddKO refund. */
  kind: 'drv' | 'provider' | null;
  provider: { code: ProviderRefundCode; label: string } | null;
  /** VddB/VddKO: the benefit applied for and the form's options. */
  benefit: {
    value: StageBenefit;
    setByAdmin: boolean;
    options: { value: StageBenefit; label: string }[];
  } | null;
  /** Provider refunds: ops uploads that go into the pack (form, extras). */
  uploads: {
    id: string;
    role: 'provider_form' | 'bav_extra';
    fileName: string;
    uploadedAt: string | null;
  }[];
  route: SubmissionRoute;
  routeLabel: string;
  /** Direct submission applies (DRV refund on the direct route). */
  applicable: boolean;
  notApplicableReason: string | null;
  /** Case data still missing for the pack (incl. the bank record). */
  missing: string[];
  bankBranch: string | null;
  bankWarnings: string[];
  pack: {
    generatedAt: string | null;
    route: string | null;
    signed: boolean;
    totalPages: number | null;
    documents: { key: string; label: string; pages: number }[];
    anlagen: string[];
    warnings: string[];
    recipient: { carrierName: string; mailingAddress: string[] } | null;
    signatureDate: string | null;
  } | null;
  release: { releasedAt: string; releasedBy: string | null } | null;
  dispatch: {
    dispatchedAt: string;
    sender: string | null;
    method: string | null;
    recordedAt: string | null;
    recordedBy: string | null;
  } | null;
  paymentConfirmedAt: string | null;
  /** Why the pack cannot be released right now (empty = releasable). */
  /** Released, but the details changed since: it must not be sent. */
  packOutOfDate: boolean;
  releaseBlockers: string[];
  submittedToDrv: boolean;
  postalAgent: PostalAgent;
  defaultSender: string | null;
  dispatchMethods: { value: DispatchMethod; label: string }[];
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type AnyDirectManifest = DirectPackManifest | ProviderPackManifest;

function directManifest(claim: ClaimRow): AnyDirectManifest | null {
  const m = claim.submissionPackManifest as AnyDirectManifest | null;
  return m && m.route === 'direct' ? m : null;
}

function directKindOf(claim: ClaimRow): 'drv' | 'provider' | null {
  const caseType = resolveCaseType(claim);
  if (caseType === 'drv_refund') return 'drv';
  if (caseType === 'vbl_refund' && directProviderCodeOf(claim.pensionProvider))
    return 'provider';
  return null;
}

function notApplicableReason(claim: ClaimRow): string | null {
  const kind = directKindOf(claim);
  if (kind === 'provider') return null;
  if (kind === null)
    return resolveCaseType(claim) === 'vbl_refund'
      ? 'Direct submission applies to KVBW ZVK, VddB and VddKO refunds; VBL claims go through the lettershop.'
      : 'Direct client submission applies to DRV refund and provider refund cases only.';
  if (submissionRouteOf(claim) !== 'direct')
    return 'Set the submission route to "Direct client submission" first.';
  return null;
}

/** Case data still missing for the pack, per kind. */
function caseMissing(claim: ClaimRow): string[] {
  return directKindOf(claim) === 'provider'
    ? providerRefundMapping(claim).missing
    : drvDirectPackClientFromClaim(claim).missing;
}

const signaturesError = () =>
  new DirectSubmissionError(
    'The client’s details were corrected and a newly signed or certified paper is still missing.',
    409
  );

/** Locks the claim; refused when it is not the one read before. */
async function lockUnchanged(tx: any, claim: ClaimRow): Promise<void> {
  const [now]: ClaimRow[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claim.id))
    .for('update');
  if (
    now?.updatedAt?.getTime() !== claim.updatedAt?.getTime() ||
    now?.submissionPackS3Key !== claim.submissionPackS3Key ||
    now?.directPackReleasedAt?.getTime() !==
      claim.directPackReleasedAt?.getTime()
  )
    throw new DirectSubmissionError(
      'The case or its pack changed at the same moment; reload and try again',
      409
    );
}

/** The provider hold is this workflow's queue marker, not a blocker. */
const PROVIDER_QUEUE_HOLD = 'manual_submission_required';

/** Release checks, pure over the claim row and the current data mapping. */
export function directReleaseBlockers(
  claim: ClaimRow,
  missing: string[],
  documents: {
    missing: number;
    unchecked: number;
    identityChange?: boolean;
    /** Needs another form, and none was prepared yet (manual-application). */
    formOpen?: boolean;
  } = {
    missing: 0,
    unchecked: 0,
  }
): string[] {
  const out: string[] = [];
  const na = notApplicableReason(claim);
  if (na) return [na];
  if (claim.status === 'draft')
    out.push('The client has not submitted the application yet.');
  if (
    claim.submissionHold &&
    !(
      directKindOf(claim) === 'provider' &&
      claim.submissionHold === PROVIDER_QUEUE_HOLD
    )
  )
    out.push(`The case is on hold (${claim.submissionHold}).`);
  if (missing.length) out.push(`Case data missing: ${missing.join(', ')}.`);
  if (documents.missing)
    out.push('The certified A1002 has not been uploaded yet.');
  if (documents.unchecked)
    out.push(
      'An upload the automatic check could not confirm has not been verified yet.'
    );
  if (documents.identityChange) out.push(IDENTITY_CHANGE_UNCHECKED);
  if (documents.formOpen) out.push(`Not possible yet: ${PREPARED_BY_HAND}.`);
  const m = directManifest(claim);
  if (!claim.submissionPackS3Key || !m) {
    out.push('Generate the direct pack first.');
  } else {
    if (!m.signed)
      out.push(
        'The client has not signed online: the pack carries empty signature lines.'
      );
    if (!m.documents.some((d) => d.key === 'id'))
      out.push('The passport/ID copy is missing from the pack.');
    const generated = claim.submissionPackGeneratedAt;
    if (generated && claim.updatedAt && claim.updatedAt > generated)
      out.push(
        'The case changed after the pack was generated; regenerate it so the client signs the current content.'
      );
  }
  if (claim.directPackReleasedAt) out.push('The pack is already released.');
  if (claim.submissionDispatchedAt)
    out.push('The dispatch is already recorded.');
  return out;
}

/** Papers to come after the order, uploads and changes staff have to check. */
async function openDocuments(claim: ClaimRow) {
  return {
    missing: (await missingPapersOf(claim)).length,
    unchecked: (await openUncheckedUploads(claim)).length,
    identityChange: await hasUncheckedChange(claim.id),
    formOpen: await held(claim),
  };
}

/** The form prepared by hand; refused while it is still to come. */
async function ownFormOf(claim: ClaimRow): Promise<OwnForm | null> {
  try {
    return await ownFormFor(claim);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (!message.startsWith('Invalid download: ')) throw error;
    throw new DirectSubmissionError(
      `The direct pack cannot be built: ${message.slice(18)}`,
      409
    );
  }
}

/** With the claim locked, so that no change is saved in between. */
async function mustHaveNoOpenChange(tx: any, claimId: string): Promise<void> {
  await tx
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (await hasUncheckedChange(claimId, tx))
    throw new DirectSubmissionError(IDENTITY_CHANGE_UNCHECKED, 409, [
      IDENTITY_CHANGE_UNCHECKED,
    ]);
}

export class DirectSubmissionService {
  private static async claim(claimId: string): Promise<ClaimRow> {
    const [row] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!row) throw new DirectSubmissionError('Claim not found', 404);
    return row;
  }

  private static requireApplicable(claim: ClaimRow): void {
    const reason = notApplicableReason(claim);
    if (reason) throw new DirectSubmissionError(reason, 409);
  }

  private static async record(
    claim: ClaimRow,
    actor: Actor,
    action: string,
    details: Record<string, unknown>
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      await tx.insert(claimWorkflowStates).values({
        claimId: claim.id,
        state: claim.status,
        previousState: claim.status,
        triggeredBy: 'admin',
        metadata: {
          type: 'direct_submission',
          action,
          adminUserId: actor.id,
          ...details,
        },
      });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action,
        resource: 'claim',
        resourceId: claim.id,
        details,
      });
    });
  }

  private static async paymentConfirmedAt(
    claimId: string
  ): Promise<string | null> {
    const rows = await db
      .select({
        metadata: claimWorkflowStates.metadata,
        createdAt: claimWorkflowStates.createdAt,
      })
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, claimId))
      .orderBy(desc(claimWorkflowStates.createdAt));
    for (const r of rows) {
      const m = (r.metadata ?? {}) as Record<string, unknown>;
      if (
        m.type === 'direct_submission' &&
        m.action === 'direct_refund_payment_confirmed'
      )
        return typeof m.date === 'string' ? m.date : iso(r.createdAt);
    }
    return null;
  }

  private static async providerUploads(
    claimId: string
  ): Promise<DirectSubmissionState['uploads']> {
    const rows = await db
      .select({
        id: claimDocuments.id,
        role: claimDocuments.documentRole,
        fileName: documents.fileName,
        createdAt: claimDocuments.createdAt,
      })
      .from(claimDocuments)
      .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
      .where(
        and(
          eq(claimDocuments.claimId, claimId),
          inArray(claimDocuments.documentRole, ['provider_form', 'bav_extra'])
        )
      )
      .orderBy(asc(claimDocuments.createdAt));
    return rows.map((r: (typeof rows)[number]) => ({
      id: r.id,
      role: r.role as 'provider_form' | 'bav_extra',
      fileName: r.fileName,
      uploadedAt: iso(r.createdAt),
    }));
  }

  static async getState(claimId: string): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    const route = submissionRouteOf(claim);
    const reason = notApplicableReason(claim);
    const kind = directKindOf(claim);
    const drvMapping =
      kind === 'drv' ? drvDirectPackClientFromClaim(claim) : null;
    const providerMapping =
      kind === 'provider' ? providerRefundMapping(claim) : null;
    const code = providerMapping?.code ?? null;
    const missing = drvMapping?.missing ?? providerMapping?.missing ?? [];
    const m = directManifest(claim);
    const operator = await OpsSettingsService.dispatchOperator();
    return {
      claimId: claim.id,
      caseType: resolveCaseType(claim),
      kind,
      provider: code
        ? { code, label: PROVIDER_REFUND_PROVIDERS[code].label }
        : null,
      benefit:
        providerMapping?.benefit && (code === 'VddB' || code === 'VddKO')
          ? {
              value: providerMapping.benefit,
              setByAdmin: isStageBenefit(claim.providerRefundBenefit),
              options: stageBenefitsFor(code).map((value) => ({
                value,
                label: STAGE_BENEFIT_INFO[value].label,
              })),
            }
          : null,
      uploads: kind === 'provider' ? await this.providerUploads(claim.id) : [],
      route,
      routeLabel: SUBMISSION_ROUTE_LABELS[route],
      applicable: reason === null,
      notApplicableReason: reason,
      missing,
      bankBranch: drvMapping?.bankMapping.branch ?? null,
      bankWarnings:
        drvMapping?.bankMapping.warnings ?? providerMapping?.warnings ?? [],
      pack:
        claim.submissionPackS3Key && m
          ? {
              generatedAt: iso(claim.submissionPackGeneratedAt),
              route: m.route,
              signed: m.signed,
              totalPages: m.totalPages,
              documents: m.documents,
              anlagen: m.anlagen,
              warnings: m.warnings,
              recipient: {
                carrierName: m.recipient.carrierName,
                mailingAddress: m.recipient.mailingAddress,
              },
              signatureDate: m.signatureDate,
            }
          : null,
      release: claim.directPackReleasedAt
        ? {
            releasedAt: claim.directPackReleasedAt.toISOString(),
            releasedBy: claim.directPackReleasedBy,
          }
        : null,
      dispatch: claim.submissionDispatchedAt
        ? {
            dispatchedAt: claim.submissionDispatchedAt.toISOString(),
            sender: claim.submissionDispatchedBy,
            method: claim.submissionDispatchMethod,
            recordedAt: iso(claim.submissionDispatchRecordedAt),
            recordedBy: claim.submissionDispatchRecordedBy,
          }
        : null,
      paymentConfirmedAt: claim.submissionDispatchedAt
        ? await this.paymentConfirmedAt(claim.id)
        : null,
      packOutOfDate:
        !!claim.directPackReleasedAt &&
        !claim.submissionDispatchedAt &&
        (await packOutOfDate(claim.id)),
      releaseBlockers: directReleaseBlockers(
        claim,
        missing,
        await openDocuments(claim)
      ),
      submittedToDrv: submittedToDrv(claim),
      postalAgent: await OpsSettingsService.postalAgent(),
      defaultSender: operator?.name ?? null,
      dispatchMethods: DISPATCH_METHODS.map((value) => ({
        value,
        label: DISPATCH_METHOD_LABELS[value],
      })),
    };
  }

  /**
   * Builds the direct pack and stores it on the case (replacing an earlier
   * unreleased one). Refused once released or dispatched.
   */
  static async generate(
    claimId: string,
    actor: Actor
  ): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    this.requireApplicable(claim);
    if (claim.status === 'draft')
      throw new DirectSubmissionError(
        'The client has not submitted the application yet',
        409
      );
    if (claim.submissionDispatchedAt)
      throw new DirectSubmissionError(
        'The pack was already dispatched; changes go through the correction workflow',
        409
      );
    if (claim.directPackReleasedAt)
      throw new DirectSubmissionError(
        'The pack is released for dispatch; withdraw the release before regenerating',
        409
      );

    if (directKindOf(claim) === 'provider')
      return this.generateProviderPack(claim, actor);

    const mapping = drvDirectPackClientFromClaim(claim);
    if (!mapping.client)
      throw new DirectSubmissionError(
        `The direct pack cannot be built: ${mapping.missing.join(', ')}`,
        400,
        mapping.missing
      );
    const resolution = resolveCarrierForPack({
      lastOffice: 'UNKNOWN',
      vsnr: mapping.client.vsnr,
      citizenship: mapping.citizenshipIso!,
      residence: mapping.residenceIso!,
    });
    if (!resolution.entry)
      throw new DirectSubmissionError(
        'The responsible DRV office could not be determined; set it before generating',
        400
      );

    // Lazy import: law-firm.ts imports claims-application, which imports
    // this module's callers.
    const { LawFirmService } = await import('./law-firm');
    const docs = await LawFirmService.loadClaimAttachments(claim.id);
    const { signature, signedOn, renewed } =
      await LawFirmService.loadPackSignatures(claim);
    const ownForm = await ownFormOf(claim);
    const generatedAt = new Date();
    let pack;
    try {
      pack = await buildDirectSubmissionPack({
        date: generatedAt,
        client: {
          ...mapping.client,
          signaturePng: signature?.png ?? null,
          signedAt: signedOn.direct_forms ?? signature?.signedAt ?? null,
        },
        bank: mapping.bank,
        resolution,
        postalAgent: await OpsSettingsService.postalAgent(),
        payslipPdf: docs.payslip,
        idCopyPdf: docs.passport,
        abmeldebestaetigungPdf: docs.abmeldung,
        certifiedA1002Pdf: renewed.a1002Missing ? null : docs.certifiedA1002,
        applicationPdf: ownForm?.pdf,
      });
    } catch (error) {
      if (error instanceof DirectPackIncompleteError)
        throw new DirectSubmissionError(error.message, 400, error.missing);
      throw error;
    }

    const content = await packContent(claim);
    const key = submissionPackKey(claim.id, generatedAt);
    await uploadFile(key, Buffer.from(pack.pdf), 'application/pdf');
    await db.transaction(async (tx: any) => {
      await lockUnchanged(tx, claim);
      await tx
        .update(claimsTable)
        .set({
          submissionPackS3Key: key,
          submissionPackGeneratedAt: generatedAt,
          submissionPackManifest: {
            ...pack.manifest,
            content,
            ...(ownForm ? { ownFormId: ownForm.recordId } : {}),
          },
          updatedAt: generatedAt,
        })
        .where(eq(claimsTable.id, claim.id));
      await syncSignatureTask(tx, claim.id, actor.id);
    });
    await this.record(claim, actor, 'direct_pack_generated', {
      s3Key: key,
      previousKey: claim.submissionPackS3Key,
      signed: pack.manifest.signed,
      documents: pack.manifest.documents.map((d) => d.key),
      bankBranch: pack.manifest.bankBranch,
    });
    return this.getState(claim.id);
  }

  /** KVBW ZVK / VddB / VddKO pack (provider-refund/pack). */
  private static async generateProviderPack(
    claim: ClaimRow,
    actor: Actor
  ): Promise<DirectSubmissionState> {
    const { LawFirmService } = await import('./law-firm');
    const docs = await LawFirmService.loadClaimAttachments(claim.id);
    const extras = await LawFirmService.loadProviderAttachments(claim.id);
    const { signature } = await LawFirmService.loadPackSignatures(claim);
    const agent = await OpsSettingsService.postalAgent();
    const generatedAt = new Date();
    let pack;
    try {
      pack = await buildProviderRefundPack({
        claim,
        date: generatedAt,
        signaturePng: signature?.png ?? null,
        signedAt: signature?.signedAt ?? null,
        postalAgent: {
          name: agent.name,
          lines: postalAgentLines(agent).slice(1),
        },
        passportPdf: docs.passport,
        providerFormPdf: extras.providerForm,
        extraDocuments: extras.extras,
      });
    } catch (error) {
      if (error instanceof ProviderPackIncompleteError)
        throw new DirectSubmissionError(
          `The pack cannot be built: ${error.missing.join(', ')}`,
          400,
          error.missing
        );
      throw error;
    }
    const key = submissionPackKey(claim.id, generatedAt);
    await uploadFile(key, Buffer.from(pack.pdf), 'application/pdf');
    await db
      .update(claimsTable)
      .set({
        submissionPackS3Key: key,
        submissionPackGeneratedAt: generatedAt,
        submissionPackManifest: pack.manifest,
        updatedAt: generatedAt,
      })
      .where(eq(claimsTable.id, claim.id));
    await this.record(claim, actor, 'direct_pack_generated', {
      s3Key: key,
      previousKey: claim.submissionPackS3Key,
      signed: pack.manifest.signed,
      documents: pack.manifest.documents.map((d) => d.key),
      provider: pack.manifest.provider,
      benefit: pack.manifest.benefit,
    });
    return this.getState(claim.id);
  }

  /**
   * VddB/VddKO: the benefit applied for (form field 1). Null returns to
   * the default derived from the client's answers. Refused once the pack
   * is released; an existing pack must be regenerated (the case changes).
   */
  static async setBenefit(
    claimId: string,
    actor: Actor,
    benefit: StageBenefit | null
  ): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    const code = directProviderCodeOf(claim.pensionProvider);
    if (
      directKindOf(claim) !== 'provider' ||
      (code !== 'VddB' && code !== 'VddKO')
    )
      throw new DirectSubmissionError(
        'The benefit applies to VddB and VddKO refunds only',
        409
      );
    if (benefit !== null && !stageBenefitsFor(code).includes(benefit))
      throw new DirectSubmissionError(
        `The ${code} form does not offer that benefit`
      );
    if (claim.directPackReleasedAt || claim.submissionDispatchedAt)
      throw new DirectSubmissionError(
        'The pack is released or dispatched; withdraw the release first',
        409
      );
    await db
      .update(claimsTable)
      .set({ providerRefundBenefit: benefit, updatedAt: new Date() })
      .where(eq(claimsTable.id, claim.id));
    await this.record(claim, actor, 'provider_refund_benefit_set', {
      before: claim.providerRefundBenefit,
      after: benefit,
    });
    return this.getState(claim.id);
  }

  /** Admin preview/download of the stored pack. Never marks submitted. */
  static async downloadUrl(
    claimId: string,
    actor: Actor
  ): Promise<{ downloadUrl: string | null; fileName: string }> {
    const claim = await this.claim(claimId);
    this.requireApplicable(claim);
    if (!claim.submissionPackS3Key || !directManifest(claim))
      throw new DirectSubmissionError('Generate the direct pack first', 404);
    if (await packOutOfDate(claim.id)) throw outOfDateError();
    const downloadUrl = await getPresignedUrl(
      claim.submissionPackS3Key,
      DOWNLOAD_TTL_SECONDS
    );
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'direct_pack_downloaded',
      resource: 'claim',
      resourceId: claim.id,
      details: { s3Key: claim.submissionPackS3Key },
    });
    const name = [claim.lastName, claim.firstName]
      .filter(Boolean)
      .join('_')
      .replace(/\s+/g, '_');
    const m = directManifest(claim);
    const prefix =
      m && 'kind' in m ? `${m.provider}_Direktantrag` : 'DRV_Direktantrag';
    return {
      downloadUrl,
      fileName: `${prefix}_${name || claim.id.slice(0, 8)}.pdf`,
    };
  }

  /** Freezes the completed pack for dispatch. */
  static async release(
    claimId: string,
    actor: Actor
  ): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    this.requireApplicable(claim);
    const { EligibilityDecisionsService } =
      await import('./eligibility-decisions');
    const waiting = await EligibilityDecisionsService.waitingUntilDate(claim);
    if (waiting)
      throw new DirectSubmissionError(
        `This claim waits for eligibility until ${waiting}.`,
        409
      );
    if (await signaturesMissing(claim.id)) throw signaturesError();
    const blockers = directReleaseBlockers(
      claim,
      caseMissing(claim),
      await openDocuments(claim)
    );
    if (blockers.length)
      throw new DirectSubmissionError(
        `The pack cannot be released: ${blockers.join(' ')}`,
        409,
        blockers
      );
    const now = new Date();
    // A correction of the client's details locks the claim, too: it is
    // seen here, or it waits and is refused because of this release.
    await db.transaction(async (tx: any) => {
      await lockUnchanged(tx, claim);
      if (await signaturesMissing(claim.id, tx)) throw signaturesError();
      if (await packOutOfDate(claim.id, tx)) throw outOfDateError();
      await mustHaveNoOpenChange(tx, claim.id);
      await tx
        .update(claimsTable)
        // updatedAt untouched: it is the "case changed since generation"
        // signal of directReleaseBlockers.
        .set({ directPackReleasedAt: now, directPackReleasedBy: actor.id })
        .where(eq(claimsTable.id, claim.id));
      await syncSignatureTask(tx, claim.id, actor.id);
    });
    await this.record(claim, actor, 'direct_pack_released', {
      s3Key: claim.submissionPackS3Key,
    });
    return this.getState(claim.id);
  }

  /** Takes a released pack out of dispatch (before the dispatch is recorded). */
  static async withdrawRelease(
    claimId: string,
    actor: Actor,
    note?: string | null
  ): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    this.requireApplicable(claim);
    if (!claim.directPackReleasedAt)
      throw new DirectSubmissionError('The pack is not released', 409);
    if (claim.submissionDispatchedAt)
      throw new DirectSubmissionError(
        'The pack was already dispatched; changes go through the correction workflow',
        409
      );
    await db
      .update(claimsTable)
      // updatedAt untouched: withdrawing changes no signed content, so the
      // same pack can be released again.
      .set({ directPackReleasedAt: null, directPackReleasedBy: null })
      .where(eq(claimsTable.id, claim.id));
    await this.record(claim, actor, 'direct_pack_release_withdrawn', {
      note: note ?? null,
    });
    return this.getState(claim.id);
  }

  /**
   * Records the actual dispatch: sender, method, submission date. This
   * marks the case submitted to the DRV (and locks the route switch).
   */
  static async recordDispatch(
    claimId: string,
    actor: Actor,
    input: {
      sender: string;
      method: DispatchMethod;
      date: string;
      note?: string | null;
      /** It left the house before the details changed; needs a note. */
      sentOutdated?: boolean;
    }
  ): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    this.requireApplicable(claim);
    if (input.sentOutdated && !input.note?.trim())
      throw new DirectSubmissionError(
        'Write when and how the old pack was sent before the change'
      );
    if (!claim.directPackReleasedAt)
      throw new DirectSubmissionError(
        'Release the completed pack for dispatch first',
        409
      );
    if (claim.submissionDispatchedAt)
      throw new DirectSubmissionError(
        'The dispatch is already recorded; changes go through the correction workflow',
        409
      );
    const sender = input.sender.trim();
    if (!sender) throw new DirectSubmissionError('Enter who sent the pack');
    if (!DISPATCH_METHODS.includes(input.method))
      throw new DirectSubmissionError('Unknown dispatch method');
    if (!isIsoDate(input.date))
      throw new DirectSubmissionError('Submission date must be YYYY-MM-DD');
    if (input.date > todayBerlin())
      throw new DirectSubmissionError(
        'The submission date cannot be in the future'
      );
    const releasedDay = todayBerlin(claim.directPackReleasedAt);
    if (input.date < releasedDay)
      throw new DirectSubmissionError(
        `The submission date cannot be before the release (${releasedDay})`
      );

    const now = new Date();
    const dispatchedAt = new Date(`${input.date}T12:00:00Z`);
    let outdated = false;
    const updated = await db.transaction(async (tx: any) => {
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, claim.id))
        .for('update');
      // It may have been reported since the release.
      await mustHaveNoOpenChange(tx, claim.id);
      outdated = await packOutOfDate(claim.id, tx);
      if (outdated && !input.sentOutdated) throw outOfDateError();
      if (outdated) {
        const [locked] = await tx
          .select()
          .from(claimsTable)
          .where(eq(claimsTable.id, claim.id));
        const changed = await outOfDateSince(locked, tx);
        const day = changed && todayBerlin(changed);
        if (day && input.date > day)
          throw new DirectSubmissionError(
            `The client’s details changed on ${day}, so a pack sent before the change cannot have a later date. Enter the day it was sent. If it was not sent yet, do not send it: withdraw the release and generate the pack again.`,
            409
          );
      }
      const saved = await tx
        .update(claimsTable)
        .set({
          submissionDispatchedAt: dispatchedAt,
          submissionDispatchedBy: sender.slice(0, 200),
          submissionDispatchMethod: input.method,
          submissionDispatchRecordedAt: now,
          submissionDispatchRecordedBy: actor.id,
          updatedAt: now,
        })
        .where(
          and(
            eq(claimsTable.id, claim.id),
            eq(claimsTable.submissionPackS3Key, claim.submissionPackS3Key!)
          )
        )
        .returning({ id: claimsTable.id });
      if (saved.length && directKindOf(claim) === 'drv')
        await syncSignatureTask(tx, claim.id, actor.id);
      if (saved.length && outdated)
        await addFirmTask(tx, {
          claimId: claim.id,
          title: 'Sent with the old details: decide how to correct it',
          detail:
            'The pack was sent before the client’s details changed. A manager decides what goes to the pension office.',
          key: `direct_sent_outdated:${claim.id}`,
          actorId: actor.id,
          urgent: true,
          rule: 'identity_corrected',
        });
      return saved;
    });
    if (!updated.length)
      throw new DirectSubmissionError(
        'The pack changed while recording; reload and try again',
        409
      );
    await this.record(claim, actor, 'direct_submission_dispatched', {
      date: input.date,
      sender,
      method: input.method,
      note: input.note ?? null,
      s3Key: claim.submissionPackS3Key,
      ...(outdated ? { sentOutdated: true } : {}),
    });

    await keepFirstFiling(claim.id);

    if (directKindOf(claim) === 'provider') {
      // Provider refunds: the dispatch ends the submission hold. The GPR
      // client-update engine does not apply.
      if (claim.submissionHold === PROVIDER_QUEUE_HOLD)
        await ClaimHoldService.clearHold(claim.id, {
          triggeredBy: 'admin',
          userId: actor.id,
          note: `Direct pack dispatched on ${input.date} (${input.method}) by ${sender}`,
          only: [PROVIDER_QUEUE_HOLD],
        });
      return this.getState(claim.id);
    }

    // Client-update engine: the actual submission date is the one clock
    // (same hook as the firm's posting date). Non-fatal.
    try {
      const { ClientUpdatesService } = await import('./client-updates');
      await ClientUpdatesService.onSubmitted(claim.id, input.date, {
        actor,
      });
    } catch (error) {
      logger.error('Client-update schedule not started on direct dispatch', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
    return this.getState(claim.id);
  }

  /**
   * The client confirmed the refund arrived on their account (the DRV
   * pays them directly). Separate from the Bescheid.
   */
  static async confirmPayment(
    claimId: string,
    actor: Actor,
    input: { date: string; note?: string | null }
  ): Promise<DirectSubmissionState> {
    const claim = await this.claim(claimId);
    this.requireApplicable(claim);
    if (!claim.submissionDispatchedAt)
      throw new DirectSubmissionError(
        'Record the dispatch before the payment',
        409
      );
    if (!isIsoDate(input.date) || input.date > todayBerlin())
      throw new DirectSubmissionError('Enter a valid date (not in the future)');
    await this.record(claim, actor, 'direct_refund_payment_confirmed', {
      date: input.date,
      note: input.note ?? null,
    });
    if (directKindOf(claim) === 'provider') return this.getState(claim.id);
    try {
      const { ClientUpdatesService } = await import('./client-updates');
      await ClientUpdatesService.onFundsReceived(
        claim.id,
        new Date(`${input.date}T12:00:00Z`),
        { id: actor.id, email: actor.email ?? '' }
      );
    } catch (error) {
      logger.error('Client-update funds hook failed (direct route)', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
    return this.getState(claim.id);
  }
}
