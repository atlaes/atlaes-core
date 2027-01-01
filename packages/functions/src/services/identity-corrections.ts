/**
 * Staff correct name, birth date and passport details of a GPR claim after
 * the client submitted it (launch handover v1.2 ch. 03 "Correcting client
 * details after online submission"). Every correction names its evidence
 * and keeps old and new value.
 *
 *   before the release  the ATLAES check starts again
 *   with the law firm   the case is held (correction-holds.ts); after
 *                       "Resume submission" the firm gets a new version
 *   posted              the record changes for later letters only; pack,
 *                       date and clock stay, a manager decides what the
 *                       pension office is told
 *
 * A paper the client signed with the old value blocks the release until a
 * new one is on file. Other claims, the account, bank details and payouts
 * are never changed; a new name only opens a task to check them.
 */

import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import {
  claimDocuments,
  claimWorkflowStates,
  claimsTable,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { clientTaskDocuments } from '../drizzle/schema/client-updates';
import {
  identityCorrections as table,
  type CorrectionStage,
  type IdentityChange,
  type IdentityCorrectionRow,
  type IdentityPerson,
  type SignedDocument,
} from '../drizzle/schema/identity-corrections';
import { payoutReleases } from '../drizzle/schema/payout';
import { auditLogs, documents } from '../drizzle/schema/shared';
import { can, forbiddenMessage } from '../utils/staff-roles';
import type { TaskViewer } from '../utils/staff-tasks';
import {
  correctionHolds,
  type CorrectionHoldRow,
} from '../drizzle/schema/correction-holds';
import { openCorrectionHold } from './correction-hold-state';
import { checkAgain, CorrectionHoldsService } from './correction-holds';
import { addFirmTask } from './firm-task';
import {
  affectedPapers,
  cleanValue,
  correctionWarnings,
  fieldsOf,
  IDENTITY_FIELDS,
  nameChanged,
  paperLabel,
  survivorPaperLabel,
  type IdentityField,
} from './identity-correction-rules';
import { catchUp, isNewerThanChange } from './document-signing/contents';
import { isSignable, SCAN_NEEDS, SCAN_TOO_OLD } from './document-signing/rules';
import { isPosted } from './document-signing/pack-current';
import { recordSignedPaper } from './document-signing/store';
import { papersMissing, papersToRenew } from './identity-correction-state';
import {
  DIRECT_FORMS_HELP,
  syncSignatureTask,
} from './identity-signature-task';
import { LawFirmService } from './law-firm';
import { attachmentUsable } from './law-firm-pack';
import { PackVersionsService } from './pack-versions';
import { todayBerlin } from './payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from './staff-tasks';
import { isSurvivorClaim } from './survivor-claim';
import { withSurvivorPack } from './survivor-pack';
import { officeFactsChanged } from './paper-originals/exits';
import { signedByPost } from './paper-originals/state';

type ClaimRow = typeof claimsTable.$inferSelect;
type Values = Partial<Record<IdentityField, string | null>>;

export interface CorrectionInput {
  person: IdentityPerson;
  /** Only the fields that change. */
  values: Values;
  /** The same fields as the page showed them. */
  shown: Values;
}

type LabelledChange = IdentityChange & { label: string };

export interface CorrectionPreview {
  stage: CorrectionStage;
  changes: LabelledChange[];
  /** Built again with the new data. */
  rebuilt: string[];
  /** Need a new signature or a new certified original first. */
  signed: string[];
  nextStep: string;
  warnings: string[];
}

export interface IdentityState {
  claimId: string;
  stage: CorrectionStage | 'draft';
  /** Why nothing can be corrected here now, or null. */
  blocked: string | null;
  persons: {
    person: IdentityPerson;
    fields: { field: IdentityField; label: string; value: string | null }[];
  }[];
  evidence: {
    documentId: string;
    fileName: string;
    role: string | null;
    addedAt: string | null;
  }[];
  history: {
    id: string;
    person: IdentityPerson;
    changes: LabelledChange[];
    reason: string;
    evidence: { documentId: string; fileName: string } | null;
    stage: CorrectionStage;
    affected: string[];
    signed: (SignedDocument & { label: string })[];
    supersededVersion: number | null;
    by: TaskPerson | null;
    at: string;
  }[];
  allowed: { correct: boolean };
}

const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);

