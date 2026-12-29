/**
 * When the ATLAES invoice is created and that it is created once (handover
 * v1.2, ch. 07): after decision and funds are matched, in either order,
 * and never again while Lexware may already hold it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { invoices } from '../../drizzle/schema/payout-queue';
import { publishedDecision } from '../../test/payout';
import { FundsService } from '../payout-queue/funds';
import { PayoutFlowService } from '../payout-flow';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  InvoicingService,
  setInvoiceProviderForTests,
  type InvoiceProvider,
} from '.';
import type { FoundVoucher, VoucherKind } from './types';

const tag = Math.random().toString(36).slice(2, 8);
const actor = { id: '' };
let userId = '';

/** Lexware with the vouchers it really holds. */
const lx = {
  vouchers: [] as { id: string; kind: VoucherKind }[],
  /** Vouchers from here on belong to the running test. */
  mark: 0,
  /** 'lost': the voucher exists, the answer does not arrive. */
  mode: 'ok' as 'ok' | 'lost' | 'down' | 'refused',
  /** Overrides the search. */
  search: null as null | (() => FoundVoucher[]),
  delay: 0,
};
const read = async (providerId: string) => ({
  status: 'issued' as const,
  providerId,
  invoiceNumber: `NR-${providerId}`,
});
const make = async (kind: VoucherKind) => {
  if (lx.delay) await new Promise((r) => setTimeout(r, lx.delay));
  if (lx.mode === 'refused')
    throw Object.assign(new Error('failed: 401'), { notCreated: true });
  if (lx.mode === 'down') throw new Error('connect timeout');
  const id = `lx-${tag}-${lx.vouchers.length + 1}`;
  lx.vouchers.push({ id, kind });
  if (lx.mode === 'lost') throw new Error('reply lost');
  return read(id);
};
const provider: InvoiceProvider = {
  name: 'lexoffice',
  createInvoice: () => make('invoice'),
  createCancellation: () => make('cancellation'),
  readInvoice: read,
  readCancellation: read,
  async findVouchers(kind) {
    if (lx.search) return lx.search();
    return lx.vouchers
      .slice(lx.mark)
      .filter((v) => v.kind === kind)
      .map((v) => ({ providerId: v.id, voucherNumber: v.id, certain: true }));
  },
  async markPaid() {
    return { synced: false };
  },
};
const count = (kind: VoucherKind) =>
  lx.vouchers.filter((v) => v.kind === kind).length;

const newClaim = async (o: Record<string, unknown> = {}) =>
  (
    await db
      .insert(claimsTable)
      .values({
        userId,
        caseType: 'drv_refund',
        status: 'submitted',
        firstName: 'Mei',
        lastName: 'Tanaka',
        lawFirmRef: '06301-26',
        ...o,
      })
      .returning()
  )[0].id;
const fund = (claimId: string, amountEur = 4000) =>
  FundsService.recordFundsReceived({
    claimId,
    amountEur,
    valueDate: todayBerlin(),
    actorId: actor.id,
  });
const decide = (claimId: string, refundAmountEur: number) =>
  PayoutFlowService.recordDecision(
    claimId,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'b.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: todayBerlin(),
      refundAmountEur,
      runExtraction: false,
    },
    actor
  );
const rows = async (claimId: string, kind = 'invoice') =>
  (await InvoicingService.listForClaim(claimId)).filter((i) => i.kind === kind);
const release = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
/** The last attempt was long enough ago to look it up. */
const later = (id: string) =>
  db
    .update(invoices)
    .set({ createAttemptedAt: new Date(Date.now() - 3_600_000) })
    .where(eq(invoices.id, id));

beforeAll(async () => {
  setInvoiceProviderForTests(provider);
  const [u, a] = await db
    .insert(users)
    .values([
      { email: `rec-client-${tag}@example.com`, emailVerified: true },
      { email: `rec-admin-${tag}@example.com`, role: 'admin' },
    ])
    .returning();
  userId = u.id;
  actor.id = a.id;
});
beforeEach(() => {
  lx.mode = 'ok';
  lx.search = null;
  lx.delay = 0;
  lx.mark = lx.vouchers.length;
});
afterAll(() => setInvoiceProviderForTests(null));

