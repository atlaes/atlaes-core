/**
 * The filings of a claim (launch handover v1.2 ch. 06, "Premature filing and
 * resubmission"): every application that really went to the pension office,
 * the first one kept when a second follows.
 *
 * `currentFiling` answers "which filing is the case about now". The clock
 * for updates, calls, warnings and the client's account is
 * `claims.submission_date`: it holds the date of the current filing and
 * nothing else, and only `recordLaterFiling` (./later.ts) starts it again.
 * `claims.law_firm_submitted_at` stays with the first filing: it closes the
 * first pack for good.
 *
 * No imports from the client updates or the rejections: both read this. No
 * filing table yet (before migration 0120): one filing, as the claim says.
 */

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import {
  claimFilings,
  type ClaimFilingRow,
} from '../../drizzle/schema/claim-filings';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { users } from '../../drizzle/schema/shared';
import { claimCase } from '../client-updates/case-columns';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';

type ClaimRow = typeof claimsTable.$inferSelect;

export interface Filing {
  /** 1 = the first application. */
  number: number;
  filedOn: IsoDate;
  route: string | null;
  channel: string | null;
  reference: string | null;
  packS3Key: string | null;
  releasedAt: Date | null;
  downloadedAt: Date | null;
  evidenceDocumentId: string | null;
  evidenceNote: string | null;
  answeredRejections: string[];
  recordedAt: Date | null;
  recordedBy: string | null;
}

/** The first filing as the claim shows it; null: nothing was posted. */
export function firstFilingOf(
  claim: ClaimRow,
  submissionDate: IsoDate | null
): Filing | null {
  const at = claim.lawFirmSubmittedAt ?? claim.submissionDispatchedAt;
  const filedOn = submissionDate ?? (at ? todayBerlin(at) : null);
  if (!filedOn) return null;
  const byFirm = !!claim.lawFirmSubmittedAt;
  return {
    number: 1,
    filedOn,
    route: byFirm
      ? 'law_firm'
      : claim.submissionDispatchedAt
        ? 'direct'
        : claim.handlingRoute,
    channel: byFirm
      ? claim.lawFirmSubmissionChannel
      : claim.submissionDispatchMethod,
    reference: claim.lawFirmRef,
    packS3Key: claim.submissionPackS3Key,
    releasedAt: claim.lawFirmReleasedAt ?? claim.directPackReleasedAt,
    downloadedAt: claim.lawFirmDownloadedAt,
    evidenceDocumentId: null,
    evidenceNote: null,
    answeredRejections: [],
    recordedAt:
      claim.lawFirmSubmissionSavedAt ??
      claim.submissionDispatchRecordedAt ??
      claim.lawFirmSubmittedAt,
    recordedBy: claim.submissionDispatchRecordedBy,
  };
}

const rowsOf = (claimIds: string[], exec: any): Promise<ClaimFilingRow[]> =>
  whenTableExists<ClaimFilingRow[]>(
    () =>
      exec
        .select()
        .from(claimFilings)
        .where(inArray(claimFilings.claimId, claimIds))
        .orderBy(asc(claimFilings.number)),
    []
  );

const claimWithDate = async (
  claimId: string,
  exec: any
): Promise<{ claim: ClaimRow; submissionDate: IsoDate | null } | null> => {
  const [claim] = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim) return null;
  // Not joined: both are the table "claims".
  const [dates] = await exec
    .select({ submissionDate: claimCase.submissionDate })
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  return { claim, submissionDate: dates?.submissionDate ?? null };
};

/** Every filing, the first one first. */
export async function filingsOf(
  claimId: string,
  exec: any = db
): Promise<Filing[]> {
  const rows = await rowsOf([claimId], exec);
  if (rows.some((r) => r.number > 1)) return rows;
  const row = await claimWithDate(claimId, exec);
  const first = row && firstFilingOf(row.claim, row.submissionDate);
  return first ? [first] : [];
}

/** The application the case is about now; null: none was posted. */
export async function currentFiling(
  claimId: string,
  exec: any = db
): Promise<Filing | null> {
  return (await filingsOf(claimId, exec)).at(-1) ?? null;
}