function mustBeAble(actor: TaskViewer): void {
  if (!can(actor.role, 'client_identity.correct'))
    throw new StaffTaskError(
      forbiddenMessage('client_identity.correct'),
      403,
      'role_forbidden'
    );
}

const labelOf = (field: string) =>
  IDENTITY_FIELDS[field as IdentityField] ?? field;

async function gprClaim(
  claimId: string,
  exec: any = db,
  lock = false
): Promise<ClaimRow> {
  const query = exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const [claim] = await (lock ? query.for('update') : query);
  if (!claim) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw invalid('Identity corrections are for GPR claims only', 'not_gpr');
  return claim;
}

async function stageOf(c: ClaimRow, exec: any = db): Promise<CorrectionStage> {
  if (!['submitted', 'processing'].includes(c.status ?? '')) return 'closed';
  if (await isPosted(c, exec)) return 'posted';
  return c.lawFirmReleasedAt ? 'with_firm' : 'before_release';
}
/** Nothing is built or signed again. */
const packStays = (stage: CorrectionStage) =>
  stage === 'posted' || stage === 'closed';

function blockedReason(c: ClaimRow): string | null {
  if (c.status === 'draft')
    return 'The client has not submitted the application yet and can still change it.';
  if (c.directPackReleasedAt && !c.submissionDispatchedAt)
    return 'The direct pack is released for dispatch. Withdraw that release first.';
  return null;
}

/** Empty text counts as none. */
const current = (
  c: ClaimRow,
  person: IdentityPerson,
  field: IdentityField
): string | null =>
  (person === 'applicant'
    ? (c[field] as string | null)
    : (c.lateSpouse as Values | null)?.[field]) || null;

const labelFor = async (claim: ClaimRow) =>
  (await withSurvivorPack(claim)).survivorPack
    ? survivorPaperLabel
    : paperLabel;

/** What really changes; refused when the page showed something older. */
function changesOf(claim: ClaimRow, input: CorrectionInput): IdentityChange[] {
  if (input.person === 'deceased' && !isSurvivorClaim(claim))
    throw invalid('This claim has no late spouse');
  const today = todayBerlin();
  const allowed = fieldsOf(input.person);
  const changes: IdentityChange[] = [];
  for (const field of Object.keys(input.values) as IdentityField[]) {
    if (!allowed.includes(field))
      throw invalid(`${labelOf(field)} cannot be corrected here`);
    const before = current(claim, input.person, field);
    if ((input.shown[field] || null) !== before)
      throw conflict(
        `${labelOf(field)} was changed in the meantime. Reload the page and check again.`,
        'changed'
      );
    const cleaned = cleanValue(field, input.values[field] ?? null, today);
    if ('problem' in cleaned) throw invalid(cleaned.problem);
    if (cleaned.value !== before)
      changes.push({ field, before, after: cleaned.value });
  }
  if (!changes.length) throw invalid('Nothing is changed');
  const now = (f: IdentityField) => {
    const c = changes.find((x) => x.field === f);
    return c ? c.after : current(claim, input.person, f);
  };
  const issued = now('passportIssueDate');
  const expires = now('passportExpiryDate');
  if (input.person === 'applicant' && issued && expires && issued >= expires)
    throw invalid('The passport expires before it was issued');
  return changes;
}

export interface ClaimFile {
  documentId: string;
  fileName: string;
  fileType: string;
  addedAt: Date | null;
  role: string | null;
  checked: boolean;
}

