/**
 * Yearly settlement of small refunds (handover v1.2 ch. 07). When the fee of
 * a first payout is EUR 178.50 or less, the law firm keeps nothing back and
 * invoices ATLAES its full fee once a year instead: once per mandate, ever.
 * A later payout neither adds a second one nor keeps the fee back.
 *
 * What is owed is read from the funds receipts each time, so it cannot
 * drift; only what the firm's invoice settled is stored
 * (small_refund_settlements, one row per claim).
 */

import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable, isBavCashout } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  fundsReceipts,
  smallRefundSettlements,
} from '../drizzle/schema/payout-queue';
import { payoutFeeConfig } from './payout-queue/config';
import { toCsv } from './statement-import/overview';

/**
 * CompanyPension small refunds. false: as before this settlement, every
 * small payout is listed and exported, and none is marked as settled here.
 * true: the GPR rule, one fee per mandate, settled with the firm's invoice.
 * Open question to the client.
 */
export const COMPANY_PENSION_SETTLED_ONCE_PER_MANDATE: boolean = false;

export interface SmallRefund {
  claimId: string | null;
  clientId: string | null;
  name: string;
  service: 'GPR' | 'CompanyPension' | null;
  /** Of the first payout: the year it is owed for. */
  year: number;
  valueDate: string | null;
  amountReceived: number | null;
  fee: number | null;
  /** What the firm invoices. */
  owed: number;
  /**
   * open: to be settled. retained: not owed, a later payout kept the fee
   * back (before 30 Dec 2026). settled: on an invoice of the firm. listed:
   * CompanyPension, only listed (COMPANY_PENSION_SETTLED_ONCE_PER_MANDATE).
   */
  state: 'open' | 'retained' | 'settled' | 'listed';
  settledAt: string | null;
  reference: string | null;
}

export class SettlementError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409
  ) {
    super(message);
  }
}

export async function smallRefunds(tx: any = db): Promise<SmallRefund[]> {
  const receipts = await tx
    .select({ receipt: fundsReceipts, claim: claimsTable })
    .from(fundsReceipts)
    .innerJoin(claimsTable, eq(claimsTable.id, fundsReceipts.claimId))
    .leftJoin(
      payoutReleases,
      eq(payoutReleases.id, fundsReceipts.payoutReleaseId)
    )
    // Funds recorded wrongly and cancelled are recorded again.
    .where(sql`${payoutReleases.status} is distinct from 'cancelled'`)
    .orderBy(asc(fundsReceipts.valueDate), asc(fundsReceipts.createdAt));
  const settled: (typeof smallRefundSettlements.$inferSelect)[] = await tx
    .select()
    .from(smallRefundSettlements);

  const list: SmallRefund[] = [];
  const seen = new Set<string>();
  for (const { receipt, claim } of receipts) {
    const listed =
      isBavCashout(claim) && !COMPANY_PENSION_SETTLED_ONCE_PER_MANDATE;
    if (!receipt.smallRefund || (seen.has(claim.id) && !listed)) continue;
    seen.add(claim.id);
    const mark = listed
      ? undefined
      : settled.find((s) => s.claimId === claim.id);
    const retained = receipts.some(
      (r: any) => r.claim.id === claim.id && Number(r.receipt.lawFirmFee) > 0
    );
    const fee = (receipt.feeConfig as { lawFirmFeeEur?: number } | null)
      ?.lawFirmFeeEur;
    list.push({
      claimId: claim.id,
      clientId: claim.userId,
      name: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
      service: isBavCashout(claim) ? 'CompanyPension' : 'GPR',
      year: mark?.year ?? Number(receipt.valueDate.slice(0, 4)),
      valueDate: receipt.valueDate,
      amountReceived: Number(receipt.amountReceived),
      fee: Number(receipt.fee),
      owed: mark
        ? Number(mark.amount)
        : (fee ?? payoutFeeConfig().lawFirmFeeEur),
      state: listed
        ? 'listed'
        : mark
          ? 'settled'
          : retained
            ? 'retained'
            : 'open',
      settledAt: mark?.settledAt.toISOString() ?? null,
      reference: mark?.reference ?? null,
    });
  }
  // Settled, but the claim was deleted or its funds were cancelled since.
  for (const s of settled)
    if (!s.claimId || !seen.has(s.claimId))
      list.push({
        claimId: s.claimId,
        clientId: null,
        name: '',
        service: null,
        year: s.year,
        valueDate: null,
        amountReceived: null,
        fee: null,
        owed: Number(s.amount),
        state: 'settled',
        settledAt: s.settledAt.toISOString(),
        reference: s.reference,
      });
  return list;
}

