/**
 * E1 end to end against PostgreSQL: statement upload → match → funds
 * receipt + release (payout-flow) + invoice → signed release → payout
 * queue → mark paid → paid out. Uses the default firm seeded by 0010.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  invoices,
  payoutLines,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { claimPayoutColumns } from './claim-columns';
import { clearPayoutAccountCache } from '../payout-accounts';
import { StatementImportService } from '../statement-import';
import {
  InvoicingService,
  setInvoiceProviderForTests,
  type InvoiceProvider,
} from '../invoicing';
import { PayoutOnHoldError, PayoutQueueService } from '.';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { TransferReportService } from '../payout-flow/transfer-reports';
import { DEFAULT_LAW_FIRM_ID } from '../law-firm';
import { publishedDecision } from '../../test/payout';
import { trustFiles } from '../statement-import/test-layout';

const FIRM = DEFAULT_LAW_FIRM_ID;
const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
const vsnr = (n: number) =>
  `${10 + n}${String(140388 + n).padStart(6, '0')}S${500 + n}`;

let clientUserId = '';
let staffUserId = '';
const claimIds: string[] = [];
let invoiceSeq = 400;

const fakeProvider: InvoiceProvider = {
  name: 'lexoffice',
  async createInvoice() {
    invoiceSeq++;
    return {
      status: 'issued',
      providerId: `lx-${invoiceSeq}`,
      invoiceNumber: `RE-2026-0${invoiceSeq}`,
    };
  },
  async createCancellation() {
    return {
      status: 'issued',
      providerId: 'cn-1',
      invoiceNumber: 'GS-2026-0001',
    };
  },
  async markPaid() {
    return { synced: false, note: 'test' };
  },
};

beforeEach(trustFiles);
beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  setInvoiceProviderForTests(fakeProvider);
  const [client] = await db
    .insert(users)
    .values({ email: `p3-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [staff] = await db
    .insert(users)
    .values({
      email: `p3-firm-${tag}@example.com`,
      emailVerified: true,
      role: 'law_firm',
    })
    .returning();
  clientUserId = client.id;
  staffUserId = staff.id;
  for (const [i, [first, last]] of [
    ['Anita', `Sharma${tag}`],
    ['Joseph', `Okafor${tag}`],
  ].entries()) {
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId: clientUserId,
        firstName: first,
        lastName: last,
        vsnr: vsnr(i),
        status: 'submitted',
        lawFirmRef: `3000${i}-26`,
        lawFirmId: FIRM,
        handlingRoute: 'law_firm',
        currentCountry: 'India',
      })
      .returning();
    claimIds.push(c.id);
    await publishedDecision(c.id, [3038.49, 29601.9][i]);
  }
});

afterAll(async () => {
  setInvoiceProviderForTests(null);
});

const csv = () =>
  Buffer.from(
    [
      'Buchungstag;Valutadatum;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Betrag',
      `18.09.26;18.09.26;BEITRAGSERSTATTUNG AZ: 30000-26 ${vsnr(0).slice(0, 2)} ${vsnr(0).slice(2, 8)} S ${vsnr(0).slice(9)} ANITA SHARMA${tag};DRV Bund;3.038,49`,
      `19.09.26;19.09.26;Kontofuehrung;Sparkasse;-12,50`,
      `21.09.26;21.09.26;ERSTATTUNG BEITRAEGE ${tag};DRV Bund;29.601,90`,
    ].join('\n'),
    'utf8'
  );

describe('statement → payout queue (DB)', () => {
  let importId = '';

  it('imports, matches by VSNR + name, records E1 with fee split, release and invoice', async () => {
    const preview = await StatementImportService.preview(
      FIRM,
      'Kontoauszug.csv',
      csv()
    );
    expect(preview.suggestedMap).toMatchObject({
      valueDate: 'Valutadatum',
      amount: 'Betrag',
    });

    const result = await StatementImportService.importStatement({
      firmId: FIRM,
      userId: staffUserId,
      fileName: 'Kontoauszug.csv',
      buf: csv(),
      columnMap: { ...preview.suggestedMap, amountSigned: true } as never,
    });
    importId = result.id;
    expect(result.lines.map((l) => l.status)).toEqual([
      'matched',
      'debit',
      'unmatched',
    ]);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(1);
    expect(result.matchedTotal).toBe(3038.49);
    expect(result.lines[0].matchedCase?.claimId).toBe(claimIds[0]);

    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, claimIds[0]));
    expect(receipt).toMatchObject({
      fee: '296.25',
      atlaesShare: '117.75',
      lawFirmFee: '178.50',
      clientAmount: '2742.24',
      valueDate: '2026-09-18',
    });
    expect(receipt.payoutReleaseId).toBeTruthy();

    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, receipt.payoutReleaseId!));
    expect(release).toMatchObject({
      amountReceivedEur: '3038.49',
      atlaesShareEur: '117.75',
      status: 'open',
    });
    expect(release.invoiceNumber).toMatch(/^RE-2026-0\d+$/);

    const [inv] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.fundsReceiptId, receipt.id));
    expect(inv).toMatchObject({
      status: 'issued',
      grossAmount: '117.75',
      kind: 'invoice',
    });
    const [c] = await db
      .select()
      .from(claimPayoutColumns)
      .where(eq(claimPayoutColumns.id, claimIds[0]));
    expect(c.invoiceNumber).toBe(inv.invoiceNumber);
  });

  it('re-uploading the same statement is the same import', async () => {
    const again = await StatementImportService.importStatement({
      firmId: FIRM,
      userId: staffUserId,
      fileName: 'Kontoauszug.csv',
      buf: csv(),
    });
    expect(again).toMatchObject({ id: importId, repeat: true });
    expect(again.lines.map((l) => l.status)).toEqual([
      'matched',
      'debit',
      'unmatched',
    ]);
    const receipts = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, claimIds[0]));
    expect(receipts).toHaveLength(1);
    const last = await StatementImportService.lastUpload(FIRM);
    expect(last).toMatchObject({ importId, fileName: 'Kontoauszug.csv' });
  });

  it('reconciliation: ATLAES assigns → E1 on that case (capped fee)', async () => {
    const recon = await StatementImportService.listReconciliation(FIRM);
    const line = recon.find((l) => l.importId === importId)!;
    expect(line.disputed).toBe(false);
    await StatementImportService.assign({
      lineId: line.id,
      claimId: claimIds[1],
      adminId: staffUserId,
      note: 'Name in the bank letter',
    });
    const [l] = await db
      .select()
      .from(statementLines)
      .where(eq(statementLines.id, line.id));
    expect(l.status).toBe('assigned');
    const [r] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, claimIds[1]));
    expect(r).toMatchObject({
      fee: '2500.00',
      feeCapped: true,
      atlaesShare: '2321.50',
      clientAmount: '27101.90',
    });
    await expect(
      StatementImportService.assign({
        lineId: line.id,
        claimId: claimIds[1],
        adminId: staffUserId,
      })
    ).rejects.toThrow(/Invalid state/);
  });

  it('signed releases enter the queue; mark paid closes the case', async () => {
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, claimIds[0]));
    await db
      .update(payoutReleases)
      .set({
        status: 'signed',
        signedAt: new Date('2026-09-20T10:00:00Z'),
        route: 'A',
        zeS3Key: `claims/${claimIds[0]}/ze.pdf`,
        account: {
          accountHolder: 'Anita Sharma',
          bank: 'Commerzbank',
          country: 'DE',
          currency: 'EUR',
          iban: 'DE89370400440532013000',
        },
      })
      .where(eq(payoutReleases.id, receipt.payoutReleaseId!));
    await db
      .update(claimsTable)
      .set({ payoutReleasedAt: new Date() })
      .where(eq(claimsTable.id, claimIds[0]));

    const view = await PayoutQueueService.listQueue(FIRM);
    const c = view.cases.find((x) => x.claimId === claimIds[0])!;
    expect(c).toMatchObject({
      totalReceived: 3038.49,
      lawFirmFee: 178.5,
      atlaesShare: 117.75,
      sumOk: true,
      hasZe: true,
    });
    expect(c.lines.map((l) => [l.kind, l.amount, l.transferMethod])).toEqual([
      ['client', 2742.24, 'SEPA'],
      ['atlaes', 117.75, 'SEPA'],
    ]);
    expect(c.lines[1].reference).toBe(c.invoiceNumber);
    expect(c.lines[1].account).toBe('DE02 1001 0010 0006 8201 01');
    expect(c.lines[0].reference).toBe(`Beitragserstattung Anita Sharma${tag}`);
    // Not-yet-signed case (Okafor) stays hidden.
    expect(view.cases.some((x) => x.claimId === claimIds[1])).toBe(false);

    const csvOut = await PayoutQueueService.exportCsv(FIRM);
    expect(csvOut).toContain('2.742,24');

    const before = await PayoutQueueService.paidTodayEur(FIRM);
    const a = await PayoutQueueService.markLinePaid({
      firmId: FIRM,
      lineId: c.lines[1].id,
      actorId: staffUserId,
    });
    expect(a).toMatchObject({ caseClosed: false, invoicePaid: true });
    const paidCsv = await PayoutQueueService.exportCsv(FIRM);
    expect(paidCsv).toMatch(/;überwiesen \d{2}\.\d{2}\.\d{4};/);
    expect(paidCsv).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    const [inv] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.fundsReceiptId, receipt.id));
    expect(inv.status).toBe('paid');

    const b = await PayoutQueueService.markLinePaid({
      firmId: FIRM,
      lineId: c.lines[0].id,
      actorId: staffUserId,
    });
    expect(b.caseClosed).toBe(true);
    expect(await PayoutQueueService.paidTodayEur(FIRM)).toBeCloseTo(
      before + 117.75 + 2742.24,
      2
    );
    const [claim] = await db
      .select()
      .from(claimPayoutColumns)
      .where(eq(claimPayoutColumns.id, claimIds[0]));
    expect(claim.paidOutAt).toBeTruthy();
    const after = await PayoutQueueService.listQueue(FIRM);
    expect(after.cases.some((x) => x.claimId === claimIds[0])).toBe(false);
    const lines = await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.claimId, claimIds[0]));
    expect(lines.every((l) => l.status === 'paid')).toBe(true);
  });

  it('corrections only by cancellation + new invoice', async () => {
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, claimIds[1]));
    const [inv] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.fundsReceiptId, receipt.id));
    const { cancellation, reissued } = await InvoicingService.cancel(inv.id, {
      reissue: true,
      actorId: staffUserId,
      reason: 'wrong address',
    });
    expect(cancellation).toMatchObject({
      kind: 'cancellation',
      cancelsInvoiceId: inv.id,
      invoiceNumber: 'GS-2026-0001',
    });
    expect(reissued?.invoiceNumber).not.toBe(inv.invoiceNumber);
    const [orig] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, inv.id));
    expect(orig.status).toBe('cancelled');
    expect(orig.grossAmount).toBe(inv.grossAmount);
    const [release] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, receipt.payoutReleaseId!));
    expect(release.invoiceNumber).toBe(reissued?.invoiceNumber);
  });

  it('payout hold: no lines while held, queued on clear, held lines not payable or exported', async () => {
    const claimId = claimIds[1];
    const actor = { id: staffUserId };
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.claimId, claimId));
    const releaseId = receipt.payoutReleaseId!;

    // Hold set, then the client signs: no transfer lines, not in the queue.
    await PayoutEscrowService.setPayoutHold(claimId, 'ID check', actor);
    await db
      .update(payoutReleases)
      .set({
        status: 'signed',
        signedAt: new Date('2026-09-22T10:00:00Z'),
        route: 'A',
        account: {
          accountHolder: 'Joseph Okafor',
          bank: 'Deutsche Bank',
          country: 'DE',
          currency: 'EUR',
          iban: 'DE89370400440532013000',
        },
      })
      .where(eq(payoutReleases.id, releaseId));
    expect(await PayoutQueueService.onReleased(releaseId)).toEqual([]);
    const held = await PayoutQueueService.listQueue(FIRM);
    expect(held.cases.some((x) => x.claimId === claimId)).toBe(false);
    expect(
      await db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.claimId, claimId))
    ).toHaveLength(0);

    // Hold cleared: the signed release is queued straight away.
    await PayoutEscrowService.setPayoutHold(claimId, null, actor);
    const queued = await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.claimId, claimId));
    expect(queued.length).toBeGreaterThan(0);
    const open = await PayoutQueueService.listQueue(FIRM);
    expect(open.cases.find((x) => x.claimId === claimId)?.onHold).toBe(false);
    expect(await PayoutQueueService.exportCsv(FIRM)).toContain('27.101,90');

    // Hold set again after the lines exist: visible as held, not payable,
    // left out of the export.
    await PayoutEscrowService.setPayoutHold(claimId, 'Bank check', actor);
    const again = await PayoutQueueService.listQueue(FIRM);
    const c = again.cases.find((x) => x.claimId === claimId)!;
    expect(c.onHold).toBe(true);
    expect(await PayoutQueueService.exportCsv(FIRM)).not.toContain('27.101,90');
    await expect(
      PayoutQueueService.markLinePaid({
        firmId: FIRM,
        lineId: c.lines[0].id,
        actorId: staffUserId,
      })
    ).rejects.toBeInstanceOf(PayoutOnHoldError);
    const [still] = await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.id, c.lines[0].id));
    expect(still.status).toBe('open');

    // The click is answered, then the hold is cleared: payable.
    await TransferReportService.close(
      [c.lines[0].id],
      { outcome: 'not_sent', note: 'Asked the law firm' },
      staffUserId
    );
    await PayoutEscrowService.setPayoutHold(claimId, null, actor);
    const paid = await PayoutQueueService.markLinePaid({
      firmId: FIRM,
      lineId: c.lines[0].id,
      actorId: staffUserId,
    });
    expect(paid.line.status).toBe('paid');
  });
});