/** Files of the claim: its documents and what the client sent on request. */
export async function filesOf(
  claimId: string,
  exec: any = db
): Promise<ClaimFile[]> {
  const file = {
    documentId: documents.id,
    fileName: documents.fileName,
    fileType: documents.fileType,
    addedAt: documents.createdAt,
    uncheckedReason: documents.uncheckedReason,
    checkedAt: documents.checkedAt,
  };
  const own = await exec
    .select({ ...file, role: claimDocuments.documentRole })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(eq(claimDocuments.claimId, claimId));
  const sent = await exec
    .select(file)
    .from(clientTaskDocuments)
    .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
    .where(
      and(
        eq(clientTaskDocuments.claimId, claimId),
        isNull(clientTaskDocuments.removedAt)
      )
    );
  const byId = new Map<string, ClaimFile>();
  for (const f of [...sent, ...own])
    byId.set(f.documentId, {
      documentId: f.documentId,
      fileName: f.fileName,
      fileType: f.fileType,
      addedAt: f.addedAt,
      role: f.role ?? null,
      checked: !f.uncheckedReason || !!f.checkedAt,
    });
  return [...byId.values()];
}

export function evidenceIn(files: ClaimFile[], documentId: string): ClaimFile {
  const file = files.find((f) => f.documentId === documentId);
  if (!file) throw invalid('Choose a document of this claim');
  if (!file.checked)
    throw conflict('This upload has not been verified yet', 'unchecked');
  return file;
}

function papersOf(
  claim: ClaimRow,
  stage: CorrectionStage,
  person: IdentityPerson,
  changes: IdentityChange[],
  files: ClaimFile[]
) {
  const papers = affectedPapers(changes, {
    person,
    survivor: isSurvivorClaim(claim),
    direct: claim.handlingRoute === 'direct',
    clientSigned: !!claim.signatureId,
    certifiedA1002: files.some((f) => f.role === 'certified_id_form'),
    contributionMonths: claim.germanContributionMonths,
  });
  return packStays(stage) ? { ...papers, signed: [] } : papers;
}

/** A recipient or a payout exists that may carry the old name. */
async function hasPayout(claim: ClaimRow, exec: any = db): Promise<boolean> {
  if (claim.accountHolderName) return true;
  const rows = await exec
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(eq(payoutReleases.claimId, claim.id))
    .limit(1);
  return rows.length > 0;
}

const NEXT: Record<CorrectionStage, string> = {
  before_release:
    'The ATLAES check starts again. Nothing goes out before it is approved.',
  with_firm:
    'The case is held at once: the law firm can neither download nor post it. It gets a new pack after the check and “Resume submission”.',
  posted:
    'The posted pack and its date stay as they are. The new details are used for later letters only. A manager decides what the pension office is told.',
  closed: 'The claim is closed. Only the record changes.',
};

