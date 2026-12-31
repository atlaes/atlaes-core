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
 *
 * `unchecked`: only an upload of the client that nobody has checked. It can
 * be a second copy of the same decision, so it proves nothing yet.
 */
export async function laterDecision(
  r: DrvRejectionRow,
  exec: any = db
): Promise<'decided' | 'unchecked' | null> {
  if (!r.claimId || !r.decisionDate) return null;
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
  if (rejection) return 'decided';
  const decisions: {
    source: string;
    publishedAt: Date | null;
    decisionDate: string | null;
    sha: string | null;
    handled: string | null;
  }[] = await exec
    .select({
      source: payoutDecisions.source,
      publishedAt: payoutDecisions.publishedAt,
      decisionDate: payoutDecisions.decisionDate,
      sha: lawFirmLetters.fileSha256,
      handled: lawFirmLetters.nextStepStatus,
    })
    .from(payoutDecisions)
    .leftJoin(
      lawFirmLetters,
      and(
        eq(lawFirmLetters.sourceType, 'payout_decision'),
        eq(lawFirmLetters.sourceId, payoutDecisions.id)
      )
    )
    .where(
      and(
        eq(payoutDecisions.claimId, r.claimId),
        ne(payoutDecisions.source, UPLOAD_REJECTED),
        newer(payoutDecisions.decisionDate, payoutDecisions.createdAt)
      )
    );
  const upload = (d: (typeof decisions)[number]) =>
    d.source === 'client_upload' && !d.publishedAt;
  if (decisions.some((d) => !upload(d))) return 'decided';
  if (!decisions.length) return null;
  const [own] = r.letterId
    ? await exec
        .select({ sha: lawFirmLetters.fileSha256 })
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, r.letterId))
    : [];
  // The same file, or settled by a person as nothing new.
  const known = (d: (typeof decisions)[number]) =>
    (!!d.sha && d.sha === own?.sha) ||
    (d.handled === 'done' &&
      !(d.decisionDate && d.decisionDate > r.decisionDate!));
  return decisions.some((d) => !known(d)) ? 'unchecked' : null;
}

const DECIDED =
  'A new decision is on this claim: record the outcome of the objection instead';
const UNCHECKED =
  'The client uploaded a decision nobody has checked: check it first. If it is a copy of the same decision, mark it as a duplicate under “DRV rejection” or reject the upload under “Payout”';

/** Why "still pending, no decision yet" (W2) may not be said; null: it may. */
export async function staleReason(
  r: DrvRejectionRow,
  exec: any = db
): Promise<string | null> {
  const later = await laterDecision(r, exec);
  if (later) return later === 'decided' ? DECIDED : UNCHECKED;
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
  return (await laterDecision(r, exec)) === 'decided' ? DECIDED : null;
}

/**
 * The same, and what a person can settle first: an upload nobody has
 * checked, and for W2 any letter nobody has read.
 */
export async function objectionProblem(
  r: DrvRejectionRow,
  kind: string,
  exec: any = db
): Promise<string | null> {
  if (!isObjectionKind(kind)) return null;
  const untrue = await untrueReason(r, kind, exec);
  if (untrue) return untrue;
  if (kind === 'objection_pending') return staleReason(r, exec);
  return (await laterDecision(r, exec)) ? UNCHECKED : null;
}

const recordedWith = (
  claimId: string,
  disposition: 'objection_submitted' | 'under_review',
  exec: any
): Promise<DrvRejectionRow[]> =>
  whenTableExists<DrvRejectionRow[]>(
    () =>
      exec
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.claimId, claimId),
            eq(drvRejections.state, 'recorded'),
            eq(drvRejections.disposition, disposition)
          )
        ),
    []
  );

/**
 * An objection on this claim was filed and has no outcome yet, also one
 * filed before its updates existed. While it is pending, no ordinary
 * update, call or reminder may start. For the services that would start
 * one; a second application asks `objectionBlocksRefiling`.
 */
export async function hasPendingObjection(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  for (const r of await recordedWith(claimId, 'objection_submitted', exec))
    if ((await objectionOf(r.id, exec))?.state !== 'resolved') return true;
  return false;
}

