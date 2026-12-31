/**
 * Whether a case waits for a decision about the old process. Used wherever
 * money is booked or a stopped payout goes on.
 *
 * Entries are written under the exclusive lock and bookings read them under
 * the shared one: a booking either sees a new entry, or is finished before
 * it and is found by the check that follows the entry.
 */

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  oldProcessDecisions,
  oldProcessPayments,
  type OldProcessDecisionRow,
  type OldProcessPayment,
} from '../../drizzle/schema/money-corrections';
import { entryText, oldProcessHits, type OldProcessHit } from './match';

export type ClaimPerson = Pick<
  typeof claimsTable.$inferSelect,
  'id' | 'firstName' | 'lastName' | 'vsnr' | 'lawFirmRef'
>;

export const lockEntries = (tx: any) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('old-process-payments'))`
  );
const lockEntriesShared = (tx: any) =>
  tx.execute(
    sql`select pg_advisory_xact_lock_shared(hashtext('old-process-payments'))`
  );

export interface EntryHit {
  entry: OldProcessPayment;
  claim: ClaimPerson;
  by: OldProcessHit;
  /** The decision in force. */
  decision: OldProcessDecisionRow | null;
}

/**
 * `same` without a payout: the old process paid, and the credit has not
 * arrived here yet. When it does, it must not be booked. `twice` always
 * names the second credit, so another one of the case is free.
 */
export const waits = (h: Pick<EntryHit, 'decision'>): boolean =>
  !h.decision || (h.decision.decision === 'same' && !h.decision.releaseId);

export async function hitsOf(
  claims: ClaimPerson[],
  executor: any = db,
  entryIds?: string[]
): Promise<EntryHit[]> {
  if (!claims.length || entryIds?.length === 0) return [];
  const entries: OldProcessPayment[] = (
    await executor
      .select()
      .from(oldProcessPayments)
      .where(isNull(oldProcessPayments.removedAt))
      .orderBy(asc(oldProcessPayments.createdAt))
  ).filter((e: OldProcessPayment) => !entryIds || entryIds.includes(e.id));
  const hits = oldProcessHits(entries, claims);
  if (!hits.length) return [];
  const decided: OldProcessDecisionRow[] = await executor
    .select()
    .from(oldProcessDecisions)
    .where(
      inArray(oldProcessDecisions.entryId, [
        ...new Set(hits.map((h) => h.entry.id)),
      ])
    )
    .orderBy(asc(oldProcessDecisions.seq));
  const last = new Map(decided.map((d) => [`${d.entryId}:${d.claimId}`, d]));
  return hits.map((h) => ({
    ...h,
    decision: last.get(`${h.entry.id}:${h.claim.id}`) ?? null,
  }));
}

/** This payout is the second one of a refund the sender paid twice. */
export async function recordedTwice(
  executor: any,
  releaseId: string
): Promise<boolean> {
  const named: OldProcessDecisionRow[] = await executor
    .select()
    .from(oldProcessDecisions)
    .where(eq(oldProcessDecisions.releaseId, releaseId));
  if (!named.some((d) => d.decision === 'twice')) return false;
  const inForce: OldProcessDecisionRow[] = await executor
    .select({ d: oldProcessDecisions })
    .from(oldProcessDecisions)
    .innerJoin(
      oldProcessPayments,
      eq(oldProcessPayments.id, oldProcessDecisions.entryId)
    )
    .where(
      and(
        eq(oldProcessDecisions.claimId, named[0].claimId),
        isNull(oldProcessPayments.removedAt)
      )
    )
    .orderBy(asc(oldProcessDecisions.seq))
    .then((rows: { d: OldProcessDecisionRow }[]) => [
      ...new Map(rows.map(({ d }) => [d.entryId, d])).values(),
    ]);
  return inForce.some(
    (d) => d.decision === 'twice' && d.releaseId === releaseId
  );
}

/** What staff read where a case waits. */
export const waitText = (hits: EntryHit[]): string =>
  `This refund is on the list of the old process (${hits.map((h) => entryText(h.entry)).join('; ')}). ${
    hits.some((h) => !h.decision)
      ? 'A manager decides under Funds received → Old process whether it is the same money.'
      : 'A manager decided that it is the same money: mark the credit as handled outside the platform.'
  }`;

/** The text to refuse with, else null. Inside the transaction that books. */
export async function oldProcessBlock(
  tx: any,
  claimId: string
): Promise<string | null> {
  await lockEntriesShared(tx);
  const [claim]: ClaimPerson[] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const open = claim ? (await hitsOf([claim], tx)).filter(waits) : [];
  return open.length ? waitText(open) : null;
}