export class IdentityCorrectionsService {
  static async state(
    claimId: string,
    viewer: TaskViewer
  ): Promise<IdentityState> {
    const claim = await gprClaim(claimId);
    const files = await filesOf(claimId);
    const rows = await whenTableExists<
      { c: IdentityCorrectionRow; fileName: string | null }[]
    >(
      () =>
        db
          .select({ c: table, fileName: documents.fileName })
          .from(table)
          .leftJoin(documents, eq(documents.id, table.evidenceDocumentId))
          .where(eq(table.claimId, claimId))
          .orderBy(desc(table.createdAt)),
      []
    );
    const who = await people(rows.map((r) => r.c.correctedBy));
    const persons: IdentityPerson[] = isSurvivorClaim(claim)
      ? ['applicant', 'deceased']
      : ['applicant'];
    const blocked = blockedReason(claim);
    const stage = await stageOf(claim);
    const label = await labelFor(claim);
    // What is missing now, on the route of today, under its correction.
    const missing = packStays(stage) ? [] : await papersMissing(claimId);
    return {
      claimId,
      stage: claim.status === 'draft' ? 'draft' : stage,
      blocked,
      persons: persons.map((person) => ({
        person,
        fields: fieldsOf(person).map((field) => ({
          field,
          label: IDENTITY_FIELDS[field],
          value: current(claim, person, field),
        })),
      })),
      evidence: files
        .filter((f) => f.checked)
        .map((f) => ({
          documentId: f.documentId,
          fileName: f.fileName,
          role: f.role,
          addedAt: f.addedAt?.toISOString() ?? null,
        })),
      history: rows.map(({ c, fileName }) => ({
        id: c.id,
        person: c.person,
        changes: c.changes.map((x) => ({ ...x, label: labelOf(x.field) })),
        reason: c.reason,
        evidence:
          c.evidenceDocumentId && fileName
            ? { documentId: c.evidenceDocumentId, fileName }
            : null,
        stage: c.stage,
        affected: c.affectedDocuments.map(label),
        signed: [
          ...c.signedDocuments.filter((d) => d.settledAt),
          ...missing
            .filter(([, p]) => p.correctionId === c.id)
            .map(([key]) => unsettled(key)),
        ].map((d) => ({ ...d, label: paperLabel(d.key) })),
        supersededVersion: c.supersededVersion,
        by: c.correctedBy ? (who.get(c.correctedBy) ?? null) : null,
        at: c.createdAt.toISOString(),
      })),
      allowed: {
        correct: !blocked && can(viewer.role, 'client_identity.correct'),
      },
    };
  }

  /** "Affected documents and next step", before saving. Changes nothing. */
  static async preview(
    claimId: string,
    input: CorrectionInput,
    actor: TaskViewer
  ): Promise<CorrectionPreview> {
    mustBeAble(actor);
    const claim = await gprClaim(claimId);
    const blocked = blockedReason(claim);
    if (blocked) throw conflict(blocked, 'blocked');
    const changes = changesOf(claim, input);
    const files = await filesOf(claimId);
    const stage = await stageOf(claim);
    const papers = papersOf(claim, stage, input.person, changes, files);
    const signed: string[] = papers.signed;
    const label = await labelFor(claim);
    const ownVsnr = input.person === 'applicant' && !isSurvivorClaim(claim);
    return {
      stage,
      changes: changes.map((c) => ({ ...c, label: labelOf(c.field) })),
      rebuilt: packStays(stage)
        ? []
        : papers.all.filter((k) => !signed.includes(k)).map(label),
      signed: signed.map(paperLabel),
      nextStep: NEXT[stage],
      warnings: correctionWarnings(changes, {
        vsnr: ownVsnr ? claim.vsnr : null,
        payout: input.person === 'applicant' && (await hasPayout(claim)),
      }),
    };
  }

