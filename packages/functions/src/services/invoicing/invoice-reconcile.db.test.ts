/**
 * When the ATLAES invoice is created and that it is created once (handover
 * v1.2, ch. 07): after decision and funds are matched, in either order,
 * and never again while Lexware may already hold it.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { invoices } from '../../drizzle/schema/payout-queue';
import { publishedDecision } from '../../test/payout';
import * as mail from '../email';
import { FundsService } from '../payout-queue/funds';
import { PayoutFlowService } from '../payout-flow';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  InvoicingService,
  setInvoiceProviderForTests,
  type InvoiceProvider,
} from '.';
import { invoiceReference } from './build';
import { NoopInvoiceProvider } from './noop';
import type {
  CreateInvoiceInput,
  FoundVoucher,
  VoucherKind,
  VoucherQuery,
} from './types';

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
  sent: [] as CreateInvoiceInput[],
  query: null as null | VoucherQuery,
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
  createInvoice: (input) => {
    lx.sent.push(input);
    return make('invoice');
  },
  createCancellation: () => make('cancellation'),
  readInvoice: read,
  readCancellation: read,
  async findVouchers(kind, query) {
    lx.query = query;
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

  it('looks for our reference, which the invoice carries', async () => {
    const { row } = await lost();
    await later(row.id);
    await InvoicingService.retryPending(row.id, actor.id);
    const mark = invoiceReference(row.fundsReceiptId!);
    expect(lx.sent.at(-1)?.reference).toBe(mark);
    expect(lx.query).toMatchObject({ reference: mark });
  });

  // The old retry cancelled the row and wrote a new one.
  it.each([401, 500])(
    'finds the invoice of an earlier attempt after a %s',
    async (status) => {
      const { id, row } = await lost();
      const made = count('invoice');
      const twoDays = new Date(Date.now() - 2 * 86_400_000);
      const blank = { createOutcome: null, createAttemptedAt: null };
      await db
        .update(invoices)
        .set({
          ...blank,
          status: 'cancelled',
          lastError: 'superseded by retry',
          createdAt: twoDays,
        })
        .where(eq(invoices.id, row.id));
      const { id: _id, ...copy } = row;
      const [second] = await db
        .insert(invoices)
        .values({
          ...copy,
          ...blank,
          lastError: `Lexoffice POST /invoices?finalize=true failed: ${status} x`,
          createdAt: new Date(Date.now() - 3_600_000),
        })
        .returning();
      const file = readFileSync(
        path.join(
          __dirname,
          '../../drizzle/migrations/0063_payment_safety.sql'
        ),
        'utf8'
      );
      for (const stmt of file.split('--> statement-breakpoint'))
        await db.execute(sql.raw(stmt));
      const [migrated] = (await rows(id)).filter((i) => i.id === second.id);
      expect(migrated.createOutcome).toBeNull();
      const done = await InvoicingService.retryPending(second.id, actor.id);
      expect(done.status).toBe('issued');
      expect(lx.query?.since).toEqual(twoDays);
      expect(count('invoice')).toBe(made);
    }
  );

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

describe('a matched release without an invoice', () => {
  let notices: { subject: string; detailLines: string[] }[] = [];
  beforeEach(() => {
    notices = [];
    vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockImplementation(
      async (m) => {
        notices.push(m as (typeof notices)[number]);
        return true;
      }
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const missing = () =>
    notices.filter((m) => m.subject.startsWith('Invoice missing'));
  /** Matched a while ago. */
  const aged = (releaseId: string) =>
    db
      .update(payoutReleases)
      .set({ matchedAt: new Date(Date.now() - 3_600_000) })
      .where(eq(payoutReleases.id, releaseId));

  it('is reported at once and created by the daily check', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    const step = vi
      .spyOn(InvoicingService, 'createForRelease')
      .mockRejectedValue(new Error('connection lost'));
    const { payoutReleaseId } = await fund(id);
    expect((await release(payoutReleaseId)).matchedAt).not.toBeNull();
    expect(await rows(id)).toHaveLength(0);
    expect(missing()).toHaveLength(1);
    expect(missing()[0].detailLines[0]).toMatch(/connection lost/);

    // Just matched: may still be under way.
    step.mockRestore();
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toHaveLength(0);
    await aged(payoutReleaseId);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    const made = count('invoice');
    expect(await PayoutFlowService.sweepMissingInvoices()).toEqual({
      found: 0,
      missing: 0,
    });
    expect(count('invoice')).toBe(made);
  });

  it('is reported again when the daily check fails too', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    vi.spyOn(InvoicingService, 'createForRelease').mockRejectedValue(
      new Error('still down')
    );
    const { payoutReleaseId } = await fund(id);
    await aged(payoutReleaseId);
    expect((await PayoutFlowService.sweepMissingInvoices()).missing).toBe(1);
    expect(missing()).toHaveLength(2);
    vi.mocked(InvoicingService.createForRelease).mockRestore();

    // Without the key the check only reports; no empty row stays behind.
    setInvoiceProviderForTests(new NoopInvoiceProvider());
    try {
      expect((await PayoutFlowService.sweepMissingInvoices()).missing).toBe(1);
    } finally {
      setInvoiceProviderForTests(provider);
    }
    expect(missing()).toHaveLength(3);
    expect(await rows(id)).toHaveLength(0);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
  });

  it('funds recorded before migration 0063 ran are picked up', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    await db.execute(
      sql`alter table claims.invoices rename column create_outcome to zz_outcome`
    );
    let releaseId: string;
    try {
      releaseId = (await fund(id)).payoutReleaseId;
    } finally {
      await db.execute(
        sql`alter table claims.invoices rename column zz_outcome to create_outcome`
      );
    }
    expect((await release(releaseId)).matchedAt).not.toBeNull();
    expect(await rows(id)).toHaveLength(0);
    await aged(releaseId);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    expect((await release(releaseId)).invoiceNumber).toMatch(/^NR-/);
  });

  it('an attempt the process did not survive is looked up', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = 'lost';
    const { payoutReleaseId } = await fund(id);
    lx.mode = 'ok';
    const [row] = await rows(id);
    await db
      .update(invoices)
      .set({ lastError: null })
      .where(eq(invoices.id, row.id));
    await later(row.id);
    await aged(payoutReleaseId);
    const made = count('invoice');
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ id: row.id, status: 'issued' }]);
    expect(count('invoice')).toBe(made);
  });
});