describe('invoice after the match', () => {
  it('funds first: nothing until the decision matches to the cent', async () => {
    const id = await newClaim();
    const before = count('invoice');
    const f = await fund(id);
    expect(f.invoiceStatus).toBeNull();
    expect(await rows(id)).toHaveLength(0);
    await expect(
      InvoicingService.issueForRelease(f.payoutReleaseId, null)
    ).rejects.toMatchObject({ status: 409 });

    const d = await decide(id, 4000.01);
    expect(count('invoice')).toBe(before);
    await PayoutFlowService.updateDecision(
      id,
      d.id,
      { refundAmountEur: 4000 },
      actor
    );
    expect(await rows(id)).toHaveLength(1);
    expect((await release(f.payoutReleaseId)).invoiceNumber).toMatch(/^NR-/);
    expect(count('invoice')).toBe(before + 1);
  });

  it('decision first: created with the funds', async () => {
    const id = await newClaim();
    await decide(id, 4000);
    expect(await rows(id)).toHaveLength(0);
    const f = await fund(id);
    expect(f.invoiceStatus).toBe('issued');
    expect(f.invoiceNumber).toMatch(/^NR-/);
    expect(await rows(id)).toHaveLength(1);
  });

  it('a match by staff creates it', async () => {
    const id = await newClaim();
    const f = await fund(id);
    await decide(id, 3900);
    expect(await rows(id)).toHaveLength(0);
    await PayoutFlowService.matchRelease(
      f.payoutReleaseId,
      { note: 'interest' },
      actor
    );
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
  });

  it('CompanyPension keeps its invoice with the funds', async () => {
    const id = await newClaim({ caseType: 'bav_cashout' });
    expect((await fund(id)).invoiceStatus).toBe('issued');
    expect(await rows(id)).toHaveLength(1);
  });

  it('keeps an invoice from before this rule', async () => {
    const id = await newClaim();
    const f = await fund(id);
    const [old] = await db
      .insert(invoices)
      .values({
        claimId: id,
        fundsReceiptId: f.receipt.id,
        provider: 'lexoffice',
        providerId: `old-${tag}`,
        invoiceNumber: `OLD-${tag}`,
        status: 'issued',
        grossAmount: '211.50',
        taxRatePercent: '19.00',
        voucherDate: todayBerlin(),
      })
      .returning();
    const before = lx.vouchers.length;
    await decide(id, 4000);
    expect(await rows(id)).toEqual([old]);
    expect(lx.vouchers).toHaveLength(before);
  });

  it('a pending one from before is completed by the match', async () => {
    const id = await newClaim();
    const f = await fund(id);
    await db.insert(invoices).values({
      claimId: id,
      fundsReceiptId: f.receipt.id,
      provider: 'none',
      status: 'pending',
      createOutcome: 'not_created',
      grossAmount: '211.50',
      taxRatePercent: '19.00',
      voucherDate: todayBerlin(),
    });
    await decide(id, 4000);
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
  });

  it('several calls at once make one invoice', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = 'refused';
    expect((await fund(id)).invoiceStatus).toBe('pending');
    const [failed] = await rows(id);
    lx.mode = 'ok';
    lx.delay = 100;
    const before = count('invoice');
    await Promise.allSettled(
      [1, 2, 3].map(() => InvoicingService.retryPending(failed.id, null))
    );
    expect(count('invoice')).toBe(before + 1);

    const other = await newClaim();
    const { payoutReleaseId } = await fund(other);
    await db
      .update(payoutReleases)
      .set({ matchedAt: new Date() })
      .where(eq(payoutReleases.id, payoutReleaseId));
    await Promise.allSettled(
      [1, 2, 3].map(() => InvoicingService.createForRelease(payoutReleaseId))
    );
    expect(await rows(other)).toHaveLength(1);
    expect(count('invoice')).toBe(before + 2);
  });
});