  static async correct(
    claimId: string,
    input: CorrectionInput & { reason: string; evidenceDocumentId: string },
    actor: TaskViewer
  ): Promise<IdentityState> {
    mustBeAble(actor);
    const reason = input.reason.trim();
    if (!reason) throw invalid('Write why the details are corrected');
    const stopped = await db.transaction(async (tx: any) => {
      const claim = await gprClaim(claimId, tx, true);
      const blocked = blockedReason(claim);
      if (blocked) throw conflict(blocked, 'blocked');
      const changes = changesOf(claim, input);
      const files = await filesOf(claimId, tx);
      const evidence = evidenceIn(files, input.evidenceDocumentId);
      const there = await openCorrectionHold(claimId, tx);
      const stage = await stageOf(claim, tx);
      const papers = papersOf(claim, stage, input.person, changes, files);

      const atFirm =
        claim.handlingRoute === 'law_firm' &&
        (stage === 'with_firm' || stage === 'posted');
      // Stopped for another reason: from now on a correction, too.
      if (there?.cause === 'stopped' && stage === 'with_firm')
        await tx
          .update(correctionHolds)
          .set({ cause: 'correction' })
          .where(eq(correctionHolds.id, there.id));
      // Posted, and only staff recorded it: nothing to stop at the firm.
      const opened =
        atFirm && !there && (stage === 'with_firm' || claim.lawFirmSubmittedAt)
          ? await CorrectionHoldsService.openIn(
              tx,
              claim,
              'Correction of the client’s identity details',
              actor.id
            )
          : null;
      const holdId = opened?.hold.id ?? there?.id ?? null;
      const old = atFirm
        ? await PackVersionsService.lastDownloaded(tx, claimId)
        : null;

      const patch = Object.fromEntries(changes.map((c) => [c.field, c.after]));
      await tx
        .update(claimsTable)
        .set({
          ...(input.person === 'applicant'
            ? patch
            : {
                lateSpouse: withoutEmpty({
                  ...(claim.lateSpouse ?? {}),
                  ...patch,
                }),
              }),
          updatedAt: new Date(),
        })
        .where(eq(claimsTable.id, claimId));

      const [row]: IdentityCorrectionRow[] = await tx
        .insert(table)
        .values({
          claimId,
          person: input.person,
          changes,
          reason,
          evidenceDocumentId: evidence.documentId,
          stage,
          affectedDocuments: papers.all,
          signedDocuments: papers.signed.map(unsettled),
          holdId,
          supersededVersion: old?.version ?? null,
          correctedBy: actor.id,
        })
        .returning();
      await this.record(tx, claim, actor.id, 'client_identity_corrected', {
        correctionId: row.id,
        person: input.person,
        fields: changes.map((c) => c.field),
        stage,
        evidenceDocumentId: evidence.documentId,
        holdId,
      });
      if (!packStays(stage)) await checkAgain(tx, claim.id, actor.id);
      await this.tasks(
        tx,
        claim,
        row,
        actor.id,
        !!claim.lawFirmSubmittedAt || there?.firmAnswer === 'posted'
      );
      await officeFactsChanged(tx, claimId);
      return opened?.stopped ? claim : null;
    });
    // An internal e-mail; the firm is not told.
    if (stopped) await LawFirmService.notifyOpsOfCaseUpdate(stopped, 'stopped');
    return this.state(claimId, actor);
  }

  private static async tasks(
    tx: any,
    claim: ClaimRow,
    row: IdentityCorrectionRow,
    actorId: string,
    /** The firm said that it posted: the hold opened the manager's task. */
    firmPosted: boolean
  ): Promise<void> {
    const base = { claimId: claim.id, actorId, rule: 'identity_corrected' };
    if (!packStays(row.stage)) await syncSignatureTask(tx, claim.id, actorId);
    if (
      row.person === 'applicant' &&
      nameChanged(row.changes) &&
      (await hasPayout(claim, tx))
    )
      await addFirmTask(tx, {
        ...base,
        title: 'Name corrected: check the payout details',
        detail:
          'The name of the client was corrected. Account, recipient, a signed payment instruction and a payout hold were not changed. A manager checks whether they still fit.',
        key: `identity_payout:${row.id}`,
      });
    if (
      row.stage === 'posted' &&
      (claim.handlingRoute !== 'law_firm' || !firmPosted)
    )
      await addFirmTask(tx, {
        ...base,
        title: 'Posted before the correction: decide how to correct it',
        detail:
          'The application was posted with the old details. A manager decides what goes to the pension office.',
        key: `identity_posted:${row.id}`,
        urgent: true,
      });
  }

