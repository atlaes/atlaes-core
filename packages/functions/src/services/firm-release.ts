/**
 * The release of a GPR case to the law firm (launch handover v1.2 ch. 03
 * and 13): only a person selects it. Approval, the filing date, a hold that
 * ends, an assignment or the daily job never release it; at most a staff
 * task says that it is ready (staff-tasks/release-ready.ts).
 *
 * Checked again here, under a lock on the claim: the ordinary gate (hold,
 * ATLAES check, open corrections, papers, filing date, withdrawal), that no
 * file changed since the approval, the pension office and its address, the
 * data of the pack, the age of the certified A1002, and that an office which
 * takes paper originals only is not sent a pack signed online. A case the firm has
 * is not handed over a second time; one it was stopped with goes back with
 * "Resume submission" (correction-holds.ts), through the same gate.
 *
 * Other services keep LawFirmService.releaseToFirm / releaseIfReady.
 */

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { clientRequests } from '../drizzle/schema/client-requests';
import { auditLogs, users } from '../drizzle/schema/shared';
import { SURVIVOR_ITEM, type A1002Age } from './claim-check-rules';
import { checksOf, filesChanged, type ClaimChecks } from './claim-checks';
import { releaseBlockMessage, type ReleaseBlock } from './claim-review-rules';
import { postedByDate } from './document-signing/pack-current';
import { endStop, isStopped } from './firm-stop';
import { syncSignatureTask } from './identity-signature-task';
import { gateInputOf, officeOf, releaseBlockOf } from './law-firm';
import { drvPackClientFromClaim } from './law-firm-pack';
import { keepOriginalsWithRelease } from './paper-originals';
import { releaseOriginalsBlock } from './paper-originals/state';
import { enclosuresNotOnFile } from './survivor-enclosures';
import { compactNumber } from './survivor-claim';
import { withSurvivorPack } from './survivor-pack';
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
  /** Why the claim goes back to the check, when it is not a file. */
  reopened?: string;
}

const enclosuresText = (missing: string[]) =>
  `the survivor pack cannot be built: missing or not readable: ${missing.join(', ')}. Ask the client for a new file or replace it on the claim`;

/**
 * Everything that is checked before the firm gets a GPR case, for the first
 * release and for resuming one that was stopped. Only reads: it releases
 * nothing and changes no date. "Resume submission" after a correction asks
 * it with `duringCorrection`, inside its transaction with `tx`.
 */
