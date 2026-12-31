/** Invoiced revenue: which document counts, once, and on which day. */
import { describe, expect, it } from 'vitest';
import { netCents, toCents } from './money';
import { resolvePeriod } from './periods';
import {
  invoicedReceipts,
  revenueFigures,
  revenueLines,
  revenuePage,
  type InvoiceRecord,
} from './revenue';

const NOW = new Date('2027-02-15T11:00:00Z');
const month = (day: string) => resolvePeriod('month', day, NOW);
const row = (over: Partial<InvoiceRecord>): InvoiceRecord => ({
  id: 'i1',
  kind: 'invoice',
  cancelsInvoiceId: null,
  providerId: `doc-${over.id ?? 'i1'}`,
  status: 'issued',
  number: 'RE-1',
  date: '2026-12-29',
  grossCents: 79650,
  taxRatePercent: 19,
  pdfKey: null,
  claimId: 'c1',
  claimant: 'Mei Q',
  caseRef: null,
  receipt: {
    id: 'r1',
    refundCents: 1_000_000,
    feeCents: 97500,
    firmCents: 17850,
    atlaesCents: 79650,
  },
  ...over,
});

describe('money', () => {
  it('takes the VAT out to the cent', () => {
    expect(netCents(11900, 19)).toBe(10000);
    expect(netCents(79650, 19)).toBe(66933);
    expect(netCents(5000, 0)).toBe(5000);
    expect(toCents('1234.10')).toBe(123410);
  });
});

describe('invoiced revenue', () => {
  it('keeps an invoice in the month of its date, paid later or not', () => {
    const issued = revenueFigures([row({})], month('2026-12-15'));
    const paid = [row({ status: 'paid' })];
    expect(revenueFigures(paid, month('2026-12-15'))).toEqual(issued);
    expect(issued).toMatchObject({
      netCents: 66933,
      grossCents: 79650,
      previousNetCents: null,
      change: { kind: 'unavailable' },
      invoices: { count: 1, netCents: 66933 },
      breakdown: {
        refundCents: 1_000_000,
        feeCents: 97500,
        firmCents: 17850,
        atlaesCents: 79650,
        atlaesNetCents: 66933,
        withoutRefund: 0,
      },
    });
    expect(revenueFigures(paid, month('2027-01-10'))).toMatchObject({
      netCents: 0,
      previousNetCents: 66933,
    });
  });

  it('deducts a correction once, on its own date', () => {
    const cancelled = row({ status: 'cancelled' });
    const correction = row({
      id: 'k1',
      kind: 'cancellation',
      cancelsInvoiceId: 'i1',
      date: '2027-01-05',
      number: 'RK-1',
    });
    // The invoice was recorded twice, and so was its correction.
    const records = [
      row({
        id: 'k2',
        kind: 'cancellation',
        cancelsInvoiceId: 'i1',
        date: '2027-01-06',
      }),
      correction,
      row({ id: 'i1b', providerId: cancelled.providerId, status: 'cancelled' }),
      cancelled,
    ].reverse();
    expect(revenueFigures(records, month('2026-12-15')).netCents).toBe(66933);
    const january = revenueFigures(records, month('2027-01-10'));
    expect(january).toMatchObject({
      netCents: -66933,
      corrections: { count: 1, netCents: -66933 },
      breakdown: { refundCents: -1_000_000, atlaesNetCents: -66933 },
      correctionsOpen: 0,
    });
    expect(revenueLines(records)).toHaveLength(2);
    expect(invoicedReceipts(records).size).toBe(0);
  });

  it('deducts nothing for the mark alone, and says that one is open', () => {
    const records = [
      row({ status: 'cancelled' }),
      row({
        id: 'k1',
        kind: 'cancellation',
        cancelsInvoiceId: 'i1',
        status: 'pending',
      }),
    ];
    expect(revenueFigures(records, month('2026-12-15'))).toMatchObject({
      netCents: 66933,
      corrections: { count: 0 },
      unconfirmed: 1,
      correctionsOpen: 1,
    });
  });

  it('leaves out an invoice that is not issued', () => {
    const f = revenueFigures([row({ status: 'pending' })], month('2026-12-15'));
    expect(f).toMatchObject({ netCents: 0, unconfirmed: 1 });
    // Failed before a document was created.
    const failed = [
      row({ status: 'pending', providerId: null }),
      row({ id: 'i2', status: 'pending', providerId: null }),
      row({ id: 'i3', status: 'cancelled', providerId: null }),
      row({
        id: 'k3',
        kind: 'cancellation',
        cancelsInvoiceId: 'i3',
        providerId: null,
      }),
    ];
    expect(revenueFigures(failed, month('2026-12-15'))).toMatchObject({
      netCents: 0,
      invoices: { count: 0 },
      corrections: { count: 0 },
      unconfirmed: 2,
      correctionsOpen: 0,
    });
  });

  it('lists exactly the documents of the figure', () => {
    const records = [
      row({ id: 'a' }),
      row({ id: 'b', status: 'pending' }),
      row({ id: 'c', date: '2026-11-30' }),
      row({ id: 'd', receipt: null }),
    ];
    const period = month('2026-12-15');
    const page = revenuePage(records, period, null, 1);
    expect(page.rows.map((r) => r.id)).toEqual(['a', 'd']);
    const f = revenueFigures(records, period);
    expect(page.rows.reduce((s, r) => s + r.netCents, 0)).toBe(f.netCents);
    expect(f.breakdown.withoutRefund).toBe(1);
    expect(revenuePage(records, period, 'cancellation', 1).total).toBe(0);
  });
});