describe('no answer from Lexware', () => {
  const lost = async (mode: 'lost' | 'down' = 'lost') => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = mode;
    const f = await fund(id);
    lx.mode = 'ok';
    const [row] = await rows(id);
    expect(row).toMatchObject({ status: 'pending', createOutcome: 'unknown' });
    return { id, row, releaseId: f.payoutReleaseId };
  };

  it('takes over the invoice Lexware did create', async () => {
    const { id, row, releaseId } = await lost();
    const made = count('invoice');
    // Right away it may still be under way: nothing is done.
    await expect(
      InvoicingService.retryPending(row.id, actor.id)
    ).rejects.toMatchObject({ status: 409 });
    await later(row.id);
    const done = await InvoicingService.issueForRelease(releaseId, actor.id);
    expect(done).toMatchObject({ id: row.id, status: 'issued' });
    expect(count('invoice')).toBe(made);
    expect((await release(releaseId)).invoiceNumber).toBe(done.invoiceNumber);
    expect(await rows(id)).toHaveLength(1);
  });

  it('creates it when Lexware certainly has none', async () => {
    const { row } = await lost('down');
    const made = count('invoice');
    await later(row.id);
    expect(await InvoicingService.retryPending(row.id, actor.id)).toMatchObject(
      { status: 'issued' }
    );
    expect(count('invoice')).toBe(made + 1);
  });

  const unclear: [string, () => FoundVoucher[]][] = [
    [
      'the search is refused',
      () => {
        throw new Error('GET /voucherlist failed: 403');
      },
    ],
    [
      'only a similar one is found',
      () => [{ providerId: 'x1', voucherNumber: 'RE-77', certain: false }],
    ],
    [
      'two are found',
      () => [
        { providerId: 'x2', voucherNumber: 'RE-78', certain: true },
        { providerId: 'x3', voucherNumber: 'RE-79', certain: true },
      ],
    ],
  ];
  it.each(unclear)('asks staff when %s', async (_name, search) => {
    const { id, row, releaseId } = await lost('down');
    const made = count('invoice');
    await later(row.id);
    lx.search = search;
    await expect(
      InvoicingService.issueForRelease(releaseId, actor.id)
    ).rejects.toMatchObject({ status: 409 });
    expect(count('invoice')).toBe(made);
    const view = await PayoutEscrowService.adminView(id);
    expect(view.releases[0].invoice).toMatchObject({
      status: 'pending',
      unconfirmed: true,
      error: expect.stringMatching(/Lexware/),
    });

    // Staff looked themselves.
    await InvoicingService.issueForRelease(releaseId, actor.id, {
      confirmedAbsent: true,
    });
    expect(count('invoice')).toBe(made + 1);
    expect(await rows(id)).toHaveLength(1);
  });

  it('cancelling a release cancels the invoice that did exist', async () => {
    const { id, row, releaseId } = await lost();
    // Not known yet: the release goes, the invoice stays on the case.
    await PayoutFlowService.cancelRelease(releaseId, { reason: 'typo' }, actor);
    let view = await PayoutEscrowService.adminView(id);
    expect(view.openDocuments).toMatchObject([
      { id: row.id, kind: 'invoice', unconfirmed: true },
    ]);
    await later(row.id);
    const before = count('cancellation');
    await InvoicingService.cancel(row.id, {
      reissue: false,
      actorId: actor.id,
      reason: 'typo',
    });
    expect(count('cancellation')).toBe(before + 1);
    view = await PayoutEscrowService.adminView(id);
    expect(view.openDocuments).toEqual([]);
  });

  it('makes one cancellation document, also on retry and in parallel', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    await fund(id);
    const [inv] = await rows(id);
    const before = count('cancellation');
    lx.mode = 'lost';
    const args = { reissue: false, actorId: actor.id, reason: 'typo' };
    const both = await Promise.allSettled([
      InvoicingService.cancel(inv.id, args),
      InvoicingService.cancel(inv.id, args),
    ]);
    lx.mode = 'ok';
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(count('cancellation')).toBe(before + 1);
    const [doc] = await rows(id, 'cancellation');
    expect(doc).toMatchObject({ status: 'pending', createOutcome: 'unknown' });
    expect(
      (await PayoutEscrowService.adminView(id)).openDocuments
    ).toMatchObject([{ id: doc.id, kind: 'cancellation' }]);
    await later(doc.id);
    expect(await InvoicingService.retryPending(doc.id, actor.id)).toMatchObject(
      { status: 'issued', kind: 'cancellation' }
    );
    expect(count('cancellation')).toBe(before + 1);
  });
});
