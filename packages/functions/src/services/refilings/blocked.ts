/**
 * What a second application is based on, and everything that keeps it from
 * going out: `refilingBlockedBy`. The release and the law firm's list and
 * download are refused by it. A posting that really happened is recorded all
 * the same, with a task for staff; so a reason added here counts everywhere.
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
import { ClientUpdatesService } from '../client-updates';
import { claimCase } from '../client-updates/case-columns';
import { activeRequests } from '../client-requests/store';
import { openCorrectionHold } from '../correction-hold-state';
import { answeredRejections, filingsOf, type Filing } from '../filings';
import { blockingObjection, filingOf } from '../filings/rejections';
import { signaturesMissing } from '../identity-correction-state';
import { drvPackClientFromClaim } from '../law-firm-pack';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError } from '../staff-tasks';
import { canPrint } from './letter';
import { mayNeedPaperOriginals } from './paper-originals';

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
  filings: Filing[];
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
  const filings = await filingsOf(claimId, exec);
  const open = rejections.filter((r) => !over.has(r.id));
  const rejection =
    (released
      ? rejections.find((r) => r.id === released.rejectionId)
      : // One of the last application before a leftover of an earlier one.
        (open.find((r) => filingOf(r, filings) === filings.at(-1)?.number) ??
        open[0])) ?? null;
  return {
    claim: found.claim,
    ended: found.ended as EndedState | null,
    submissionDate: dates?.submissionDate ?? null,
    pensionOffice: found.claim.drvOffice ?? null,
    rejection,
    row: released ?? rows.find((r) => r.rejectionId === rejection?.id) ?? null,
    filings,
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

/** Any rejection of the claim, also of an earlier application. */
async function objections(claimId: string, exec: any): Promise<string[]> {
  const rows: DrvRejectionRow[] = await exec
    .select()
    .from(drvRejections)
    .where(
      and(
        eq(drvRejections.claimId, claimId),
        eq(drvRejections.state, 'recorded')
      )
    );
  const reasons = await Promise.all(
    rows.map((r) => blockingObjection(r, exec))
  );
  return [...new Set(reasons.filter((x): x is string => !!x))];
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
  if (decision)
    return 'A decision on the refund is published, so nothing goes on as before';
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
  return receipt || release
    ? 'Money or a payout is recorded on the claim, so nothing goes on as before'
    : null;
}

/**
 * What keeps the claim itself from going on, whatever is filed: it ended, a
 * hold, an objection, a decision or money.
 */
export async function claimStops(
  claim: ClaimRow,
  ended: EndedState | null,
  exec: any
): Promise<string[]> {
  const out: string[] = [];
  if (ended) out.push(`The claim is ${ended}`);
  if (claim.submissionHold) out.push('The claim is on hold');
  if (await openCorrectionHold(claim.id, exec))
    out.push('The claim is on hold for a correction: end that hold first');
  out.push(...(await objections(claim.id, exec)));
  const paid = await paidOrDecided(claim.id, exec);
  if (paid) out.push(paid);
  const decision = await ClientUpdatesService.decisionState(claim.id, exec);
  if (decision === 'unchecked')
    out.push(
      'A refund decision waits to be checked: publish or reject it first'
    );
  else if (decision && !paid)
    out.push('A refund decision is on file, so nothing goes on as before');
  return out;
}

/** The same with the claim read here; for the client updates. */
export async function stopsOf(claimId: string, exec: any): Promise<string[]> {
  const [found] = await exec
    .select({ claim: claimsTable, ended: endedState })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return found ? claimStops(found.claim, found.ended, exec) : [];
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
  out.push(...(await claimStops(claim, ended, exec)));
  if (claim.handlingRoute !== 'law_firm' || !claim.lawFirmId)
    out.push('The claim is not with the law firm');
  if (!l.submissionDate) out.push('No first application was posted');
  if (row?.fullPackReason && (await signatureOutdated(claim.id, exec)))
    out.push(
      'The client has to sign again before the full application goes out'
    );
  if (row?.fullPackReason && (await mayNeedPaperOriginals(claim, exec)))
    out.push(
      'The pension office of this claim wants paper originals, or has to be verified for them, and new ones cannot be recorded for a second application yet. Send the letter with enclosures, not the full application'
    );
  if (!r) return [...out, 'No rejection with a planned refiling is recorded'];
  const last = l.filings.at(-1);
  if (last && last.number > 1 && filingOf(r, l.filings) !== last.number)
    out.push(
      `The application posted on ${last.filedOn} is not decided yet, and this rejection is about an earlier one. If that is wrong, correct the filing date in the rejection`
    );
  if (!r.resubmitFrom)
    out.push('Enter in the rejection when the waiting period ends');
  else if (r.resubmitFrom > on)
    out.push(`The waiting period ends on ${r.resubmitFrom}`);
  return row?.state === 'released'
    ? out
    : [...out, ...(await toPrepare(l, files, exec))];
}

/**
 * Every reason why the next application of a claim cannot go out now;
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