export interface SettlementYear {
  year: number;
  open: { mandates: number; total: number };
  settled: { mandates: number; total: number };
  /** CompanyPension payouts, not mandates. */
  listed: { mandates: number; total: number };
}

export function settlementYears(list: SmallRefund[]): SettlementYear[] {
  const sum = (rows: SmallRefund[]) => ({
    mandates: rows.length,
    total: rows.reduce((c, r) => c + Math.round(r.owed * 100), 0) / 100,
  });
  return [...new Set(list.map((r) => r.year))]
    .sort((a, b) => b - a)
    .map((year) => {
      const own = list.filter((r) => r.year === year);
      return {
        year,
        open: sum(own.filter((r) => r.state === 'open')),
        settled: sum(own.filter((r) => r.state === 'settled')),
        listed: sum(own.filter((r) => r.state === 'listed')),
      };
    });
}

/**
 * All small refunds; exporting changes nothing. What is to be settled
 * includes the CompanyPension payouts, which have no other list.
 */
export async function smallRefundsCsv(opts: {
  year?: number;
  state?: string;
}): Promise<string> {
  const list = (await smallRefunds()).filter(
    (r) =>
      (!opts.year || r.year === opts.year) &&
      (!opts.state ||
        r.state === opts.state ||
        (opts.state === 'open' && r.state === 'listed'))
  );
  return toCsv([
    [
      'Client ID',
      'Case ID',
      'Name',
      'Amount received',
      'Fee',
      'Value date',
      'Service',
      'Year',
      'Owed to the law firm',
      'State',
      'Invoice',
    ],
    ...list.map((r) => [
      r.clientId,
      r.claimId,
      r.name,
      r.amountReceived ?? '',
      r.fee ?? '',
      r.valueDate,
      r.service,
      String(r.year),
      r.state === 'retained' ? 0 : r.owed,
      r.state,
      r.reference,
    ]),
  ]);
}

/** Held while a settlement is made, reopened or its payout taken back. */
export const lockSettlements = (tx: any) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('small-refund-settlement', 0))`
  );

/**
 * The firm's invoice settles these mandates. Sending it again, or a mandate
 * that is settled already, changes nothing and is reported as such.
 */
export async function settleSmallRefunds(input: {
  year: number;
  claimIds: string[];
  reference: string;
  actorId: string;
}): Promise<{ settled: number; already: number; total: number }> {
  return db.transaction(async (tx: any) => {
    await lockSettlements(tx);
    const list = await smallRefunds(tx);
    const rows = [...new Set(input.claimIds)].map((id) => {
      const r = list.find((x) => x.claimId === id);
      if (!r || r.state === 'retained' || r.state === 'listed')
        throw new SettlementError(
          'A selected case is no small refund to be settled. Reload the list.'
        );
      if (r.year !== input.year)
        throw new SettlementError(
          `A selected case belongs to ${r.year}, not to ${input.year}.`
        );
      return r;
    });
    const open = rows.filter((r) => r.state === 'open');
    if (open.length) {
      await tx.insert(smallRefundSettlements).values(
        open.map((r) => ({
          claimId: r.claimId,
          year: r.year,
          amount: r.owed.toFixed(2),
          reference: input.reference,
          settledBy: input.actorId,
        }))
      );
      await tx.insert(auditLogs).values(
        open.map((r) => ({
          userId: input.actorId,
          action: 'small_refund_settled',
          resource: 'claim',
          resourceId: r.claimId,
          details: {
            year: r.year,
            amount: r.owed.toFixed(2),
            reference: input.reference,
          },
        }))
      );
    }
    return {
      settled: open.length,
      already: rows.length - open.length,
      total: open.reduce((c, r) => c + Math.round(r.owed * 100), 0) / 100,
    };
  });
}

/** Marked by mistake: it is open again. */
export async function reopenSmallRefund(input: {
  claimId: string;
  reason: string;
  actorId: string;
}): Promise<void> {
  await db.transaction(async (tx: any) => {
    await lockSettlements(tx);
    const [gone] = await tx
      .delete(smallRefundSettlements)
      .where(eq(smallRefundSettlements.claimId, input.claimId))
      .returning();
    if (!gone) throw new SettlementError('This case is not settled.', 404);
    await tx.insert(auditLogs).values({
      userId: input.actorId,
      action: 'small_refund_settlement_undone',
      resource: 'claim',
      resourceId: input.claimId,
      details: {
        year: gone.year,
        amount: gone.amount,
        reference: gone.reference,
        reason: input.reason,
      },
    });
  });
}
