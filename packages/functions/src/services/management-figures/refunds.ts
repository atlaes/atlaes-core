/**
 * German pension refunds that arrived (launch handover ch. 12, "Website
 * refund statistics"): the credits booked to a case under Funds received,
 * by value date, each once. Read only; nothing in the platform reads these
 * figures, so they start no work.
 *
 * A credit is one row of claims.funds_receipts. Not counted, but shown with
 * the original entry:
 *   - taken back from its case (assignment_corrections): once the credit is
 *     booked to the right case, that new entry counts,
 *   - paid twice by the sender (the last old_process_decisions is `twice`):
 *     the refund was paid before and this money goes back.
 * A credit that is stopped while a manager checks whose it is, is shown on
 * its own: it counts once the check has let it go on.
 * A payment to the client that came back, instalments, fee transfers and
 * currency funding are other tables and never touch the figure.
 *
 * Not here: refunds only recorded in the external sheet or as payments of
 * the old process, and a debit by which the pension office takes money back
 * (the statements do not tell it from any other debit).
 */

import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  assignmentCorrections,
  oldProcessDecisions,
} from '../../drizzle/schema/money-corrections';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { users } from '../../drizzle/schema/shared';
import { isE2eTestAddress } from '../../utils/e2e';
import type { IsoDate } from '../payout-flow/deadlines';
import { sum, toCents, type Cents } from './money';
import { pageOf, type Page } from './paging';
import {
  changeOf,
  dayWithin,
  lastDayOf,
  type Change,
  type Period,
} from './periods';

export type CreditCorrection = 'taken_back' | 'paid_twice';

export interface RefundCredit {
  id: string;
  claimId: string;
  claimant: string;
  caseRef: string | null;
  /** The reference on the statement, else the one typed with the booking. */
  reference: string | null;
  payer: string | null;
  amountCents: Cents;
  valueDate: IsoDate;
  /** Stopped until a manager has checked whose payment it is. */
  checking: boolean;
  /** Neither this nor `checking`: it counts. */
  correction: {
    kind: CreditCorrection;
    on: string | null;
    reason: string | null;
  } | null;
}

export const REFUND_LISTS = ['counted', 'checking', 'corrected'] as const;
export type RefundList = (typeof REFUND_LISTS)[number];

export const listOf = (c: RefundCredit): RefundList =>
  c.correction ? 'corrected' : c.checking ? 'checking' : 'counted';

export interface RefundFigures {
  period: Period;
  count: number;
  amountCents: Cents;
  previousCount: number | null;
  previousAmountCents: Cents | null;
  countChange: Change;
  amountChange: Change;
  /** Value date in the period, but not verified: not counted yet. */
  checking: { count: number; amountCents: Cents };
  /** Value date in the period, but not counted. */
  corrected: { count: number; amountCents: Cents };
  /** All counted credits since the platform records them. */
  allTime: { count: number; amountCents: Cents; since: IsoDate | null };
}