  /** A new signed or certified paper is on file. */
  static async settle(
    claimId: string,
    correctionId: string,
    input: {
      key: string;
      evidenceDocumentId: string;
      note: string;
      /** "I opened it": staff compared it with the details. */
      opened: boolean;
    },
    actor: TaskViewer
  ): Promise<IdentityState> {
    mustBeAble(actor);
    const note = input.note?.trim();
    if (!note || input.opened !== true) throw invalid(SCAN_NEEDS);
    await db.transaction((tx: any) => catchUp(tx, claimId));
    await db.transaction(async (tx: any) => {
      const claim = await gprClaim(claimId, tx, true);
      const [row]: IdentityCorrectionRow[] = await tx
        .select()
        .from(table)
        .where(and(eq(table.id, correctionId), eq(table.claimId, claimId)));
      if (!row) throw new StaffTaskError('Correction not found', 404);
      // Asked again: the route may have changed since the correction.
      const needed = [...(await papersToRenew(claimId, tx))].find(
        ([key]) => key === input.key
      );
      if (!needed)
        throw new StaffTaskError(
          'This paper is not needed any more. Reload.',
          404
        );
      if (needed[1].evidenceDocumentId)
        throw conflict('This paper is already confirmed. Reload.', 'changed');
      const doc = { key: needed[0] };
      if ((await signedByPost(claimId, tx)).has(doc.key))
        throw conflict(
          'This paper comes by post as an original. Its receipt is recorded under “Paper originals”.',
          'paper_original'
        );
      if (!needed[1].correctionId)
        throw conflict(
          'This document changed for another reason. Settle it under “Sign again”.',
          'changed'
        );
      if (needed[1].correctionId !== row.id)
        throw conflict(
          'The details were corrected again. Reload and confirm the paper there.',
          'changed'
        );
      const file = evidenceIn(
        await filesOf(claimId, tx),
        input.evidenceDocumentId
      );
      if (!file.addedAt || file.addedAt <= row.createdAt)
        throw invalid('This file is older than the correction');
      if (
        row.signedDocuments.some(
          (d) =>
            d.key === doc.key &&
            d.evidenceDocumentId === input.evidenceDocumentId
        )
      )
        throw invalid(
          'This file shows the details from before the last change'
        );
      if (
        isSignable(doc.key) &&
        !(await isNewerThanChange(tx, claim, doc.key, file.addedAt))
      )
        throw invalid(SCAN_TOO_OLD);
      if (doc.key === 'direct_forms')
        throw conflict(DIRECT_FORMS_HELP, 'online_signature_needed');
      if (!attachmentUsable(file.fileType))
        throw invalid('The pack takes PDF, JPG and PNG files only');
      if (doc.key === 'a1002' && file.role !== 'certified_id_form')
        throw invalid('Choose the new certified A1002 of this claim');
      await tx
        .update(table)
        .set({
          signedDocuments: [
            ...row.signedDocuments.filter((d) => d.key !== doc.key),
            {
              key: doc.key,
              settledAt: new Date().toISOString(),
              settledBy: actor.id,
              evidenceDocumentId: file.documentId,
              note,
            },
          ],
        })
        .where(eq(table.id, row.id));
      await recordSignedPaper(tx, claim, doc.key, {
        documentId: file.documentId,
        note,
        confirmedBy: actor.id,
      });
      await syncSignatureTask(tx, claimId, actor.id);
      await this.record(tx, claim, actor.id, 'client_identity_paper_renewed', {
        correctionId: row.id,
        paper: doc.key,
        evidenceDocumentId: file.documentId,
      });
    });
    return this.state(claimId, actor);
  }

  /** Timeline and audit log name the fields, never the values. */
  private static async record(
    tx: any,
    claim: ClaimRow,
    actorId: string,
    action: string,
    details: Record<string, unknown>
  ): Promise<void> {
    const state = claim.workflowState ?? claim.status ?? 'submitted';
    await tx.insert(claimWorkflowStates).values({
      claimId: claim.id,
      state,
      previousState: state,
      triggeredBy: 'admin',
      metadata: { action, adminUserId: actorId, ...details },
    });
    await tx.insert(auditLogs).values({
      userId: actorId,
      action,
      resource: 'claim',
      resourceId: claim.id,
      details,
    });
  }
}

const unsettled = (key: SignedDocument['key']): SignedDocument => ({
  key,
  settledAt: null,
  settledBy: null,
  evidenceDocumentId: null,
  note: null,
});

/** An emptied value leaves the late spouse's record; the rest stays. */
const withoutEmpty = (record: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(record).filter(([, v]) => v !== null));
