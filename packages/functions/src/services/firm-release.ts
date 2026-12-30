/**
 * The release of a GPR case to the law firm (launch handover v1.2 ch. 03
 * and 13): only a person selects it. Approval, the filing date, a hold that
 * ends, an assignment or the daily job never release it; at most a staff
 * task says that it is ready (staff-tasks/release-ready.ts).
 *
 * Checked again here, under a lock on the claim: the ordinary gate (hold,
 * ATLAES check, open corrections, papers, filing date, withdrawal), that no
 * file changed since the approval, the pension office and its address, the
 * data of the pack, and the age of the certified A1002. A case the firm has
 * is not handed over a second time.
 *
 * Other services keep LawFirmService.releaseToFirm / releaseIfReady.
 */

import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { auditLogs } from '../drizzle/schema/shared';
import type { A1002Age } from './claim-check-rules';
import { checksOf, filesChanged, type ClaimChecks } from './claim-checks';
import { releaseBlockMessage, type ReleaseBlock } from './claim-review-rules';
import { endStop, isStopped } from './firm-stop';
import { gateInputOf, officeOf, releaseBlockOf } from './law-firm';
import { drvPackClientFromClaim } from './law-firm-pack';
import { closeReleaseTask } from './staff-tasks/release-ready';
import type { Executor } from './staff-tasks/store';

type ClaimRow = typeof claimsTable.$inferSelect;

/** Released by a person only. */
export const releasedByPersonOnly = (
  row: Parameters<typeof resolveCaseType>[0]
): boolean => resolveCaseType(row) === 'drv_refund';

export async function isReleasedByPersonOnly(
  claimId: string
): Promise<boolean> {
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!row) throw new Error('Claim not found');
  return releasedByPersonOnly(row);
}

/** With the firm now: a release would change nothing. */
export const withFirm = (row: ClaimRow): boolean =>
  !!row.lawFirmReleasedAt && !isStopped(row);

export interface GprGate {
  block: ReleaseBlock | null;
  message: string | null;
  checks: ClaimChecks;
}

export async function gprGateOf(
  row: ClaimRow,
  asOf = new Date(),
  exec: Executor = db
): Promise<GprGate> {
  const checks = await checksOf(row, exec, asOf);
  const ordinary = await releaseBlockOf(row, asOf, exec);
  if (ordinary)
    return {
      block: ordinary,
      message: releaseBlockMessage(ordinary, gateInputOf(row, asOf)),
      checks,
    };
  const no = (block: ReleaseBlock, why: string): GprGate => ({
    block,
    message: `Invalid release: ${why}`,
    checks,
  });
  if (checks.changedSinceApproval)
    return no(
      'files_changed',
      'a file changed after the approval; check and approve the claim again'
    );
  const { missing } = drvPackClientFromClaim(row);
  if (missing.length)
    return no(
      'pack_data_missing',
      `the pack cannot be built yet; missing: ${missing.join(', ')}`
    );
  const office = officeOf(row);
  if (!office.name || !office.address)
    return no(
      'office_unknown',
      'the pension office or its mailing address is not known'
    );
  if (!checks.a1002.basis)
    return no(
      'a1002_date_unknown',
      'record the certification date of the A1002 first'
    );
  if (checks.a1002.tooOld)
    return no('a1002_too_old', tooOldText(checks.a1002, checks.a1002.months));
  return { block: null, message: null, checks };
}

const tooOldText = (a: A1002Age, months: number) =>
  `the certified A1002 is older than ${months} months (${
    a.basis === 'form' ? 'certified' : 'no date recorded, uploaded'
  } ${a.date}, valid until ${a.validUntil})`;

/** The client reads this. */
const newCertificateText = (a: A1002Age, months: number) =>
  a.basis === 'form'
    ? `The certification on your A1002 form is dated ${a.date}. The form can only be sent to the pension office within ${months} months of that date. Please have a new A1002 form certified and upload all of its pages.`
    : `Your certified A1002 form reached us on ${a.date}. The form can only be sent to the pension office within ${months} months of its certification. Please have a new A1002 form certified and upload all of its pages.`;

export interface PersonRelease {
  released: boolean;
  /** The firm had it before: nothing was changed. */
  alreadyReleased: boolean;
  releasedAt: Date | null;
  block: ReleaseBlock | null;
  message: string | null;
  /** The A1002 is too old: what became of the request to the client. */
  asked: { emailed: boolean } | null;
}