/** Every GPR credit ever booked, newest value date first. */
export async function loadCredits(): Promise<RefundCredit[]> {
  const [rows, twice] = await Promise.all([
    db
      .select({
        id: fundsReceipts.id,
        claimId: fundsReceipts.claimId,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        caseRef: claimsTable.lawFirmRef,
        amount: fundsReceipts.amountReceived,
        valueDate: fundsReceipts.valueDate,
        releaseId: fundsReceipts.payoutReleaseId,
        releaseStatus: payoutReleases.status,
        stoppedAt: payoutReleases.assignmentStoppedAt,
        email: users.email,
        releaseReference: payoutReleases.statementReference,
        lineReference: statementLines.reference,
        payer: statementLines.payer,
        takenBackAt: assignmentCorrections.correctedAt,
        takenBackReason: assignmentCorrections.reason,
      })
      .from(fundsReceipts)
      .innerJoin(claimsTable, eq(claimsTable.id, fundsReceipts.claimId))
      .leftJoin(users, eq(users.id, claimsTable.userId))
      .leftJoin(
        payoutReleases,
        eq(payoutReleases.id, fundsReceipts.payoutReleaseId)
      )
      .leftJoin(
        assignmentCorrections,
        eq(assignmentCorrections.releaseId, fundsReceipts.payoutReleaseId)
      )
      // Taking a credit back cuts its link to the statement line.
      .leftJoin(
        statementLines,
        eq(
          statementLines.id,
          sql`coalesce(${fundsReceipts.statementLineId}, ${assignmentCorrections.statementLineId})`
        )
      )
      .where(eq(claimsTable.caseType, 'drv_refund'))
      .orderBy(desc(fundsReceipts.valueDate), desc(fundsReceipts.id)),
    db
      .select({
        entryId: oldProcessDecisions.entryId,
        claimId: oldProcessDecisions.claimId,
        decision: oldProcessDecisions.decision,
        releaseId: oldProcessDecisions.releaseId,
        reason: oldProcessDecisions.reason,
        at: oldProcessDecisions.decidedAt,
      })
      .from(oldProcessDecisions)
      .orderBy(desc(oldProcessDecisions.seq)),
  ]);
  // Per entry and case the last decision counts.
  const decided = new Set<string>();
  const paidTwice = new Map<string, { reason: string; at: Date }>();
  for (const d of twice) {
    const key = `${d.entryId}:${d.claimId}`;
    if (decided.has(key)) continue;
    decided.add(key);
    if (d.decision === 'twice' && d.releaseId)
      paidTwice.set(d.releaseId, { reason: d.reason, at: d.at });
  }
  return rows
    .filter((r) => !isE2eTestAddress(r.email))
    .map((r): RefundCredit => {
      const sender = r.releaseId ? paidTwice.get(r.releaseId) : undefined;
      return {
        id: r.id,
        claimId: r.claimId,
        claimant: [r.firstName, r.lastName].filter(Boolean).join(' '),
        caseRef: r.caseRef,
        reference: r.lineReference ?? r.releaseReference,
        payer: r.payer,
        amountCents: toCents(r.amount),
        valueDate: r.valueDate,
        checking: !!r.stoppedAt,
        correction: sender
          ? {
              kind: 'paid_twice',
              on: sender.at.toISOString(),
              reason: sender.reason,
            }
          : r.releaseStatus === 'cancelled'
            ? {
                kind: 'taken_back',
                on: r.takenBackAt?.toISOString() ?? null,
                reason: r.takenBackReason,
              }
            : null,
      };
    });
}

/** Pure, so that the rules are tested without a database. */
export function refundFigures(
  credits: RefundCredit[],
  period: Period
): RefundFigures {
  const counted = credits.filter((c) => listOf(c) === 'counted');
  const since = counted.reduce<IsoDate | null>(
    (a, c) => (!a || c.valueDate < a ? c.valueDate : a),
    null
  );
  const total = (rows: RefundCredit[]) => ({
    count: rows.length,
    amountCents: sum(rows.map((c) => c.amountCents)),
  });
  const apart = (list: RefundList) =>
    total(
      credits.filter(
        (c) => listOf(c) === list && dayWithin(c.valueDate, period.current)
      )
    );
  const now = total(
    counted.filter((c) => dayWithin(c.valueDate, period.current))
  );
  // Nothing was recorded yet: absent, not zero.
  const recorded =
    !!since && since <= lastDayOf(period.previous)
      ? total(counted.filter((c) => dayWithin(c.valueDate, period.previous)))
      : null;
  return {
    period,
    ...now,
    previousCount: recorded?.count ?? null,
    previousAmountCents: recorded?.amountCents ?? null,
    countChange: changeOf(now.count, recorded?.count ?? null),
    amountChange: changeOf(now.amountCents, recorded?.amountCents ?? null),
    checking: apart('checking'),
    corrected: apart('corrected'),
    allTime: { ...total(counted), since },
  };
}

export function creditsOf(
  credits: RefundCredit[],
  period: Period,
  list: RefundList,
  page: number
): Page<RefundCredit> {
  return pageOf(
    credits.filter(
      (c) => listOf(c) === list && dayWithin(c.valueDate, period.current)
    ),
    page
  );
}