export async function gprGateOf(
  row: ClaimRow,
  asOf = new Date(),
  opts: { tx?: Executor; duringCorrection?: boolean } = {}
): Promise<GprGate> {
  const checks = await checksOf(row, opts.tx ?? db, asOf);
  const ordinary = await releaseBlockOf(row, asOf, opts);
  const no = (block: ReleaseBlock, why: string): GprGate => ({
    block,
    message: `Invalid release: ${why}`,
    checks,
  });
  // A posting date staff recorded says that the application is at the pension
  // office. So nothing is signed again for it (document-signing), and it does
  // not go to the firm as a first filing either: both ask `postedByDate`.
  if (
    !(ordinary && ['draft', 'ended', 'not_law_firm'].includes(ordinary)) &&
    (await postedByDate([row.id], opts.tx ?? db)).has(row.id)
  )
    return no(
      'posting_recorded',
      'a posting date is recorded for this application, so it counts as posted: nothing is signed again, and it does not go to the law firm as a new application. If the date is wrong, tell a manager.'
    );
  if (ordinary)
    return {
      block: ordinary,
      message: releaseBlockMessage(ordinary, gateInputOf(row, asOf)),
      checks,
    };
  if (checks.changedSinceApproval)
    return no(
      'files_changed',
      'a file changed after the approval; check and approve the claim again'
    );
  const claim = await withSurvivorPack(row, opts.tx ?? db);
  const { missing } = drvPackClientFromClaim(claim);
  if (missing.length)
    return no(
      'pack_data_missing',
      `the pack cannot be built yet; missing: ${missing.join(', ')}`
    );
  if (claim.survivorPack) {
    if (checks.states.some((s) => s.key === SURVIVOR_ITEM && s.answer !== 'ok'))
      return {
        ...no(
          'files_changed',
          'the late spouse’s pack data or the pack’s warnings changed after the approval; check and approve the claim again'
        ),
        reopened: 'The late spouse’s pack data changed after the approval',
      };
    const enclosures = await enclosuresNotOnFile(row.id, opts.tx ?? db);
    if (enclosures.length)
      return no('enclosures_missing', enclosuresText(enclosures));
  }
  const office = officeOf(claim);
  if (!office.name || !office.address)
    return no(
      'office_unknown',
      'the pension office or its mailing address is not known; correct or waive the insurance number, or check the nationality and the country of residence in the pack data'
    );
  if (!checks.a1002.basis)
    return no(
      'a1002_date_unknown',
      'record the certification date of the A1002 first'
    );
  if (checks.a1002.tooOld)
    return no('a1002_too_old', tooOldText(checks.a1002, checks.a1002.months));
  const originals = await releaseOriginalsBlock(row, opts.tx ?? db);
  if (originals) return no('originals_missing', originals);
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

export interface A1002Request {
  emailed: boolean;
  /** The client had been asked before: nothing was sent now. */
  before: { at: Date; by: string | null } | null;
}

export interface PersonRelease {
  released: boolean;
  /** The firm had it before: nothing was changed. */
  alreadyReleased: boolean;
  releasedAt: Date | null;
  block: ReleaseBlock | null;
  message: string | null;
  /** The request to the client for a new A1002, when it was asked for. */
  asked: A1002Request | null;
}

/**
 * Release to the law firm, selected by a staff member (the route checks the
 * right `claims.release`). Never throws for a block: the answer says what
 * is in the way. With `askClient` it never releases: it asks the client for
 * a new A1002 when the one on the claim is too old. Without it nobody is
 * written to.
 */
export async function releaseByPerson(
  claimId: string,
  staffId: string,
  asOf = new Date(),
  opts: { askClient?: boolean } = {}
): Promise<PersonRelease> {
  const { LawFirmService } = await import('./law-firm');
  const [before] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!before) throw new Error('Claim not found');
  if (!releasedByPersonOnly(before))
    throw new Error('Invalid release: only for German pension refunds');
  if (opts.askClient) return askClient(before, staffId, asOf);
  const survivorPack = (await withSurvivorPack(before)).survivorPack;
  const open =
    !before.lawFirmId || survivorPack
      ? !(await gprGateOf(before, asOf)).block
      : false;
  // Opens every page, so not in the gate, which every screen asks.
  if (survivorPack && open && !withFirm(before)) {
    const unreadable = await LawFirmService.survivorEnclosuresMissing(claimId);
    if (unreadable.length)
      return {
        released: false,
        alreadyReleased: false,
        releasedAt: null,
        block: 'enclosures_missing',
        message: `Invalid release: ${enclosuresText(unreadable)}`,
        asked: null,
      };
  }
  if (!before.lawFirmId && open)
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
      const gate = await gprGateOf(row, asOf, { tx });
      if (gate.block) {
        if (gate.block === 'files_changed')
          await filesChanged(tx, claimId, {
            actorId: staffId,
            reason: gate.reopened ?? 'A file changed after the approval',
          });
        return { ...none, block: gate.block, message: gate.message };
      }
      // The number other services find the claim by: the insured person's.
      // Waived: none, or letters and payouts would find it by the client's own.
      const number = compactNumber(row.lateSpouse?.svNummer) || null;
      if (survivorPack && number !== row.vsnr)
        await tx
          .update(claimsTable)
          .set({ vsnr: number })
          .where(eq(claimsTable.id, claimId));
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
        const { CorrectionHoldsService } = await import('./correction-holds');
        await CorrectionHoldsService.endWithRelease(tx, row, staffId);
      }
      await keepOriginalsWithRelease(tx, row);
      const details = {
        firmId: row.lawFirmId,
        resumed,
        approvedAt: row.reviewStatusAt?.toISOString() ?? null,
        approvedBy: row.reviewApprovedBy,
        office: officeOf(await withSurvivorPack(row, tx)).name,
        documents: gate.checks.documentVersion,
        ...(survivorPack && row.vsnr && number !== row.vsnr
          ? { replacedInsuranceNumber: row.vsnr }
          : {}),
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
      await syncSignatureTask(tx, claimId, staffId);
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
  return answer;
}

/** The correction with the client that asks for a new certified form. */
async function openA1002Request(
  claimId: string
): Promise<A1002Request['before']> {
  const [row] = await db
    .select({ at: clientRequests.createdAt, by: users.email })
    .from(clientRequests)
    .leftJoin(users, eq(users.id, clientRequests.requestedBy))
    .where(
      and(
        eq(clientRequests.claimId, claimId),
        eq(clientRequests.kind, 'correction'),
        eq(clientRequests.documentRole, 'certified_id_form'),
        eq(clientRequests.state, 'open')
      )
    )
    .orderBy(desc(clientRequests.createdAt))
    .limit(1);
  return row ?? null;
}

/** The existing correction request: the case waits, nothing is rejected. */
async function askClient(
  row: ClaimRow,
  staffId: string,
  asOf: Date
): Promise<PersonRelease> {
  const gate = await gprGateOf(row, asOf);
  const answer = {
    released: false,
    alreadyReleased: false,
    releasedAt: null,
    block: gate.block,
    message: gate.message,
    asked: null,
  };
  const before = await openA1002Request(row.id);
  if (before && gate.block === 'review_changes_requested')
    return { ...answer, asked: { emailed: false, before } };
  if (withFirm(row) || gate.block !== 'a1002_too_old')
    return {
      ...answer,
      message:
        gate.message ??
        'Invalid request: the A1002 is not too old any more; reload the claim',
    };
  const { a1002 } = gate.checks;
  const { ClaimReviewService } = await import('./claim-review');
  const { emailed, emailedBefore } = await ClaimReviewService.requestCorrection(
    row.id,
    staffId,
    {
      message: newCertificateText(a1002, a1002.months),
      documentRole: 'certified_id_form',
    }
  );
  return {
    ...answer,
    asked: {
      emailed,
      // A colleague pressed at the same moment.
      before: emailedBefore ? await openA1002Request(row.id) : null,
    },
  };
}