/**
 * Release to the law firm, selected by a staff member (the route checks the
 * right `claims.release`). Never throws for a block: the answer says what
 * is in the way.
 */
export async function releaseByPerson(
  claimId: string,
  staffId: string,
  asOf = new Date()
): Promise<PersonRelease> {
  const { LawFirmService } = await import('./law-firm');
  const [before] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!before) throw new Error('Claim not found');
  if (!releasedByPersonOnly(before))
    throw new Error('Invalid release: only for German pension refunds');
  if (!before.lawFirmId && !(await gprGateOf(before, asOf)).block)
    await LawFirmService.assignClaimToDefaultFirm(claimId, staffId);

  const result = await db.transaction(
    async (tx: any): Promise<PersonRelease & { first: boolean }> => {
      const [row]: ClaimRow[] = await tx
        .select()
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId))
        .for('update');
      const none = {
        released: false,
        alreadyReleased: false,
        releasedAt: null,
        block: null,
        message: null,
        asked: null,
        first: false,
      };
      if (withFirm(row))
        return {
          ...none,
          released: true,
          alreadyReleased: true,
          releasedAt: row.lawFirmReleasedAt,
        };
      const gate = await gprGateOf(row, asOf, tx);
      if (gate.block) {
        if (gate.block === 'files_changed')
          await filesChanged(tx, claimId, {
            actorId: staffId,
            reason: 'A file changed after the approval',
          });
        return { ...none, block: gate.block, message: gate.message };
      }
      if (!row.lawFirmId)
        return {
          ...none,
          block: 'not_law_firm',
          message: 'Invalid release: no active law firm to release it to',
        };
      const now = new Date();
      const resumed = isStopped(row);
      if (resumed) {
        // Back to work on the case the firm knows: its first release stays.
        if (!(await endStop(tx, claimId, staffId)))
          throw new Error('Invalid release: the claim changed; reload it');
      } else {
        await tx
          .update(claimsTable)
          .set({
            lawFirmReleasedAt: now,
            lawFirmReleasedBy: staffId,
            lawFirmRereleasedUntil: null,
            lawFirmStoppedAt: null,
            updatedAt: now,
          })
          .where(eq(claimsTable.id, claimId));
      }
      const details = {
        firmId: row.lawFirmId,
        resumed,
        approvedAt: row.reviewStatusAt?.toISOString() ?? null,
        approvedBy: row.reviewApprovedBy,
        office: officeOf(row).name,
        documents: gate.checks.documentVersion,
        a1002: {
          basis: gate.checks.a1002.basis,
          date: gate.checks.a1002.date,
          validUntil: gate.checks.a1002.validUntil,
        },
      };
      if (!resumed)
        await tx.insert(auditLogs).values({
          userId: staffId,
          action: 'law_firm_case_released',
          resource: 'claim',
          resourceId: claimId,
          details,
        });
      const state = row.workflowState ?? row.status ?? 'submitted';
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state,
        previousState: state,
        triggeredBy: 'admin',
        metadata: { action: 'released_to_firm', userId: staffId, ...details },
      });
      await closeReleaseTask(tx, claimId, {
        actorId: staffId,
        reason: 'Released to the law firm',
      });
      return {
        ...none,
        released: true,
        releasedAt: resumed ? row.lawFirmReleasedAt : now,
        first: !resumed,
      };
    }
  );
  const { first, ...answer } = result;
  if (first && answer.releasedAt) {
    // Drafts the "documents ready" mail and starts the posting watch.
    try {
      const { ClientUpdatesService } = await import('./client-updates');
      await ClientUpdatesService.onHandedToLawFirm(claimId, answer.releasedAt);
    } catch (error) {
      logger.error('Client-update handoff hook failed', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  }
  if (answer.block === 'a1002_too_old')
    answer.asked = await askForNewA1002(claimId, staffId, asOf);
  return answer;
}

/** The existing correction request: the case waits, nothing is rejected. */
async function askForNewA1002(
  claimId: string,
  staffId: string,
  asOf: Date
): Promise<{ emailed: boolean }> {
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const { a1002 } = await checksOf(row, db, asOf);
  const { ClaimReviewService } = await import('./claim-review');
  const { emailed } = await ClaimReviewService.requestCorrection(
    claimId,
    staffId,
    {
      message: newCertificateText(a1002, a1002.months),
      documentRole: 'certified_id_form',
    }
  );
  return { emailed };
}
