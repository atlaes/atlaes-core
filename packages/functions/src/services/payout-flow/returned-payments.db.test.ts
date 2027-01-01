/**
 * Returned payments (launch handover ch. 09) against PostgreSQL: a payment
 * that came back is stopped at once, kept as it was, and sent again only
 * after a manager authorised it, for what came back. Sample IBANs only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import {
  payoutEmailLog,
  payoutTasks,
  refundFollowUps,
} from '../../drizzle/schema/payout-emails';
import { clearPayoutAccountCache } from '../payout-accounts';
import { PayoutQueueService } from '../payout-queue';
import * as limits from '../payout-queue/config';
import { publishedDecision, signaturePng } from '../../test/payout';
import { BankChangeService } from './bank-change';
import { clientDueEur } from './due';
import { PayoutEscrowService } from './escrow';
import { PayoutOverviewService } from './overview';
import { ReturnedPaymentService } from './returned-payments';
import { PayoutMissingService } from './missing-payment';
import { PayoutSummaryService } from './summary';
import { PayoutFlowService } from '.';

const OLD = 'DE89370400440532013000';
const NEW = 'DE02120300000000202051';
const tag = Math.random().toString(36).slice(2, 8);
let firmId = '';
let staff = { id: '' };
let manager = { id: '' };
const claimIds: string[] = [];
let n = 0;

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function release(
  over: Partial<typeof payoutReleases.$inferInsert> = {},
  confirmed = false
) {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `rp-${n}-${tag}@example.com`, emailVerified: true })
    .returning();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'submitted',
      caseType: 'drv_refund',
      firstName: 'Robin',
      lastName: `Example${n}`,
      nationality: 'Germany',
      currentCountry: 'Germany',
      lawFirmId: firmId,
      lawFirmRef: `T-${n}`,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(c.id);
  let decisionId: string | null = null;
  if (confirmed) {
    const d = await publishedDecision(c.id, 30_000);
    await db
      .update(payoutDecisions)
      .set({ reviewOutcome: 'confirmed' })
      .where(eq(payoutDecisions.id, d.id));
    decisionId = d.id;
  }
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: c.id,
      decisionId,
      amountReceivedEur: '12500.00',
      valueDate: day(-10),
      feeEur: '2500.00',
      feeCapped: true,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '2321.50',
      clientAmountEur: '10000.00',
      invoiceNumber: `RE-${n}`,
      status: 'signed',
      signedAt: new Date(Date.now() - 5 * 86_400_000),
      matchedAt: new Date(),
      route: 'A',
      zeDocumentNumber: `ZE-${n}`,
      zeS3Key: `claims/${c.id}/payout/ze/old.pdf`,
      account: {
        accountHolder: 'Robin Example',
        bank: 'Test Bank',
        country: 'DE',
        currency: 'EUR',
        iban: OLD,
      },
      ...over,
    })
    .returning();
  await PayoutQueueService.onReleased(r.id);
  return { userId: u.id, claimId: c.id, id: r.id };
}
type P = Awaited<ReturnType<typeof release>>;

const INR = {
  route: 'B',
  account: {
    accountHolder: 'Robin Example',
    bank: 'Sample Bank',
    country: 'IN',
    currency: 'INR',
    accountNumber: '000123456789',
  },
};
const clientLines = async (id: string) =>
  db
    .select()
    .from(payoutLines)
    .where(
      and(eq(payoutLines.payoutReleaseId, id), eq(payoutLines.kind, 'client'))
    )
    .orderBy(payoutLines.part);
const row = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const pay = (lineId: string, paidOn = day(0)) =>
  PayoutQueueService.markLinePaid({
    firmId,
    lineId,
    paidOn,
    actorId: staff.id,
  });
const payClient = async (p: P) => {
  for (const l of await clientLines(p.id)) await pay(l.id);
};
const returnedByFirm = async (p: P) =>
  PayoutQueueService.correctLine({
    firmId,
    lineId: (await clientLines(p.id))[0].id,
    paidOn: null,
    reason: 'Returned by the bank',
    actorId: staff.id,
  });
const view = async (p: P) =>
  (await ReturnedPaymentService.views(p.claimId))[p.id];
const check = (
  p: P,
  returnedAmount: number,
  over: Partial<Parameters<typeof ReturnedPaymentService.check>[2]> = {}
) =>
  ReturnedPaymentService.check(
    p.claimId,
    p.id,
    {
      location: 'law_firm',
      returnedAmount,
      returnedCurrency: 'EUR',
      returnedOn: day(0),
      evidence: 'Statement of the law firm, line 4',
      atlaesError: false,
      ...over,
    },
    staff
  );
const authorise = async (p: P, coverOn: string | null = null) => {
  const v = await view(p);
  return ReturnedPaymentService.authorise(
    p.claimId,
    p.id,
    {
      note: 'Compared the account with the signed instruction',
      bankDetailsChecked: true,
      coverOn,
      seen: {
        returnId: v.open!.id,
        instructionVersion: v.instructionVersion,
        retryEur: v.proposedEur ?? 0.01,
      },
    },
    manager
  );
};
const openTasks = async (p: P) =>
  (
    await db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, p.claimId),
          eq(payoutTasks.kind, 'payment_returned'),
          eq(payoutTasks.status, 'open')
        )
      )
  ).map((t) => t.dedupeKey.split(':').pop());
const log = (p: P) =>
  db
    .select()
    .from(refundFollowUps)
    .where(eq(refundFollowUps.claimId, p.claimId))
    .orderBy(refundFollowUps.createdAt);

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  vi.spyOn(limits, 'dailyTransferLimitEur').mockReturnValue(5_000_000);
  // A transfer without an account cannot be recorded.
  vi.spyOn(limits, 'collectionAccount').mockResolvedValue({
    holder: 'Sample Collection',
    iban: 'DE02120300000000202051',
    bic: null,
    bank: 'Sample Bank',
    reference: null,
    holderVerified: true,
  });
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, contactEmail: `rp-${tag}@example.com` })
    .returning();
  firmId = firm.id;
  const people = await db
    .insert(users)
    .values(
      ['staff', 'manager'].map((r) => ({
        email: `rp-${r}-${tag}@example.com`,
        emailVerified: true,
        role: 'admin' as const,
      }))
    )
    .returning();
  staff = { id: people[0].id };
  manager = { id: people[1].id };
});
afterAll(async () => {
  vi.restoreAllMocks();
  if (claimIds.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('a direct payment came back', () => {
  it('is stopped at once; what came back is sent again once a manager says so', async () => {
    const p = await release();
    await payClient(p);
    const first = (await clientLines(p.id))[0];
    await returnedByFirm(p);

    // Stopped: the firm cannot simply pay it again.
    await expect(pay(first.id)).rejects.toThrow(/on hold/);
    expect((await row(p.id)).heldAt).not.toBeNull();
    const v = await view(p);
    expect(v.open).toMatchObject({
      source: 'firm',
      sentEur: 10_000,
      transfers: [{ amountEur: 10_000, on: first.paidOn }],
    });
    expect(v.blocked.authorise).toMatch(/where the money is/);
    expect(await openTasks(p)).toEqual(['check']);
    // Recorded again by customer service: the same record.
    const again = await ReturnedPaymentService.record(
      p.claimId,
      p.id,
      { reason: 'The client says it bounced' },
      staff
    );
    expect(again).toEqual({ returnId: v.open!.id, created: false });

    // The firm said "sent" above: a manager answers that first.
    const report = (await BankChangeService.views(p.claimId))[p.id].reports[0];
    const { TransferReportService } = await import('./transfer-reports');
    await TransferReportService.answer(
      p.claimId,
      p.id,
      report.id,
      { outcome: 'not_sent', note: 'Asked the firm' },
      manager
    );

    await expect(check(p, 10_000.01)).rejects.toThrow(/No more than/);
    await check(p, 9_950);
    expect(await openTasks(p)).toEqual(['authorise']);
    expect(await view(p)).toMatchObject({
      proposedEur: 9_950,
      open: { chargesEur: 50 },
      blocked: { authorise: null },
    });
    // The check alone sends nothing.
    await expect(pay(first.id)).rejects.toThrow(/on hold/);
    await TransferReportService.answer(
      p.claimId,
      p.id,
      (await BankChangeService.views(p.claimId))[p.id].reports.find(
        (x) => !x.resolvedAt
      )!.id,
      { outcome: 'not_sent', note: 'Asked the firm' },
      manager
    );
    await expect(
      ReturnedPaymentService.authorise(
        p.claimId,
        p.id,
        {
          note: 'Checked',
          bankDetailsChecked: true,
          seen: {
            returnId: v.open!.id,
            instructionVersion: 1,
            retryEur: 10_000,
          },
        },
        manager
      )
    ).rejects.toMatchObject({ code: 'amount_changed' });

    const seen = {
      returnId: v.open!.id,
      instructionVersion: 1,
      retryEur: 9_950,
    };
    const ok = () =>
      ReturnedPaymentService.authorise(
        p.claimId,
        p.id,
        { note: 'Checked', bankDetailsChecked: true, seen },
        manager
      );
    const both = await Promise.all([ok(), ok()]);
    expect(both.filter((x) => x.authorised)).toHaveLength(1);
    await PayoutQueueService.onReleased(p.id);
    // One open transfer of what came back; the platform has not paid it.
    expect(await clientLines(p.id)).toMatchObject([
      { status: 'open', amount: '9950.00', paidOn: null },
    ]);
    expect(clientDueEur(await row(p.id))).toBe(9_950);
    expect((await row(p.id)).clientAmountEur).toBe('10000.00');
    expect(await openTasks(p)).toEqual([]);
    await payClient(p);
    const listed = await PayoutOverviewService.list(undefined, p.claimId);
    expect(listed.rows[0].outstandingEur).toBe(0);
    // The first transfer stays on record.
    expect((await view(p)).history[0]).toMatchObject({
      outcome: 'retry',
      retryEur: 9_950,
      transfers: [{ amountEur: 10_000 }],
    });
  });

  it('ATLAES caused it: the full amount, once its money is with the firm', async () => {
    const p = await release();
    await payClient(p);
    await returnedByFirm(p);
    await check(p, 9_950, { atlaesError: true });
    expect((await view(p)).proposedEur).toBe(10_000);
    await expect(authorise(p)).rejects.toThrow(/covers the difference/);
    await authorise(p, day(0));
    expect((await clientLines(p.id))[0]).toMatchObject({
      amount: '10000.00',
      status: 'open',
    });
    expect(clientDueEur(await row(p.id))).toBe(10_000);
  });

  it('a changed account is signed and checked first; the new transfer is not larger', async () => {
    const p = await release(
      { amountReceivedEur: '30000.00', clientAmountEur: '27500.00' },
      true
    );
    await payClient(p);
    await returnedByFirm(p);
    await check(p, 27_450);
    const views = async () => (await BankChangeService.views(p.claimId))[p.id];
    expect((await views()).blocked.request).toBeNull();
    await BankChangeService.request(
      p.claimId,
      p.id,
      { reason: 'The old account is closed', execution: 'not_started' },
      staff
    );
    await expect(authorise(p)).rejects.toThrow(/bank change is under way/);
    await BankChangeService.reopen(
      p.claimId,
      p.id,
      { note: 'Called the client back' },
      staff
    );
    await PayoutFlowService.chooseDestination(p.userId, p.id, {
      country: 'DE',
      currency: 'EUR',
    });
    const saved = await PayoutFlowService.saveBankDetails(p.userId, p.id, 'A', {
      accountHolder: 'Robin Example',
      bank: 'DKB',
      account: NEW,
    });
    if (saved.release.reviewRequired)
      await PayoutFlowService.clearReview(p.id, staff);
    // What the client confirms: the figure that is sent, and why it is less.
    const preview = await PayoutFlowService.previewZe(p.userId, p.id);
    const text = JSON.stringify(preview.text);
    expect(text).toContain('Auszahlung des Restbetrags · 27.450,00 EUR');
    expect(text).toContain('27.500,00 EUR – 50,00 EUR = 27.450,00 EUR');
    expect(text).toMatch(/Payout of the remaining amount · €27,450\.00/);
    expect(text).toMatch(/An earlier transfer came back and €50\.00/);
    const shown = await PayoutFlowService.getClientState(p.userId);
    expect(shown.release!.breakdown!.rows.slice(-2)).toMatchObject([
      { kind: 'not_returned', value: 50 },
      { kind: 'total', value: 27_450 },
    ]);
    await PayoutFlowService.sign(p.userId, p.id, {
      signatureDataUrl: signaturePng(),
      ip: null,
      version: preview.version!,
    });
    const v = await views();
    await expect(authorise(p)).rejects.toThrow(/bank change is under way/);
    const lifted = await BankChangeService.lift(
      p.claimId,
      p.id,
      {
        note: 'Checked the new instruction',
        seen: {
          holdId: v.hold!.id,
          instructionVersion: v.instructionVersion,
        },
      },
      manager
    );
    // The returned payment still stops it.
    expect(lifted.remaining).toContain('release_hold');
    expect(await clientLines(p.id)).toEqual([]);
    expect(await view(p)).toMatchObject({
      signedEur: 27_450,
      proposedEur: 27_450,
    });
    // Found out later that less came back: signed again first.
    await check(p, 27_440);
    await expect(authorise(p)).rejects.toThrow(
      /signed for EUR 27450\.00, but EUR 27440\.00/
    );
    await check(p, 27_450);
    expect(await authorise(p)).toMatchObject({ retryEur: 27_450 });
    expect(await clientLines(p.id)).toMatchObject([
      {
        status: 'open',
        amount: '27450.00',
        account: expect.stringMatching(/^DE02/),
      },
    ]);
  });

  it('follow-up steps lost in a crash run later, and only once', async () => {
    const p = await release();
    await payClient(p);
    const down = vi
      .spyOn(PayoutSummaryService, 'withdraw')
      .mockRejectedValueOnce(new Error('connection lost'));
    // The action is saved although the steps after it failed.
    await returnedByFirm(p);
    down.mockRestore();
    expect((await row(p.id)).heldAt).not.toBeNull();
    expect(await openTasks(p)).toEqual([]);
    const summaries = async () =>
      (await PayoutSummaryService.live([p.id])).length;
    expect(await summaries()).toBe(1);

    const daily = () => ReturnedPaymentService.settleAll();
    await daily();
    await daily();
    expect(await summaries()).toBe(0);
    expect(await openTasks(p)).toEqual(['check']);
    const returned = async () =>
      (await log(p)).filter((x) => /^Payment returned/.test(x.action ?? ''));
    expect(await returned()).toHaveLength(1);

    // The same after the authority: its transfer and its tasks.
    await check(p, 9_950);
    const failed = vi
      .spyOn(PayoutQueueService, 'onReleased')
      .mockRejectedValueOnce(new Error('connection lost'));
    const v = await view(p);
    await authorise(p);
    failed.mockRestore();
    const [open] = await db
      .select()
      .from(payoutReturns)
      .where(eq(payoutReturns.id, v.open!.id));
    expect(open.followUp).toMatchObject([{ step: 'ended' }]);
    await daily();
    await daily();
    const texts = (await log(p)).map((x) => x.action);
    expect(
      texts.filter((t) => /authorised; the law firm/.test(t!))
    ).toHaveLength(1);
    expect(await clientLines(p.id)).toHaveLength(1);
    expect(await openTasks(p)).toEqual([]);
  });

  it('parallel runs of the follow-up steps write the log entry once', async () => {
    const p = await release();
    await payClient(p);
    const down = vi
      .spyOn(PayoutSummaryService, 'withdraw')
      .mockRejectedValueOnce(new Error('connection lost'));
    await returnedByFirm(p);
    down.mockRestore();
    const id = (await view(p)).open!.id;
    // Both runs have read the open steps before either writes the entry.
    let arrived = 0;
    let go = () => {};
    const both = new Promise<void>((r) => (go = r));
    const real = PayoutMissingService.noted.bind(PayoutMissingService);
    const noted = vi
      .spyOn(PayoutMissingService, 'noted')
      .mockImplementation(async (...args) => {
        if (++arrived === 2) go();
        await both;
        return real(...args);
      });
    await Promise.all([
      ReturnedPaymentService.settle(id),
      ReturnedPaymentService.settle(id),
    ]);
    noted.mockRestore();
    expect(arrived).toBe(2);
    expect(
      (await log(p)).filter((x) => /^Payment returned/.test(x.action ?? ''))
    ).toHaveLength(1);
    expect(await openTasks(p)).toEqual(['check']);
  });

  it('nothing can be signed before it is known how much came back', async () => {
    const p = await release(
      { amountReceivedEur: '30000.00', clientAmountEur: '27500.00' },
      true
    );
    await payClient(p);
    await returnedByFirm(p);
    await BankChangeService.request(
      p.claimId,
      p.id,
      { reason: 'The old account is closed', execution: 'not_started' },
      staff
    );
    await BankChangeService.reopen(
      p.claimId,
      p.id,
      { note: 'Called the client back' },
      staff
    );
    const blockers = async () =>
      (await PayoutFlowService.previewZe(p.userId, p.id)).blockers;
    expect(await blockers()).toContain('return_check');
    await check(p, 27_450);
    expect(await blockers()).not.toContain('return_check');
    // Managed conversion works with the same figure.
    const options = await PayoutFlowService.chooseDestination(p.userId, p.id, {
      country: 'IN',
      currency: 'INR',
    });
    expect(options.amountEur).toBe(27_450);
    expect(options.quote).toMatchObject({ amountEur: 27_450 });
  });

  it('a mistake is undone without a second e-mail to the client', async () => {
    const p = await release();
    await payClient(p);
    const before = (await clientLines(p.id))[0];
    await db
      .insert(payoutEmailLog)
      .values({
        claimId: p.claimId,
        releaseId: p.id,
        template: 'E4S',
        eventKey: `E4:${p.id}`,
        templateVersion: 'test',
        recipient: 'robin@example.com',
        status: 'sent',
      })
      .onConflictDoNothing();
    await ReturnedPaymentService.record(
      p.claimId,
      p.id,
      { reason: 'Wrong case' },
      staff
    );
    const close = async () =>
      ReturnedPaymentService.close(
        p.claimId,
        p.id,
        {
          outcome: 'mistake',
          note: 'The note was for another client',
          seen: { returnId: (await view(p)).open!.id },
        },
        manager
      );
    await close();
    expect((await clientLines(p.id))[0]).toMatchObject({
      status: 'paid',
      paidOn: before.paidOn,
      amount: '10000.00',
    });
    expect(await row(p.id)).toMatchObject({
      heldAt: null,
      receiptStatus: null,
    });
    const mails = await db
      .select()
      .from(payoutEmailLog)
      .where(
        and(
          eq(payoutEmailLog.releaseId, p.id),
          like(payoutEmailLog.eventKey, 'E4:%')
        )
      );
    expect(mails.map((m) => m.eventKey)).toEqual([`E4:${p.id}`]);
  });

  it('a transfer that never left is open again for the full amount', async () => {
    const p = await release();
    await payClient(p);
    await returnedByFirm(p);
    await ReturnedPaymentService.close(
      p.claimId,
      p.id,
      {
        outcome: 'not_sent',
        note: 'The firm entered it by mistake',
        seen: { returnId: (await view(p)).open!.id },
      },
      manager
    );
    await payClient(p);
    expect((await clientLines(p.id))[0]).toMatchObject({
      status: 'paid',
      amount: '10000.00',
    });
  });
});

describe('a SummitFX payment came back', () => {
  const onward = {
    amount: 900_000,
    currency: 'INR',
    transferDate: day(0),
  };
  const record = (p: P) =>
    PayoutEscrowService.recordOnwardTransfer(p.claimId, p.id, onward, staff);

  it('a return recorded in the same moment is not overwritten', async () => {
    const p = await release(INR);
    await payClient(p);
    await record(p);
    const correction = { ...onward, amount: 900_001 };
    let late: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx: any) => {
      await tx
        .select({ id: payoutReleases.id })
        .from(payoutReleases)
        .where(eq(payoutReleases.id, p.id))
        .for('update');
      // Read the payment as sent, and now waits for the row.
      late = PayoutEscrowService.recordOnwardTransfer(
        p.claimId,
        p.id,
        correction,
        staff
      );
      late.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400));
      await tx
        .update(payoutReleases)
        .set({
          heldAt: new Date(),
          onwardAmount: null,
          onwardCurrency: null,
          onwardTransferDate: null,
        })
        .where(eq(payoutReleases.id, p.id));
    });
    await expect(late).rejects.toMatchObject({ code: 'payout_hold' });
    expect((await row(p.id)).onwardTransferDate).toBeNull();
  });

  it('still with SummitFX: no euros move, a new payment needs the authority', async () => {
    const p = await release(INR);
    await payClient(p);
    await record(p);
    await PayoutEscrowService.onwardReturned(
      p.claimId,
      p.id,
      'Account closed',
      staff
    );
    await expect(record(p)).rejects.toMatchObject({ code: 'payout_hold' });
    await check(p, 895_000, {
      location: 'summitfx',
      returnedCurrency: 'INR',
    });
    await authorise(p);
    expect((await clientLines(p.id))[0]).toMatchObject({
      status: 'paid',
      amount: '10000.00',
    });
    expect(clientDueEur(await row(p.id))).toBe(10_000);
    await record(p);
    expect((await row(p.id)).receiptStatus).toBeNull();
    expect((await view(p)).history[0].onward).toEqual({
      amount: 900_000,
      currency: 'INR',
      on: day(0),
    });
  });

  it('back with the law firm: one new transfer to SummitFX', async () => {
    const p = await release(INR);
    await payClient(p);
    await record(p);
    await ReturnedPaymentService.record(
      p.claimId,
      p.id,
      { reason: 'Account closed' },
      staff
    );
    await check(p, 9_900);
    await expect(
      check(p, 895_000, { location: 'summitfx', returnedCurrency: 'INR' })
    ).rejects.toThrow(/already recorded as back/);
    await authorise(p);
    expect(await clientLines(p.id)).toMatchObject([
      { status: 'open', amount: '9900.00', part: 1, parts: 1 },
    ]);
  });
});

it('a months-old payout reported missing twice: one investigation, no new transfer', async () => {
  const p = await release({
    signedAt: new Date(Date.now() - 100 * 86_400_000),
  });
  for (const l of await clientLines(p.id)) await pay(l.id, day(-90));
  await db
    .update(claimsTable)
    .set({ status: 'completed' })
    .where(eq(claimsTable.id, p.claimId));
  await db
    .update(payoutReleases)
    .set({
      receiptStatus: 'confirmed',
      receiptStatusAt: new Date(Date.now() - 80 * 86_400_000),
      completedAt: new Date(Date.now() - 80 * 86_400_000),
      completionReason: 'receipt_confirmed',
    })
    .where(eq(payoutReleases.id, p.id));
  const report = (note: string) =>
    PayoutEscrowService.clientReceipt(p.userId, p.id, 'not_received', { note });
  await Promise.all([report('It never came'), report('It never came')]);
  await report('It never came');
  await report('My bank confirms it');
  await PayoutEscrowService.staffReceipt(
    p.claimId,
    p.id,
    'not_received',
    { source: 'email', note: 'Wrote again' },
    staff
  );

  const entries = await log(p);
  expect(entries.map((e) => e.action)).toEqual([
    expect.stringMatching(/^Client reported in the account: .*never came$/),
    expect.stringMatching(/^Client reported again .*My bank confirms it$/),
    expect.stringMatching(/^Customer service noted a further report/),
  ]);
  expect(entries.at(-1)!.nextFollowUpOn! > day(0)).toBe(true);
  expect(await row(p.id)).toMatchObject({
    receiptStatus: 'not_received',
    completedAt: null,
  });
  const listed = await PayoutOverviewService.list(undefined, p.claimId);
  expect(listed.rows[0]).toMatchObject({ status: 'not_received' });
  expect(listed.counts).toMatchObject({ open: 1, attention: 1 });
  // One transfer, still the first one.
  expect(await clientLines(p.id)).toMatchObject([
    { status: 'paid', paidOn: day(-90) },
  ]);
  expect(
    await db
      .select()
      .from(payoutReleaseHolds)
      .where(eq(payoutReleaseHolds.releaseId, p.id))
  ).toEqual([]);
  expect(
    await db
      .select()
      .from(payoutReturns)
      .where(eq(payoutReturns.releaseId, p.id))
  ).toEqual([]);
});
