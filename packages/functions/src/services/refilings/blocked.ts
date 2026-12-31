/**
 * What a second application is based on, and everything that keeps it from
 * going out: `refilingBlockedBy`. The release, the law firm's list and
 * download, and every recording of the posting ask it, so a reason added
 * here counts everywhere.
 */

import { and, desc, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import {
  claimRefilings,
  type ClaimRefilingRow,
} from '../../drizzle/schema/claim-refilings';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { clientTaskDocuments } from '../../drizzle/schema/client-updates';
import {
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { fundsReceipts } from '../../drizzle/schema/payout-queue';
import { documents } from '../../drizzle/schema/shared';
import { checksOf } from '../claim-checks';
import { endedState, type EndedState } from '../claim-ended';
import { claimCase } from '../client-updates/case-columns';
import { activeRequests } from '../client-requests/store';
import { openCorrectionHold } from '../correction-hold-state';
import { answeredRejections } from '../filings';
import { signaturesMissing } from '../identity-correction-state';
import { drvPackClientFromClaim } from '../law-firm-pack';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError } from '../staff-tasks';
import { canPrint } from './letter';

export type ClaimRow = typeof claimsTable.$inferSelect;

export interface EnclosureView {
  id: string;
  name: string;
  role: string;
  addedOn: IsoDate | null;
  /** Why it cannot go into the file; null: it can. */
  problem: string | null;
}

export interface Loaded {
  claim: ClaimRow;
  ended: EndedState | null;
  submissionDate: IsoDate | null;
  pensionOffice: string | null;
  /** The recorded rejection whose next step is to file again. */
  rejection: DrvRejectionRow | null;
  row: ClaimRefilingRow | null;
}

export async function load(claimId: string, exec: any = db): Promise<Loaded> {
  const [found] = await exec
    .select({ claim: claimsTable, ended: endedState })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!found) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(found.claim) !== 'drv_refund')
    throw new StaffTaskError(
      'Only a GPR claim can be filed again',
      400,
      'not_gpr'
    );
  const [dates] = await exec
    .select({ submissionDate: claimCase.submissionDate })
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  const over = await answeredRejections([claimId], exec);
  const rejections: DrvRejectionRow[] = await whenTableExists(
    () =>
      exec
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.claimId, claimId),
            eq(drvRejections.state, 'recorded'),
            eq(drvRejections.nextAction, 'schedule_resubmission')
          )
        )
        .orderBy(desc(drvRejections.recordedAt)),
    []
  );
  const rows: ClaimRefilingRow[] = await whenTableExists(
    () =>
      exec
        .select()
        .from(claimRefilings)
        .where(eq(claimRefilings.claimId, claimId)),
    []
  );
  // What the firm has comes first, whatever happened to the record since.
  const released = rows.find((r) => r.state === 'released') ?? null;
  const rejection =
    rejections.find((r) =>
      released ? r.id === released.rejectionId : !over.has(r.id)
    ) ?? null;
  return {
    claim: found.claim,
    ended: found.ended as EndedState | null,
    submissionDate: dates?.submissionDate ?? null,
    pensionOffice: found.claim.drvOffice ?? null,
    rejection,
    row: released ?? rows.find((r) => r.rejectionId === rejection?.id) ?? null,
  };
}

export interface EnclosureFile extends EnclosureView {
  type: string;
  s3Key: string;
}

/** The client's files on the claim that can go along. */
export async function enclosuresOf(
  claimId: string,
  exec: any = db
): Promise<EnclosureFile[]> {
  const columns = {
    id: documents.id,
    name: documents.fileName,
    type: documents.fileType,
    s3Key: documents.s3Key,
    status: documents.status,
    unchecked: documents.uncheckedReason,
    checkedAt: documents.checkedAt,
    createdAt: documents.createdAt,
  };
  const own = await exec
    .select({ ...columns, role: claimDocuments.documentRole })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(eq(claimDocuments.claimId, claimId));
  const requested = await exec
    .select({ ...columns, reviewedAt: clientTaskDocuments.reviewedAt })
    .from(clientTaskDocuments)
    .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
    .where(
      and(
        eq(clientTaskDocuments.claimId, claimId),
        isNull(clientTaskDocuments.removedAt)
      )
    );
  const seen = new Set<string>();
  return [
    ...own.map((d: any) => ({ ...d, open: false })),
    ...requested.map((d: any) => ({
      ...d,
      role: 'requested',
      open: !d.reviewedAt,
    })),
  ]
    .filter((d) => !seen.has(d.id) && seen.add(d.id))
    .map((d) => ({
      id: d.id,
      name: d.name,
      role: d.role,
      type: d.type,
      s3Key: d.s3Key,
      addedOn: d.createdAt ? todayBerlin(d.createdAt) : null,
      problem: !canPrint(d.type)
        ? 'Only PDF, JPG and PNG files can go into the file for the firm'
        : (d.unchecked && !d.checkedAt) || d.open
          ? 'Nobody has checked this file yet'
          : null,
    }));
}

export const SWITCHED_OFF =
  'Sending a second application to the law firm is switched off (Settings)';

/** Enabled by a manager, with the approved text. */
export async function refilingIsOn(exec: any = db): Promise<boolean> {
  const { releaseEnabled, letterText } =
    await OpsSettingsService.refiling(exec);
  return releaseEnabled && !!letterText.trim();
}

