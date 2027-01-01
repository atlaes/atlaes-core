/**
 * Net invoiced revenue of German pension refunds (launch handover ch. 12,
 * "Invoiced revenue"): the documents ATLAES issued, by their own date.
 *
 *   + every issued invoice, on its invoice date,
 *   − every issued Rechnungskorrektur, on its own date.
 *
 * Marking an invoice as cancelled deducts nothing; only the document does.
 * A transfer or payout is no income and moves no figure. Not issued, and so
 * not counted: requests that failed or wait, and rows without a document in
 * the invoicing software (a retry replaces those).
 */

import { desc, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { fundsReceipts, invoices } from '../../drizzle/schema/payout-queue';
import { users } from '../../drizzle/schema/shared';
import { isE2eTestAddress } from '../../utils/e2e';
import type { IsoDate } from '../payout-flow/deadlines';
import { netCents, sum, toCents, type Cents } from './money';
import { pageOf, type Page } from './paging';
import {
  changeOf,
  dayWithin,
  lastDayOf,
  type Change,
  type Period,
} from './periods';

export interface InvoiceRecord {
  id: string;
  kind: 'invoice' | 'cancellation';
  cancelsInvoiceId: string | null;
  /** The document in the invoicing software; null: none was created. */
  providerId: string | null;
  status: string;
  number: string | null;
  date: IsoDate;
  grossCents: Cents;
  taxRatePercent: number;
  pdfKey: string | null;
  claimId: string;
  claimant: string;
  caseRef: string | null;
  /** The refund it was written for. */
  receipt: {
    id: string;
    refundCents: Cents;
    feeCents: Cents;
    firmCents: Cents;
    atlaesCents: Cents;
  } | null;
}

export interface RevenueLine extends Omit<
  InvoiceRecord,
  'receipt' | 'status' | 'providerId'
> {
  /** Negative for a correction, like everything below. */
  grossCents: Cents;
  netCents: Cents;
  refundCents: Cents | null;
  feeCents: Cents | null;
  firmCents: Cents | null;
  atlaesCents: Cents | null;
  /** A correction: the number of the invoice it corrects. */
  corrects: string | null;
}

export interface RevenueFigures {
  period: Period;
  netCents: Cents;
  grossCents: Cents;
  previousNetCents: Cents | null;
  change: Change;
  invoices: { count: number; netCents: Cents };
  corrections: { count: number; netCents: Cents };
  /** Of the refunds these documents are about, corrections deducted. */
  breakdown: {
    refundCents: Cents;
    feeCents: Cents;
    firmCents: Cents;
    atlaesCents: Cents;
    atlaesNetCents: Cents;
    /** Documents without a refund on record; not in the four above. */
    withoutRefund: number;
  };
  /**
   * Dated in the period and not confirmed as issued: the request failed or
   * waits. Not counted; to be cleared on the case.
   */
  unconfirmed: number;
  /** Cancelled invoices, of any date, whose correction is not issued. */
  correctionsOpen: number;
}

export async function loadInvoices(): Promise<InvoiceRecord[]> {
  const rows = await db
    .select({
      id: invoices.id,
      kind: invoices.kind,
      cancelsInvoiceId: invoices.cancelsInvoiceId,
      providerId: invoices.providerId,
      status: invoices.status,
      number: invoices.invoiceNumber,
      date: invoices.voucherDate,
      gross: invoices.grossAmount,
      taxRate: invoices.taxRatePercent,
      pdfKey: invoices.pdfS3Key,
      claimId: invoices.claimId,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      caseRef: claimsTable.lawFirmRef,
      email: users.email,
      receiptId: fundsReceipts.id,
      refund: fundsReceipts.amountReceived,
      fee: fundsReceipts.fee,
      firm: fundsReceipts.lawFirmFee,
      atlaes: fundsReceipts.atlaesShare,
    })
    .from(invoices)
    .innerJoin(claimsTable, eq(claimsTable.id, invoices.claimId))
    .leftJoin(fundsReceipts, eq(fundsReceipts.id, invoices.fundsReceiptId))
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.caseType, 'drv_refund'))
    .orderBy(desc(invoices.voucherDate), desc(invoices.id));
  return rows
    .filter((r) => !isE2eTestAddress(r.email))
    .map((r) => ({
      id: r.id,
      kind: r.kind === 'cancellation' ? 'cancellation' : 'invoice',
      cancelsInvoiceId: r.cancelsInvoiceId,
      providerId: r.providerId,
      status: r.status,
      number: r.number,
      date: r.date,
      grossCents: toCents(r.gross),
      taxRatePercent: Number(r.taxRate),
      pdfKey: r.pdfKey,
      claimId: r.claimId,
      claimant: [r.firstName, r.lastName].filter(Boolean).join(' '),
      caseRef: r.caseRef,
      receipt: r.receiptId
        ? {
            id: r.receiptId,
            refundCents: toCents(r.refund),
            feeCents: toCents(r.fee),
            firmCents: toCents(r.firm),
            atlaesCents: toCents(r.atlaes),
          }
        : null,
    }));
}