/**
 * The last filing when it is not the first one, else null. What happened on
 * the case before it (calls, updates sent, the six-month review) belongs to
 * an application that is over.
 */
export async function laterFiling(
  claimId: string,
  exec: any = db
): Promise<ClaimFilingRow | null> {
  const last = (await rowsOf([claimId], exec)).at(-1);
  return last && last.number > 1 ? last : null;
}

/** Rejections after which the application was filed again. */
export async function answeredRejections(
  claimIds: string[],
  exec: any = db
): Promise<Set<string>> {
  if (!claimIds.length) return new Set();
  const rows = await rowsOf(claimIds, exec);
  return new Set(rows.flatMap((r) => r.answeredRejections));
}

/** Their letters. */
export async function answeredLetters(claimId: string): Promise<Set<string>> {
  const ids = [...(await answeredRejections([claimId]))];
  if (!ids.length) return new Set();
  const rows: { letterId: string | null }[] = await db
    .select({ letterId: drvRejections.letterId })
    .from(drvRejections)
    .where(inArray(drvRejections.id, ids));
  return new Set(rows.flatMap((r) => r.letterId ?? []));
}

/**
 * Row 1 brought in line with the claim, which must have one filing only.
 * GPR only: the other services have no filing record.
 */
export async function saveFirstFiling(
  claimId: string,
  exec: any = db
): Promise<void> {
  const row = await claimWithDate(claimId, exec);
  if (!row || resolveCaseType(row.claim) !== 'drv_refund') return;
  const first = firstFilingOf(row.claim, row.submissionDate);
  if (!first) return;
  const {
    number,
    recordedAt,
    recordedBy,
    answeredRejections: _,
    ...facts
  } = first;
  const [by] = recordedBy
    ? await exec
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, recordedBy))
    : [];
  await exec
    .insert(claimFilings)
    .values({
      ...facts,
      claimId,
      number,
      recordedBy: by?.id ?? null,
      ...(recordedAt ? { recordedAt } : {}),
    })
    .onConflictDoUpdate({
      target: [claimFilings.claimId, claimFilings.number],
      set: { ...facts, updatedAt: new Date() },
      setWhere: sql`not exists (select 1 from ${claimFilings} as later where later.claim_id = ${claimId} and later.number > 1)`,
    });
}

/**
 * After a posting was recorded or corrected. Never stops that: the row is
 * only a copy, and is written again before a second filing is added.
 */
export async function keepFirstFiling(claimId: string): Promise<void> {
  try {
    await whenTableExists(async () => saveFirstFiling(claimId), undefined);
  } catch (error) {
    logger.error('First filing not copied', { claimId, ...toErrorMeta(error) });
  }
}

/** The date of the first filing was wrong; the clock runs from a later one. */
export async function correctFirstFiling(
  tx: any,
  claimId: string,
  filedOn: IsoDate
): Promise<void> {
  const [second] = await tx
    .select({ filedOn: claimFilings.filedOn })
    .from(claimFilings)
    .where(and(eq(claimFilings.claimId, claimId), eq(claimFilings.number, 2)));
  if (second && filedOn > second.filedOn)
    throw new Error(
      `Invalid correction: the application was filed again on ${second.filedOn}; the first filing cannot be later`
    );
  await tx
    .update(claimFilings)
    .set({ filedOn, updatedAt: new Date() })
    .where(and(eq(claimFilings.claimId, claimId), eq(claimFilings.number, 1)));
}

/** Updates written for the application the case is about now. */
export function sinceRecorded<T extends { createdAt: Date | null }>(
  tasks: T[],
  later: Pick<ClaimFilingRow, 'recordedAt'> | null
): T[] {
  return later ? tasks.filter((t) => t.createdAt! >= later.recordedAt) : tasks;
}

/** Entries of the case that belong to the application it is about now. */
export function sinceFiling<T extends { contactDate: IsoDate }>(
  contacts: T[],
  later: Pick<ClaimFilingRow, 'filedOn'> | null
): T[] {
  return later
    ? contacts.filter((c) => c.contactDate >= later.filedOn)
    : contacts;
}
