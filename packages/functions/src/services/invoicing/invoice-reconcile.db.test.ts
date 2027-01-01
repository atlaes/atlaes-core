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
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { clearPayoutAccountCache } from '../payout-accounts';
import { PayoutEmailService } from '../payout-emails';
import { updateStart } from '../update-start';
import { payoutReleases } from '../../drizzle/schema/payout';
import { fundsReceipts, invoices } from '../../drizzle/schema/payout-queue';
import { publishedDecision } from '../../test/payout';
import * as mail from '../email';
import { claimPayoutColumns } from '../payout-queue/claim-columns';
import { FundsService } from '../payout-queue/funds';
import { PayoutFlowService } from '../payout-flow';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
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
      confirmRefundDecision: true,
    },
    actor
  );
const rows = async (claimId: string, kind = 'invoice') =>
  (await InvoicingService.listForClaim(claimId)).filter((i) => i.kind === kind);
const release = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const invitations = async (claimId: string) =>
  (
    await db
      .select()
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, claimId))
  ).filter((m) => m.eventKey.startsWith('E1:')).length;
/** The last attempt was long enough ago to look it up. */
const later = (id: string) =>
  db
    .update(invoices)
    .set({ createAttemptedAt: new Date(Date.now() - 3_600_000) })
    .where(eq(invoices.id, id));