/**
 * No second application now: an objection is pending, or whether to object
 * is still under review. Reminders go on during a review, so they ask
 * `hasPendingObjection`.
 */
export const objectionBlocksRefiling = async (
  claimId: string,
  exec: any = db
): Promise<boolean> =>
  (await hasPendingObjection(claimId, exec)) ||
  (await recordedWith(claimId, 'under_review', exec)).length > 0;

/**
 * Outcomes without a decision by the pension office: the rejection stands,
 * staff write to the client from its record, and an objection can be filed
 * anew.
 */
export const ENDED_OUTCOMES = ['withdrawn', 'other'] as const;
export type EndedOutcome = (typeof ENDED_OUTCOMES)[number];
const isEnded = (o: DrvObjectionRow | null) =>
  o?.state === 'resolved' &&
  (ENDED_OUTCOMES as readonly string[]).includes(o.outcome ?? '');

/** "Objection submitted" saved now is a new filing, no corrected date. */
export const isFiledAnew = (
  o: DrvObjectionRow | null,
  filedOn: string | null
): boolean => isEnded(o) && !!filedOn && filedOn >= o!.outcomeOn!;

/** Why this filing day fits neither the ended objection nor a new one. */
export async function refilingProblem(
  rejectionId: string,
  filedOn: string,
  exec: any = db
): Promise<string | null> {
  const o = await objectionOf(rejectionId, exec);
  return isEnded(o) && !isFiledAnew(o, filedOn)
    ? `The objection ended on ${o!.outcomeOn}. A new one was filed on that day or later. To correct the old filing date, first choose “The outcome was a mistake” under “Objection”`
    : null;
}

/**
 * Objections that ended without a decision, by their rejection, with the
 * day. Another choice on the rejection afterwards (`cancelled`) changes
 * nothing about that; only a new filing clears it.
 */
export async function endedObjections(
  rejectionIds: string[],
  exec: any = db
): Promise<Map<string, { outcome: EndedOutcome; on: string }>> {
  if (!rejectionIds.length) return new Map();
  const rows = await whenTableExists<
    { id: string; outcome: EndedOutcome; on: string }[]
  >(
    () =>
      exec
        .select({
          id: drvObjections.rejectionId,
          outcome: drvObjections.outcome,
          on: drvObjections.outcomeOn,
        })
        .from(drvObjections)
        .where(
          and(
            inArray(drvObjections.rejectionId, rejectionIds),
            inArray(drvObjections.state, ['resolved', 'cancelled']),
            inArray(drvObjections.outcome, [...ENDED_OUTCOMES])
          )
        ),
    []
  );
  return new Map(rows.map(({ id, outcome, on }) => [id, { outcome, on }]));
}

/**
 * Pending objections that follow an earlier one of the same rejection, with
 * the day of the filing and since when the earlier one is over.
 */
export async function refiledObjections(
  rejectionIds: string[]
): Promise<Map<string, { filedOn: string; since: Date }>> {
  const out = new Map<string, { filedOn: string; since: Date }>();
  if (!rejectionIds.length) return out;
  const rows = await whenTableExists<{ id: string; filedOn: string | null }[]>(
    () =>
      db
        .select({
          id: drvObjections.rejectionId,
          filedOn: drvObjections.filedOn,
        })
        .from(drvObjections)
        .where(
          and(
            inArray(drvObjections.rejectionId, rejectionIds),
            eq(drvObjections.state, 'pending')
          )
        ),
    []
  );
  for (const { id, filedOn } of rows) {
    const since = filedOn && (await takenBackAt(id));
    if (since) out.set(id, { filedOn, since });
  }
  return out;
}

/**
 * When "Objection submitted" was last taken back, or filed anew after the
 * objection had ended; or null. What the client was told before that was
 * about another filing.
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
          'objection_refiled',
        ])
      )
    )
    .orderBy(desc(drvRejectionEvents.createdAt))
    .limit(1);
  return row?.at ?? null;
}
