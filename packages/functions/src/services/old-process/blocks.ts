/**
 * Whether a case waits for a decision about the old process. Used wherever
 * money is booked or a stopped payout goes on.
 *
 * Entries are written under the exclusive lock and bookings read them under
 * the shared one: a booking either sees a new entry, or is finished before
 * it and is found by the check that follows the entry.
 */

import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { statementLines } from '../../drizzle/schema/payout-queue';
import {
  assignmentCorrections,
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

/** The decisions in force about a case, one per entry of the list. */
async function decisionsInForce(
  executor: any,
  claimId: string
): Promise<(OldProcessDecisionRow & { amount: string | null })[]> {
  const rows: { d: OldProcessDecisionRow; amount: string | null }[] =
    await executor
      .select({ d: oldProcessDecisions, amount: oldProcessPayments.amount })
      .from(oldProcessDecisions)
      .innerJoin(
        oldProcessPayments,
        eq(oldProcessPayments.id, oldProcessDecisions.entryId)
      )
      .where(
        and(
          eq(oldProcessDecisions.claimId, claimId),
          isNull(oldProcessPayments.removedAt)
        )
      )
      .orderBy(asc(oldProcessDecisions.seq));
  return [
    ...new Map(
      rows.map(({ d, amount }) => [d.entryId, { ...d, amount }])
    ).values(),
  ];
}

/** Decisions in force that the sender paid a refund of this case twice. */
export const twiceInForce = async (
  executor: any,
  claimId: string
): Promise<OldProcessDecisionRow[]> =>
  (await decisionsInForce(executor, claimId)).filter(
    (d) => d.decision === 'twice'
  );

/** A refund of this case that, as a manager decided, the old process paid. */
export interface OldProcessRefund extends Pick<
  OldProcessDecisionRow,
  'releaseId' | 'decidedAt'
> {
  decision: 'same' | 'twice';
  /** As on the list; null: not on record. */
  amount: string | null;
}

/** In the order they were decided. */
export const oldProcessRefunds = async (
  executor: any,
  claimId: string
): Promise<OldProcessRefund[]> =>
  (await decisionsInForce(executor, claimId))
    .filter((d) => d.decision !== 'separate')
    .sort((a, b) => a.seq - b.seq) as OldProcessRefund[];

/** This payout is the second one of a refund the sender paid twice. */
export async function recordedTwice(
  executor: any,
  releaseId: string
): Promise<boolean> {
  const [release] = await executor
    .select({ claimId: payoutReleases.claimId })
    .from(payoutReleases)
    .where(eq(payoutReleases.id, releaseId));
  return (
    !!release &&
    (await twiceInForce(executor, release.claimId)).some(
      (d) => d.releaseId === releaseId
    )
  );
}

const TO_SENDER =
  'This money was paid a second time by the sender and goes back to them. It is not booked to a case. If that was wrong, a manager decides again under Funds received → Old process.';

/**
 * The credit is the second payment of a sender: null, or the text to refuse
 * its booking with, on whatever case. One typed by hand has no line; it is
 * the same money when amount and day are those of a marked payment of the
 * case. Inside the transaction that books.
 */
export async function belongsToSender(
  tx: any,
  credit: {
    claimId: string;
    lineId: string | null;
    amountEur: number;
    valueDate: string;
  }
): Promise<string | null> {
  await lockEntriesShared(tx);
  const { lineId } = credit;
  if (!lineId) {
    for (const d of await twiceInForce(tx, credit.claimId)) {
      const [paid] = d.releaseId
        ? await tx
            .select({
              amount: payoutReleases.amountReceivedEur,
              day: payoutReleases.valueDate,
            })
            .from(payoutReleases)
            .where(eq(payoutReleases.id, d.releaseId))
        : d.statementLineId
          ? await tx
              .select({
                amount: statementLines.amount,
                day: statementLines.valueDate,
              })
              .from(statementLines)
              .where(eq(statementLines.id, d.statementLineId))
          : [];
      if (
        paid?.day === credit.valueDate &&
        Math.round(Number(paid.amount) * 100) ===
          Math.round(credit.amountEur * 100)
      )
        return TO_SENDER;
    }
    return null;
  }
  // Named itself, or through the payout it was taken back from.
  const from: { id: string }[] = await tx
    .select({ id: assignmentCorrections.releaseId })
    .from(assignmentCorrections)
    .where(eq(assignmentCorrections.statementLineId, lineId));
  const releases = from.map((r) => r.id);
  const marked: OldProcessDecisionRow[] = await tx
    .select()
    .from(oldProcessDecisions)
    .where(
      and(
        eq(oldProcessDecisions.decision, 'twice'),
        or(
          eq(oldProcessDecisions.statementLineId, lineId),
          releases.length
            ? inArray(oldProcessDecisions.releaseId, releases)
            : undefined
        )
      )
    );
  for (const claimId of new Set(marked.map((d) => d.claimId)))
    if (
      (await twiceInForce(tx, claimId)).some((d) =>
        marked.some((m) => m.id === d.id)
      )
    )
      return TO_SENDER;
  return null;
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