beforeAll(async () => {
  // Without it nobody is invited, whatever else holds.
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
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
    // The difference was seen: held for a manager, so no invoice and no
    // invitation, also when an interrupted run is finished or by the check.
    const held = await release(f.payoutReleaseId);
    expect(held).toMatchObject({ matchedAt: null, invitedAt: null });
    expect(held.matchHeldAt).not.toBeNull();
    await PayoutFlowService.recheckOpenRelease(id, actor);
    await PayoutFlowService.sweepMissingInvoices({
      now: new Date(Date.now() + 3_600_000),
    });
    expect(await rows(id)).toHaveLength(0);
    expect(await invitations(id)).toBe(0);
    await expect(
      PayoutFlowService.matchRelease(f.payoutReleaseId, {}, actor)
    ).rejects.toMatchObject({ code: 'reason_required' });
    expect(count('invoice')).toBe(before);

    const approve = () =>
      PayoutFlowService.matchRelease(
        f.payoutReleaseId,
        { note: 'typing error in the decision' },
        actor
      );
    await approve();
    await approve().catch(() => undefined);
    await PayoutFlowService.recheckOpenRelease(id, actor);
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

  it('carries the day in Berlin, also shortly after midnight', async () => {
    const id = await newClaim();
    await fund(id);
    const day = new Date().toISOString().slice(0, 10);
    vi.useFakeTimers({ now: new Date(`${day}T23:30:00Z`), toFake: ['Date'] });
    try {
      await decide(id, 4000);
    } finally {
      vi.useRealTimers();
    }
    expect(lx.sent.at(-1)!.voucherDate).toBe(addDaysIso(day, 1));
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

  /** Today's notice about the case went out a day earlier. */
  const yesterday = (claimId: string) =>
    db
      .update(auditLogs)
      .set({
        details: sql`${auditLogs.details} || '{"day":"2000-01-01"}'::jsonb`,
      })
      .where(
        and(
          eq(auditLogs.resourceId, claimId),
          eq(auditLogs.action, 'invoice_alert')
        )
      );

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
      skipped: 0,
    });
    expect(count('invoice')).toBe(made);
  });

  it('is reported once a day while the daily check fails too', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    vi.spyOn(InvoicingService, 'createForRelease').mockRejectedValue(
      new Error('still down')
    );
    const { payoutReleaseId } = await fund(id);
    await aged(payoutReleaseId);
    expect((await PayoutFlowService.sweepMissingInvoices()).missing).toBe(1);
    expect(missing()).toHaveLength(1);
    vi.mocked(InvoicingService.createForRelease).mockRestore();

    // The next day. Without the key the check only reports; no empty row
    // stays behind.
    await yesterday(id);
    setInvoiceProviderForTests(new NoopInvoiceProvider());
    try {
      expect((await PayoutFlowService.sweepMissingInvoices()).missing).toBe(1);
    } finally {
      setInvoiceProviderForTests(provider);
    }
    expect(missing()).toHaveLength(2);
    expect(await rows(id)).toHaveLength(0);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
  });

  it('a notice that was not sent does not count', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    vi.mocked(mail.sendOpsClaimAttentionEmail).mockResolvedValueOnce(false);
    lx.mode = 'refused';
    const { payoutReleaseId } = await fund(id);
    expect(notices).toHaveLength(0);
    await aged(payoutReleaseId);
    await later((await rows(id))[0].id);
    await PayoutFlowService.sweepMissingInvoices();
    await InvoicingService.createForRelease(payoutReleaseId);
    expect(notices).toHaveLength(1);
  });

  it('matched while Lexware was not connected: told, then created', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    setInvoiceProviderForTests(new NoopInvoiceProvider());
    let releaseId: string;
    try {
      releaseId = (await fund(id)).payoutReleaseId;
    } finally {
      setInvoiceProviderForTests(provider);
    }
    const [row] = await rows(id);
    expect(row).toMatchObject({ status: 'pending', provider: 'none' });
    expect(notices).toHaveLength(1);
    expect(notices[0].detailLines.join(' ')).toMatch(
      /Needs a click: Lexware is not connected/
    );
    await aged(releaseId);
    await later(row.id);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    expect((await release(releaseId)).invoiceNumber).toMatch(/^NR-/);
  });

  it('refused by Lexware (401): created once the key is fixed', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = 'refused';
    const { payoutReleaseId } = await fund(id);
    const [row] = await rows(id);
    expect(row.createOutcome).toBe('not_created');
    expect(notices.map((m) => m.detailLines.join(' '))).toEqual([
      expect.stringMatching(/401.*No click needed: the daily check/),
    ]);
    lx.mode = 'ok';
    await aged(payoutReleaseId);
    await later(row.id);
    const made = count('invoice');
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    expect(count('invoice')).toBe(made + 1);
    expect(notices).toHaveLength(1);
  });

  it('a lost reply is looked up; what stays doubtful needs a click', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = 'lost';
    const { payoutReleaseId } = await fund(id);
    lx.mode = 'ok';
    const [row] = await rows(id);
    expect(row).toMatchObject({ createOutcome: 'unknown' });
    expect(row.lastError).toBeTruthy();
    await aged(payoutReleaseId);
    await later(row.id);
    await yesterday(id);
    const made = count('invoice');
    lx.search = () => {
      throw new Error('GET /voucherlist failed: 403');
    };
    await PayoutFlowService.sweepMissingInvoices();
    expect(count('invoice')).toBe(made);
    expect(notices).toHaveLength(2);
    expect(notices[1].detailLines.join(' ')).toMatch(
      /Needs a click: look for the document in Lexware/
    );
    lx.search = null;
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ id: row.id, status: 'issued' }]);
    expect(count('invoice')).toBe(made);
  });

  it('starts no retry when the time is nearly over, but tells ops', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = 'refused';
    const { payoutReleaseId } = await fund(id);
    lx.mode = 'ok';
    await aged(payoutReleaseId);
    await later((await rows(id))[0].id);
    await yesterday(id);
    const sent = lx.sent.length;
    expect(
      await PayoutFlowService.sweepMissingInvoices({ timeLeftMs: () => 60_000 })
    ).toEqual({ found: 1, missing: 1, skipped: 1 });
    expect(lx.sent).toHaveLength(sent);
    expect(notices).toHaveLength(2);
    await PayoutFlowService.sweepMissingInvoices({ timeLeftMs: () => 200_000 });
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
  });

  it('no notice while another call is creating the invoice', async () => {
    const id = await newClaim();
    const { payoutReleaseId } = await fund(id);
    await db
      .update(payoutReleases)
      .set({ matchedAt: new Date() })
      .where(eq(payoutReleases.id, payoutReleaseId));
    lx.delay = 200;
    await Promise.allSettled(
      [1, 2, 3, 4].map(() => InvoicingService.createForRelease(payoutReleaseId))
    );
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    expect(notices).toHaveLength(0);
  });

  it('several calls that fail at once send one notice', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    lx.mode = 'refused';
    const { payoutReleaseId } = await fund(id);
    await yesterday(id);
    notices = [];
    await Promise.allSettled(
      [1, 2, 3, 4].map(() => InvoicingService.createForRelease(payoutReleaseId))
    );
    expect(notices).toHaveLength(1);
  });

  const typed = (releaseId: string, invoiceNumber: string) =>
    db
      .update(payoutReleases)
      .set({ invoiceNumber })
      .where(eq(payoutReleases.id, releaseId));
  /** Matched a while ago; the invoice step did not run. */
  const uninvoiced = async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    const step = vi
      .spyOn(InvoicingService, 'createForRelease')
      .mockResolvedValue(null);
    const { payoutReleaseId } = await fund(id);
    step.mockRestore();
    await aged(payoutReleaseId);
    return { id, releaseId: payoutReleaseId };
  };
  const setClaim = (id: string, set: object) =>
    db.update(claimsTable).set(set).where(eq(claimsTable.id, id));
  const forStaff: [
    string,
    RegExp,
    (id: string, releaseId: string) => Promise<unknown>,
  ][] = [
    [
      'a rejected claim',
      /the claim is rejected/,
      (id) => setClaim(id, { status: 'rejected' }),
    ],
    [
      'a completed claim',
      /completed/,
      (id) => setClaim(id, { status: 'completed' }),
    ],
    [
      'a withdrawn contract',
      /withdrew/,
      (id) =>
        db.insert(contractWithdrawals).values({
          claimId: id,
          userId,
          policyVersion: 'test',
          declarationText: 'test',
          receivedAt: new Date(),
        }),
    ],
    [
      'a number typed by hand',
      /invoice number entered by hand \(RE-HAND\): check Lexware/,
      (_id, releaseId) => typed(releaseId, 'RE-HAND'),
    ],
    [
      'a number typed on the case',
      /invoice number entered by hand \(RE-HAND\): check Lexware/,
      (id) =>
        db
          .update(claimPayoutColumns)
          .set({ invoiceNumber: 'RE-HAND' })
          .where(eq(claimPayoutColumns.id, id)),
    ],
  ];
  it.each(forStaff)('%s is left to staff', async (_name, text, arrange) => {
    const { id, releaseId } = await uninvoiced();
    await arrange(id, releaseId);
    const sent = lx.sent.length;
    const number = (await release(releaseId)).invoiceNumber;
    for (let i = 0; i < 2; i++)
      expect(await PayoutFlowService.sweepMissingInvoices()).toEqual({
        found: 1,
        missing: 1,
        skipped: 1,
      });
    expect(lx.sent).toHaveLength(sent);
    expect(await rows(id)).toHaveLength(0);
    expect((await release(releaseId)).invoiceNumber).toBe(number);
    expect(await invitations(id)).toBe(0);
    // Listed once a day.
    expect(notices).toHaveLength(1);
    expect(notices[0].subject).toMatch(/^Invoice needs a decision/);
    expect(notices[0].detailLines.join(' ')).toMatch(text);
    await setClaim(id, { status: 'submitted', payoutHoldAt: null });
    await db
      .update(payoutReleases)
      .set({ status: 'cancelled' })
      .where(eq(payoutReleases.id, releaseId));
  });

  it('a payout hold stops the invitation, not the invoice', async () => {
    const { id, releaseId } = await uninvoiced();
    await setClaim(id, { payoutHoldAt: new Date() });
    expect(await PayoutFlowService.sweepMissingInvoices()).toEqual({
      found: 1,
      missing: 0,
      skipped: 0,
    });
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    expect((await release(releaseId)).invoiceNumber).toMatch(/^NR-/);
    expect(await invitations(id)).toBe(0);
    expect(notices).toHaveLength(0);
  });

  const withdraw = (id: string) =>
    db.insert(contractWithdrawals).values({
      claimId: id,
      userId,
      policyVersion: 'test',
      declarationText: 'test',
      receivedAt: new Date(),
    });
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
  const taskOf = async (id: string, kind: string) =>
    (
      await db.select().from(payoutTasks).where(eq(payoutTasks.claimId, id))
    ).filter((t) => t.kind === kind);
  const asked = () =>
    notices.filter((n) => n.subject.startsWith('Payout needs a decision'));
  const keys = async (id: string) =>
    (
      await db
        .select()
        .from(payoutEmailLog)
        .where(eq(payoutEmailLog.claimId, id))
    ).map((m) => m.eventKey);

  it.each([
    [
      'rejected',
      /the claim is rejected/,
      (id: string) => setClaim(id, { status: 'rejected' }),
    ],
    ['withdrawn', /the client withdrew/, withdraw],
  ] as const)(
    'a payout matched on a %s claim waits for a manager',
    async (cause, text, end) => {
      const id = await newClaim();
      await publishedDecision(id, 4000);
      await end(id);
      const { payoutReleaseId } = await fund(id);
      // The invoice is not what staff are told about.
      expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
      expect(await invitations(id)).toBe(0);
      const [task] = await taskOf(id, 'ended_claim_payout');
      expect(task).toMatchObject({
        status: 'open',
        urgent: true,
        releaseId: payoutReleaseId,
      });
      expect(task.detail).toMatch(text);
      // One mail a day, one task.
      await PayoutEmailService.run(id);
      expect(asked()).toHaveLength(1);
      expect(asked()[0].detailLines.join(' ')).toMatch(text);
      await PayoutEmailService.run(id, inDays(1));
      expect(asked()).toHaveLength(2);
      expect(await taskOf(id, 'ended_claim_payout')).toHaveLength(1);
      const shown = async () =>
        (await PayoutEscrowService.adminView(id)).releases[0].readiness
          .endedCauses;
      expect(await shown()).toEqual([cause]);

      const invite = (reason: string) =>
        PayoutFlowService.inviteAnyway(payoutReleaseId, { reason }, actor);
      await expect(invite('  ')).rejects.toMatchObject({
        code: 'reason_required',
      });
      expect(await invitations(id)).toBe(0);
      await invite('The refund was granted after all');
      expect(await invitations(id)).toBe(1);
      expect(await shown()).toEqual([]);
      // The release says who invited the client anyway, and why.
      const { readiness } = (await PayoutEscrowService.adminView(id))
        .releases[0];
      expect(readiness.inviteDecisions).toEqual([
        {
          at: expect.any(String),
          by: expect.stringMatching(/@example\.com$/),
          reason: 'The refund was granted after all',
          causes: [cause],
        },
      ]);
      expect(await taskOf(id, 'ended_claim_payout')).toMatchObject([
        { status: 'done', resolvedBy: actor.id },
      ]);
      const audit = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.resourceId, id),
            eq(auditLogs.action, 'payout_invite_anyway')
          )
        );
      expect(audit).toMatchObject([
        {
          userId: actor.id,
          details: {
            releaseId: payoutReleaseId,
            causes: [cause],
            reason: 'The refund was granted after all',
          },
        },
      ]);
      await expect(invite('again')).rejects.toMatchObject({ status: 409 });

      // From here on as usual.
      await PayoutEmailService.run(id, inDays(8));
      expect(
        (await keys(id)).filter((k) => k.startsWith('E2:'))
      ).not.toHaveLength(0);
      await PayoutEmailService.run(id, inDays(31));
      expect(await taskOf(id, 'no_signature')).toHaveLength(1);
      expect(asked()).toHaveLength(2);
      expect(await taskOf(id, 'ended_claim_payout')).toHaveLength(1);
    }
  );

  it('invited first, then rejected: staff decide, also after 40 days', async () => {
    const id = await newClaim();
    await publishedDecision(id, 4000);
    const { payoutReleaseId } = await fund(id);
    expect(await invitations(id)).toBe(1);
    await setClaim(id, { status: 'rejected' });
    await PayoutEmailService.run(id, inDays(40));
    expect((await keys(id)).filter((k) => k.startsWith('E2:'))).toEqual([]);
    expect(await taskOf(id, 'no_signature')).toHaveLength(0);
    const [task] = await taskOf(id, 'ended_claim_payout');
    expect(task.detail).toMatch(/was invited on .* no reminders/);
    expect(asked()).toHaveLength(1);

    // Closed by staff: not to be invited, no more mails.
    await PayoutEmailService.resolveTask(task.id, actor.id, 'Not to be paid');
    await PayoutEmailService.run(id, inDays(41));
    expect(asked()).toHaveLength(1);

    // Decided for the rejection; a withdrawal afterwards asks again.
    await PayoutFlowService.inviteAnyway(
      payoutReleaseId,
      { reason: 'Granted after all' },
      actor
    );
    await PayoutEmailService.run(id, inDays(42));
    expect(await taskOf(id, 'no_signature')).toHaveLength(1);
    await withdraw(id);
    await PayoutEmailService.run(id, inDays(43));
    expect(
      (await taskOf(id, 'ended_claim_payout')).filter(
        (t) => t.status === 'open'
      )
    ).toHaveLength(1);
  });

  it('the daily check creates the invoice after "Invite anyway"', async () => {
    const { id, releaseId } = await uninvoiced();
    await setClaim(id, { status: 'rejected' });
    const step = vi
      .spyOn(InvoicingService, 'createForRelease')
      .mockResolvedValue(null);
    await PayoutFlowService.inviteAnyway(
      releaseId,
      { reason: 'Granted after all' },
      actor
    );
    step.mockRestore();
    expect(await invitations(id)).toBe(0);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
    expect(await invitations(id)).toBe(1);
  });

  it('a number typed by hand stays until staff looked in Lexware', async () => {
    const { id, releaseId } = await uninvoiced();
    await typed(releaseId, 'RE-HAND');
    const view = await PayoutEscrowService.adminView(id);
    expect(view.releases[0].typedInvoiceNumber).toBe('RE-HAND');
    const sent = lx.sent.length;
    expect(await InvoicingService.createForRelease(releaseId)).toBeNull();
    await expect(
      InvoicingService.issueForRelease(releaseId, actor.id)
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/RE-HAND was entered by hand/),
    });
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.payoutReleaseId, releaseId));
    const [pending] = await db
      .insert(invoices)
      .values({
        claimId: id,
        fundsReceiptId: receipt.id,
        provider: 'none',
        status: 'pending',
        createOutcome: 'not_created',
        grossAmount: '211.50',
        taxRatePercent: '19.00',
        voucherDate: todayBerlin(),
      })
      .returning();
    await expect(
      InvoicingService.retryPending(pending.id, actor.id)
    ).rejects.toMatchObject({ status: 409 });
    expect(lx.sent).toHaveLength(sent);
    expect((await release(releaseId)).invoiceNumber).toBe('RE-HAND');
    await InvoicingService.issueForRelease(releaseId, actor.id, {
      confirmedAbsent: true,
    });
    expect(lx.sent).toHaveLength(sent + 1);
    expect((await release(releaseId)).invoiceNumber).toMatch(/^NR-/);
  });

  it('a row that was certainly not created is reported at once', async () => {
    const { id, releaseId } = await uninvoiced();
    const [receipt] = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.payoutReleaseId, releaseId));
    await db.insert(invoices).values({
      claimId: id,
      fundsReceiptId: receipt.id,
      provider: 'none',
      status: 'pending',
      createOutcome: 'not_created',
      createAttemptedAt: new Date(),
      grossAmount: '211.50',
      taxRatePercent: '19.00',
      voucherDate: todayBerlin(),
    });
    await InvoicingService.alertMissing(releaseId, 'not connected');
    expect(notices).toHaveLength(1);
  });

  it('CompanyPension: told when it fails before a row exists', async () => {
    const step = vi
      .spyOn(InvoicingService, 'createForRelease')
      .mockRejectedValue(new Error('connection lost'));
    const id = await newClaim({ caseType: 'bav_cashout' });
    expect((await fund(id)).invoiceStatus).toBeNull();
    expect(missing()).toHaveLength(1);
    expect(missing()[0].detailLines.join(' ')).toMatch(
      /connection lost.*Needs a click: it is not repeated automatically/
    );
    // Without a connection there is no notice, as before.
    step.mockRestore();
    setInvoiceProviderForTests(new NoopInvoiceProvider());
    try {
      await fund(await newClaim({ caseType: 'bav_cashout' }));
    } finally {
      setInvoiceProviderForTests(provider);
    }
    expect(notices).toHaveLength(1);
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

  it('matched before the platform update: left to staff', async () => {
    // An invoice made now would also invite the client of an old payout.
    const id = await newClaim();
    await publishedDecision(id, 4000);
    const step = vi
      .spyOn(InvoicingService, 'createForRelease')
      .mockRejectedValue(new Error('connection lost'));
    const { payoutReleaseId } = await fund(id);
    step.mockRestore();
    const told = notices.length;
    const start = (await updateStart())!;
    const matchedAt = (hours: number) =>
      db
        .update(payoutReleases)
        .set({ matchedAt: new Date(start.getTime() - hours * 3_600_000) })
        .where(eq(payoutReleases.id, payoutReleaseId));
    await matchedAt(72);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toHaveLength(0);
    expect(notices).toHaveLength(told);
    // During the deploy: new work.
    await matchedAt(1);
    await PayoutFlowService.sweepMissingInvoices();
    expect(await rows(id)).toMatchObject([{ status: 'issued' }]);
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
