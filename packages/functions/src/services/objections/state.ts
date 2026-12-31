/**
 * What an objection allows right now. Reads only, and no imports of the
 * services that ask (drv-rejections/messages.ts).
 */

import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../../utils/db';
import {
  drvObjections,
  type DrvObjectionRow,
} from '../../drizzle/schema/drv-objections';
import {
  drvRejectionEvents,
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { payoutDecisions, UPLOAD_REJECTED } from '../../drizzle/schema/payout';
import { whenTableExists } from '../../utils/missing-table';

export async function objectionOf(
  rejectionId: string,
  exec: any = db
): Promise<DrvObjectionRow | null> {
  const [row] = await whenTableExists<DrvObjectionRow[]>(
    () =>
      exec
        .select()
        .from(drvObjections)
        .where(eq(drvObjections.rejectionId, rejectionId))
        .limit(1),
    []
  );
  return row ?? null;
}

/** Filed, and the rejection still says so. */
export const isPending = (
  o: DrvObjectionRow | null,
  r: Pick<DrvRejectionRow, 'state' | 'disposition'>
): boolean =>
  o?.state === 'pending' &&
  r.state === 'recorded' &&
  r.disposition === 'objection_submitted';

/** A letter of the claim nobody has dealt with; the proof is no news. */
async function openLetter(r: DrvRejectionRow, exec: any): Promise<boolean> {
  const [row] = await exec
    .select({ id: lawFirmLetters.id })
    .from(lawFirmLetters)
    .where(
      and(
        or(
          eq(lawFirmLetters.claimId, r.claimId!),
          and(
            isNull(lawFirmLetters.claimId),
            eq(lawFirmLetters.knownClaimId, r.claimId!)
          )
        ),
        ne(lawFirmLetters.channel, 'client_decision'),
        or(
          eq(lawFirmLetters.status, 'needs_review'),
          eq(lawFirmLetters.nextStepStatus, 'pending')
        ),
        r.letterId ? ne(lawFirmLetters.id, r.letterId) : undefined,
        r.objectionEvidenceId
          ? sql`${lawFirmLetters.documentId} is distinct from ${r.objectionEvidenceId}`
          : undefined
      )
    )
    .limit(1);
  return !!row;
}

/**
 * A rejection or refund decision newer than the one objected to: by the
 * decision's own date, and on the same day (or without a date) by the order
 * the two came in. Not by the day of the filing or of "Objection
 * submitted": staff correct those later, and a decision must not vanish
 * behind the correction.
 */
export async function laterDecision(
  r: DrvRejectionRow,
  exec: any = db
): Promise<boolean> {
  if (!r.claimId || !r.decisionDate) return false;
  const newer = (decidedOn: AnyPgColumn, cameIn: AnyPgColumn) =>
    or(
      gt(decidedOn, r.decisionDate),
      and(
        or(isNull(decidedOn), eq(decidedOn, r.decisionDate)),
        gt(cameIn, r.createdAt)
      )
    );
  const [rejection] = await exec
    .select({ id: drvRejections.id })
    .from(drvRejections)
    .where(
      and(
        eq(drvRejections.claimId, r.claimId),
        ne(drvRejections.id, r.id),
        eq(drvRejections.state, 'recorded'),
        newer(drvRejections.decisionDate, drvRejections.createdAt)
      )
    )
    .limit(1);
  if (rejection) return true;
  const [decision] = await exec
    .select({ id: payoutDecisions.id })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, r.claimId),
        ne(payoutDecisions.source, UPLOAD_REJECTED),
        newer(payoutDecisions.decisionDate, payoutDecisions.createdAt)
      )
    )
    .limit(1);
  return !!decision;
}

const DECIDED =
  'A new decision is on this claim: record the outcome of the objection instead';

/** Why "still pending, no decision yet" (W2) may not be said; null: it may. */
export async function staleReason(
  r: DrvRejectionRow,
  exec: any = db
): Promise<string | null> {
  if (await laterDecision(r, exec)) return DECIDED;
  return (await openLetter(r, exec))
    ? 'A letter on this claim has not been dealt with: read it first, then check whether this update is still true'
    : null;
}

export const isObjectionKind = (kind: string): boolean =>
  kind === 'objection_submitted' || kind === 'objection_pending';

/** Why W1 or W2 is no longer true, whatever staff do now; null: it is. */
export async function untrueReason(
  r: DrvRejectionRow,
  kind: string,
  exec: any = db
): Promise<string | null> {
  if (!isObjectionKind(kind)) return null;
  if ((await objectionOf(r.id, exec))?.state === 'resolved')
    return 'The outcome of the objection is recorded, so this text is no longer true';
  return (await laterDecision(r, exec)) ? DECIDED : null;
}

/** The same, and for W2 a letter nobody has read: that one can be settled. */
export async function objectionProblem(
  r: DrvRejectionRow,
  kind: string,
  exec: any = db
): Promise<string | null> {
  return (
    (await untrueReason(r, kind, exec)) ??
    (kind === 'objection_pending' ? staleReason(r, exec) : null)
  );
}

/**
 * An objection on this claim was filed and has no outcome yet, also one
 * filed before its updates existed. While it is pending, no ordinary
 * update, call or reminder may start, and the application is not filed
 * again. For every service that would start one.
 */
export async function hasPendingObjection(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  const filed = await whenTableExists<DrvRejectionRow[]>(
    () =>
      exec
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.claimId, claimId),
            eq(drvRejections.state, 'recorded'),
            eq(drvRejections.disposition, 'objection_submitted')
          )
        ),
    []
  );
  for (const r of filed)
    if ((await objectionOf(r.id, exec))?.state !== 'resolved') return true;
  return false;
}

/** Objections that were withdrawn, by their rejection, with the day. */
export async function withdrawnObjections(
  rejectionIds: string[],
  exec: any = db
): Promise<Map<string, string>> {
  if (!rejectionIds.length) return new Map();
  const rows = await whenTableExists<{ id: string; on: string }[]>(
    () =>
      exec
        .select({ id: drvObjections.rejectionId, on: drvObjections.outcomeOn })
        .from(drvObjections)
        .where(
          and(
            inArray(drvObjections.rejectionId, rejectionIds),
            eq(drvObjections.state, 'resolved'),
            eq(drvObjections.outcome, 'withdrawn')
          )
        ),
    []
  );
  return new Map(rows.map((o) => [o.id, o.on]));
}

/**
 * When "Objection submitted" was last taken back, or null. What the client
 * was told before that was about a filing that never happened.
 */
export async function takenBackAt(
  rejectionId: string,
  exec: any = db
): Promise<Date | null> {
  const [row] = await exec
    .select({ at: drvRejectionEvents.createdAt })
    .from(drvRejectionEvents)
    .where(
      and(
        eq(drvRejectionEvents.rejectionId, rejectionId),
        inArray(drvRejectionEvents.action, [
          'disposition_under_review',
          'disposition_no_objection',
          'objection_cancelled',
        ])
      )
    )
    .orderBy(desc(drvRejectionEvents.createdAt))
    .limit(1);
  return row?.at ?? null;
}