/**
 * The documents that count, one line each. The same document recorded twice
 * counts once, and so does a second correction of the same invoice.
 */
export function revenueLines(records: InvoiceRecord[]): RevenueLine[] {
  const issued = new Map<string, InvoiceRecord>();
  const documents = new Set<string>();
  for (const r of records) {
    // 'cancelled' and 'paid' only follow an issued document.
    if (r.kind !== 'invoice' || r.status === 'pending' || !r.providerId)
      continue;
    if (documents.has(r.providerId)) continue;
    documents.add(r.providerId);
    issued.set(r.id, r);
  }
  const corrected = new Set<string>();
  const out: RevenueLine[] = [];
  for (const r of records) {
    let sign = 1;
    let corrects: string | null = null;
    if (r.kind === 'invoice') {
      if (!issued.has(r.id)) continue;
    } else {
      const original = r.cancelsInvoiceId
        ? issued.get(r.cancelsInvoiceId)
        : undefined;
      // Without a document it only closes an invoice that never went out.
      if (
        r.status !== 'issued' ||
        !r.providerId ||
        !original ||
        corrected.has(original.id)
      )
        continue;
      corrected.add(original.id);
      sign = -1;
      corrects = original.number;
    }
    const { receipt, status: _status, providerId: _id, ...line } = r;
    const part = (v: Cents | undefined) => (v === undefined ? null : sign * v);
    out.push({
      ...line,
      grossCents: sign * r.grossCents,
      netCents: sign * netCents(r.grossCents, r.taxRatePercent),
      refundCents: part(receipt?.refundCents),
      feeCents: part(receipt?.feeCents),
      firmCents: part(receipt?.firmCents),
      atlaesCents: part(receipt?.atlaesCents),
      corrects,
    });
  }
  return out;
}

/** Refunds with an issued invoice that was not corrected. */
export function invoicedReceipts(records: InvoiceRecord[]): Set<string> {
  const lines = revenueLines(records);
  const corrected = new Set(
    lines.map((l) => (l.kind === 'cancellation' ? l.cancelsInvoiceId : null))
  );
  const counted = new Set(
    lines
      .filter((l) => l.kind === 'invoice' && !corrected.has(l.id))
      .map((l) => l.id)
  );
  return new Set(
    records.flatMap((r) => (counted.has(r.id) && r.receipt ? r.receipt.id : []))
  );
}

export function revenueFigures(
  records: InvoiceRecord[],
  period: Period
): RevenueFigures {
  const lines = revenueLines(records);
  const now = lines.filter((l) => dayWithin(l.date, period.current));
  const net = (rows: RevenueLine[]) => sum(rows.map((l) => l.netCents));
  const recorded = lines.some((l) => l.date <= lastDayOf(period.previous));
  const previousNetCents = recorded
    ? net(lines.filter((l) => dayWithin(l.date, period.previous)))
    : null;
  const of = (kind: InvoiceRecord['kind']) => {
    const rows = now.filter((l) => l.kind === kind);
    return { count: rows.length, netCents: net(rows) };
  };
  const total = (
    key: 'refundCents' | 'feeCents' | 'firmCents' | 'atlaesCents'
  ) => sum(now.map((l) => l[key] ?? 0));
  const correctedIds = new Set(
    lines.map((l) => (l.kind === 'cancellation' ? l.cancelsInvoiceId : null))
  );
  return {
    period,
    netCents: net(now),
    grossCents: sum(now.map((l) => l.grossCents)),
    previousNetCents,
    change: changeOf(net(now), previousNetCents),
    invoices: of('invoice'),
    corrections: of('cancellation'),
    breakdown: {
      refundCents: total('refundCents'),
      feeCents: total('feeCents'),
      firmCents: total('firmCents'),
      atlaesCents: total('atlaesCents'),
      atlaesNetCents: sum(
        now.map((l) => {
          const share = l.atlaesCents ?? 0;
          return Math.sign(share) * netCents(Math.abs(share), l.taxRatePercent);
        })
      ),
      withoutRefund: now.filter((l) => l.refundCents === null).length,
    },
    unconfirmed: records.filter(
      (r) => r.status === 'pending' && dayWithin(r.date, period.current)
    ).length,
    correctionsOpen: records.filter(
      (r) =>
        r.kind === 'invoice' &&
        r.status === 'cancelled' &&
        lines.some((l) => l.id === r.id) &&
        !correctedIds.has(r.id)
    ).length,
  };
}

export const revenuePage = (
  records: InvoiceRecord[],
  period: Period,
  kind: InvoiceRecord['kind'] | null,
  page: number
): Page<RevenueLine> =>
  pageOf(
    revenueLines(records).filter(
      (l) => dayWithin(l.date, period.current) && (!kind || l.kind === kind)
    ),
    page
  );