/**
 * MERGE SEAM, lane X7 (objections): replace the body with its
 * `hasPendingObjection(claimId, exec)` (services/objections/state.ts), which
 * also knows the outcome of an objection. Until then a filed objection
 * counts as pending for good. The tests "a pending objection …" in
 * routes/refilings.db.test.ts hold for both.
 */
export async function pendingObjection(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  const rows = await exec
    .select({ id: drvRejections.id })
    .from(drvRejections)
    .where(
      and(
        eq(drvRejections.claimId, claimId),
        eq(drvRejections.state, 'recorded'),
        eq(drvRejections.disposition, 'objection_submitted')
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * MERGE SEAM, lane X8 (sign again), which owns when a signature is out of
 * date: it extends `signaturesMissing`. The pack builder never stamps such a
 * signature; here the full application waits until the client signed again.
 */
export const signatureOutdated = (
  claimId: string,
  exec: any = db
): Promise<boolean> => signaturesMissing(claimId, exec);

/** A decision the client was shown, or money on its way. */
async function paidOrDecided(
  claimId: string,
  exec: any
): Promise<string | null> {
  const [decision] = await exec
    .select({ id: payoutDecisions.id })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, claimId),
        isNotNull(payoutDecisions.publishedAt)
      )
    )
    .limit(1);
  if (decision) return 'A decision on the refund is published';
  const [receipt] = await exec
    .select({ id: fundsReceipts.id })
    .from(fundsReceipts)
    .where(eq(fundsReceipts.claimId, claimId))
    .limit(1);
  const [release] = await exec
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        ne(payoutReleases.status, 'cancelled')
      )
    )
    .limit(1);
  return receipt || release ? 'A payout is recorded on the claim' : null;
}

/** What is still to do before the release; not asked again after it. */
async function toPrepare(
  l: Loaded,
  files: EnclosureFile[],
  exec: any
): Promise<string[]> {
  const { claim, rejection: r, row } = l;
  const out: string[] = [];
  if (!row?.contactedOn) out.push('Contact the client and record the answers');
  else if (r?.nextDate && row.contactedOn < r.nextDate)
    out.push(
      `The client was contacted before the follow-up date (${r.nextDate}): ask again`
    );
  if (!row?.reviewedAt)
    out.push('A manager has to check the changed circumstances');
  if ((await activeRequests(claim.id, exec)).length)
    out.push('A request to the client is still open or not checked');
  const chosen = row?.documentIds ?? [];
  for (const id of chosen) {
    const f = files.find((x) => x.id === id);
    if (!f) out.push('A chosen file is no longer on the claim: choose again');
    else if (f.problem) out.push(`${f.name}: ${f.problem}`);
  }
  if (!chosen.length && !row?.fullPackReason) out.push('Choose the enclosures');
  if (row?.fullPackReason) {
    const { missing } = drvPackClientFromClaim(claim);
    if (missing.length)
      out.push(`The full application needs: ${missing.join(', ')}`);
  }
  // Compared with the day it goes out; again when the posting is recorded.
  const a1002Goes =
    !!row?.fullPackReason ||
    files.some((f) => chosen.includes(f.id) && f.role === 'certified_id_form');
  if (a1002Goes) {
    const { a1002 } = await checksOf(claim, exec);
    if (!a1002.basis)
      out.push('Record the certification date of the A1002 first');
    else if (a1002.tooOld)
      out.push(
        `The A1002 could be filed until ${a1002.validUntil}: a new one is needed`
      );
  }
  return out;
}

export async function blockedReasons(
  l: Loaded,
  files: EnclosureFile[],
  exec: any = db,
  on: IsoDate = todayBerlin()
): Promise<string[]> {
  const { claim, rejection: r, row, ended } = l;
  const out: string[] = [];
  if (!(await refilingIsOn(exec))) out.push(SWITCHED_OFF);
  if (ended) out.push(`The claim is ${ended}`);
  if (claim.submissionHold) out.push('The claim is on hold');
  if (await openCorrectionHold(claim.id, exec))
    out.push('The claim is on hold for a correction: end that hold first');
  if (claim.handlingRoute !== 'law_firm' || !claim.lawFirmId)
    out.push('The claim is not with the law firm');
  if (!l.submissionDate) out.push('No first application was posted');
  if (await pendingObjection(claim.id, exec))
    out.push('An objection is pending: wait for its outcome');
  const paid = await paidOrDecided(claim.id, exec);
  if (paid) out.push(`${paid}: it cannot be filed again`);
  if (row?.fullPackReason && (await signatureOutdated(claim.id, exec)))
    out.push(
      'The client has to sign again before the full application goes out'
    );
  if (!r) return [...out, 'No rejection with a planned refiling is recorded'];
  if (!r.resubmitFrom)
    out.push('Enter in the rejection when the waiting period ends');
  else if (r.resubmitFrom > on)
    out.push(`The waiting period ends on ${r.resubmitFrom}`);
  return row?.state === 'released'
    ? out
    : [...out, ...(await toPrepare(l, files, exec))];
}

/**
 * Every reason why the second application of a claim cannot go out now;
 * empty: it can. Before the release that includes what is not prepared yet.
 * In a transaction pass it, after the claim was locked.
 */
export async function refilingBlockedBy(
  claimId: string,
  exec: any = db,
  /** The day it is posted. */
  on: IsoDate = todayBerlin()
): Promise<string[]> {
  return blockedReasons(
    await load(claimId, exec),
    await enclosuresOf(claimId, exec),
    exec,
    on
  );
}
