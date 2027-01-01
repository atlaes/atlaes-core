/**
 * Against PostgreSQL: recording the SummitFX payment without the portal, a
 * payment summary and an e-mail that were cut off, and the two notices to
 * the client outside the payout plan. Made-up people, sample IBANs.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { payoutReleases, payoutSummaries } from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import * as updateMails from '../client-updates/emails/send';
import { clearPayoutAccountCache } from '../payout-accounts';
import { PayoutEmailService } from '../payout-emails';
import {
  listStuckEmails,
  STUCK_EMAIL_MS,
  STUCK_TASKS_PER_RUN,
} from '../payout-emails/stuck';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import * as payoutMails from '../payout-emails/send';
import { PayoutEscrowService } from './escrow';
import { PayoutSummaryService, SUMMARY_STUCK_MS } from './summary';
import { PayoutFlowService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const claimIds: string[] = [];
const actor = { id: '' };
let firmId = '';
const today = new Date().toISOString().slice(0, 10);
const mails: { from: string; subject: string; all: string; gpr: boolean }[] =
  [];
let works = true;

async function client(
  caseType: 'drv_refund' | 'bav_cashout',
  over: Partial<typeof payoutReleases.$inferInsert> = {}
) {
  const [u] = await db
    .insert(users)
    .values({
      email: `pn-${claimIds.length}-${tag}@example.com`,
      emailVerified: true,
    })
    .returning();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      caseType,
      pensionType: caseType === 'bav_cashout' ? 'private' : null,
      status: 'submitted',
      firstName: 'Robin',
      lastName: 'Example',
      nationality: 'Austria',
      currentCountry: 'Austria',
      lawFirmId: firmId,
      lawFirmRef: `PN-${claimIds.length}`,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(c.id);
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: c.id,
      amountReceivedEur: '5000.00',
      valueDate: '2026-12-01',
      feeEur: '487.50',
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '309.00',
      clientAmountEur: '4512.50',
      invoiceNumber: `RE-PN-${claimIds.length}`,
      status: 'open',
      matchedAt: new Date(),
      ...over,
    })
    .returning();
  return { userId: u.id, claimId: c.id, id: r.id };
}
type P = Awaited<ReturnType<typeof client>>;

const SIGNED_INR = {
  status: 'signed',
  signedAt: new Date(Date.now() - 86_400_000),
  route: 'B',
  account: {
    accountHolder: 'Robin Example',
    bank: 'Sample Bank',
    country: 'IN',
    currency: 'INR',
    accountNumber: '000123456789',
  },
};
/** The firm's transfer to SummitFX. */
const funding = (p: P, paid: boolean) =>
  db.insert(payoutLines).values({
    lawFirmId: firmId,
    claimId: p.claimId,
    payoutReleaseId: p.id,
    kind: 'client',
    route: 'B',
    recipient: 'Sample Collection',
    amount: '4512.50',
    account: 'DE02120300000000202051',
    transferMethod: 'SEPA',
    reference: `PN ${tag}`,
    ...(paid ? { status: 'paid', paidOn: today, paidAt: new Date() } : {}),
  });
const dispatch = (p: P, currency = 'INR') =>
  PayoutEscrowService.recordOnwardTransfer(
    p.claimId,
    p.id,
    { amount: 400_000, currency, transferDate: today },
    actor
  );
const row = async (p: P) =>
  (
    await db.select().from(payoutReleases).where(eq(payoutReleases.id, p.id))
  )[0];
const set = (p: P, values: Partial<typeof payoutReleases.$inferInsert>) =>
  db.update(payoutReleases).set(values).where(eq(payoutReleases.id, p.id));
const underReview = (p: P, savedAt = new Date()) =>
  set(p, {
    reviewRequired: true,
    reviewClearedAt: null,
    accountConfirmedAt: savedAt,
  });
const review = (p: P) => PayoutFlowService.clearReview(p.id, actor);
const told = () =>
  mails.filter((m) => m.subject === 'You can continue with your payout').length;

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  vi.spyOn(updateMails, 'sendClientUpdateEmail').mockImplementation(
    async (m) => {
      mails.push({
        from: m.fromName,
        subject: m.subject,
        all: JSON.stringify(m),
        gpr: true,
      });
      return works;
    }
  );
  vi.spyOn(payoutMails, 'sendRawPayoutEmail').mockImplementation(async (m) => {
    mails.push({
      from: m.fromName,
      subject: m.subject,
      all: JSON.stringify(m),
      gpr: false,
    });
    return works;
  });
  const [a] = await db
    .insert(users)
    .values({ email: `pn-admin-${tag}@example.com`, role: 'admin' })
    .returning();
  actor.id = a.id;
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `PN ${tag}`, contactEmail: `pn-${tag}@example.com` })
    .returning();
  firmId = f.id;
});
beforeEach(() => {
  mails.length = 0;
  works = true;
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('the SummitFX payment, recorded by staff', () => {
  it('waits until the funding is recorded as paid', async () => {
    const p = await client('drv_refund', SIGNED_INR);
    await expect(dispatch(p)).rejects.toMatchObject({
      status: 409,
      code: 'funding_missing',
    });
    await funding(p, false);
    await expect(dispatch(p)).rejects.toMatchObject({
      code: 'funding_missing',
    });
    const admin = async () =>
      (await PayoutEscrowService.adminView(p.claimId)).transfers[0];
    expect((await admin()).waitsForFunding).toBe(true);
    expect((await row(p)).onwardTransferDate).toBeNull();
    expect(mails).toEqual([]);

    await db
      .update(payoutLines)
      .set({ status: 'paid', paidOn: today, paidAt: new Date() })
      .where(eq(payoutLines.payoutReleaseId, p.id));
    expect((await admin()).waitsForFunding).toBe(false);
    await dispatch(p);
    expect((await row(p)).onwardTransferDate).toBe(today);
  });

  it('only in the currency the client signed for, also when corrected', async () => {
    const p = await client('drv_refund', SIGNED_INR);
    await funding(p, true);
    await expect(dispatch(p, 'USD')).rejects.toMatchObject({
      status: 409,
      code: 'currency_mismatch',
    });
    await dispatch(p, 'inr');
    await expect(dispatch(p, 'USD')).rejects.toMatchObject({
      code: 'currency_mismatch',
    });
    expect((await row(p)).onwardCurrency).toBe('INR');
  });
});

describe('a payment summary that was cut off', () => {
  async function pending(age: number) {
    const p = await client('drv_refund', {
      ...SIGNED_INR,
      onwardAmount: '400000.00',
      onwardCurrency: 'INR',
      onwardTransferDate: today,
    });
    await funding(p, true);
    const [s] = await db
      .insert(payoutSummaries)
      .values({
        releaseId: p.id,
        version: 1,
        kind: 'exchange_payment',
        dispatchedOn: today,
        fileName: 'summary.pdf',
        createdAt: new Date(Date.now() - age),
      })
      .returning();
    return { p, id: s.id };
  }
  const status = async (id: string) =>
    (
      await db.select().from(payoutSummaries).where(eq(payoutSummaries.id, id))
    )[0].status;

  it('is written again after ten minutes, once', async () => {
    const { p, id } = await pending(SUMMARY_STUCK_MS + 60_000);
    const store = vi
      .spyOn(PayoutFlowService, 'storeFile')
      .mockResolvedValue(null as never);
    await PayoutEscrowService.createSummary(p.claimId, p.id, null, actor);
    expect(await status(id)).toBe('ready');
    await PayoutEscrowService.createSummary(p.claimId, p.id, null, actor);
    expect(store).toHaveBeenCalledTimes(1);
    store.mockRestore();
  });

  it('before that staff are told to wait', async () => {
    const { p, id } = await pending(60_000);
    await expect(
      PayoutEscrowService.createSummary(p.claimId, p.id, null, actor)
    ).rejects.toMatchObject({ status: 409, code: 'summary_pending' });
    expect(await status(id)).toBe('pending');
  });

  it('withdrawn while it is written, it stays withdrawn', async () => {
    const { p, id } = await pending(SUMMARY_STUCK_MS + 60_000);
    const store = vi
      .spyOn(PayoutFlowService, 'storeFile')
      .mockImplementation(async () => {
        await PayoutSummaryService.withdraw(p.id, 'Wrong amount', actor);
        return null as never;
      });
    await PayoutSummaryService.onDispatched(p.id, actor);
    expect(await status(id)).toBe('withdrawn');
    store.mockRestore();
  });
});

describe('an e-mail that is still "sending"', () => {
  it('gives one task after an hour and is not sent again', async () => {
    const p = await client('drv_refund');
    const log = (eventKey: string, age: number, over = {}) =>
      db.insert(payoutEmailLog).values({
        claimId: p.claimId,
        releaseId: p.id,
        template: 'E3',
        eventKey: `${eventKey}:${p.id}`,
        templateVersion: '1',
        recipient: 'client@example.com',
        createdAt: new Date(Date.now() - age),
        ...over,
      });
    await log('STUCK', STUCK_EMAIL_MS + 60_000);
    await log('NEW', STUCK_EMAIL_MS / 2);
    await log('SENT', STUCK_EMAIL_MS * 2, { status: 'sent' });
    await log('MARK', STUCK_EMAIL_MS * 2, { template: 'mark' });
    const notice = vi.mocked(updateMails.sendClientUpdateEmail);
    notice.mockClear();
    const tasks = () =>
      db
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.claimId, p.claimId),
            eq(payoutTasks.kind, 'email_stuck')
          )
        );
    await PayoutEmailService.runDaily();
    await PayoutEmailService.runDaily();
    expect(await tasks()).toMatchObject([{ status: 'open', releaseId: p.id }]);
    // Nobody brings the task back once a person has closed it.
    await db
      .update(payoutTasks)
      .set({ status: 'done' })
      .where(eq(payoutTasks.claimId, p.claimId));
    await PayoutEmailService.runDaily();
    expect(await tasks()).toMatchObject([{ status: 'done' }]);
    const [row] = await db
      .select()
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.eventKey, `STUCK:${p.id}`));
    expect(row.status).toBe('sending');
  });

  it('a large backlog: 20 tasks, and one for a manager with the rest', async () => {
    const p = await client('drv_refund');
    await db.insert(payoutEmailLog).values(
      Array.from({ length: STUCK_TASKS_PER_RUN + 15 }, (_, i) => ({
        claimId: p.claimId,
        releaseId: p.id,
        template: 'E3',
        eventKey: `BACKLOG:${i}:${p.id}`,
        templateVersion: '1',
        recipient: 'client@example.com',
        createdAt: new Date(Date.now() - STUCK_EMAIL_MS - (i + 1) * 60_000),
      }))
    );
    const mine = and(
      eq(payoutTasks.claimId, p.claimId),
      eq(payoutTasks.kind, 'email_stuck')
    );
    const single = async () =>
      (await db.select().from(payoutTasks).where(mine)).length;
    const summary = () =>
      db.select().from(staffTasks).where(eq(staffTasks.type, 'email_backlog'));
    const notice = vi.mocked(updateMails.sendClientUpdateEmail);
    notice.mockClear();

    await PayoutEmailService.runDaily();
    await PayoutEmailService.runDaily();
    expect(await single()).toBe(STUCK_TASKS_PER_RUN);
    expect(await summary()).toMatchObject([
      { status: 'open', claimId: null, sourceType: 'email_backlog' },
    ]);
    expect((await summary())[0].detail).toMatch(/^15 more payout e-mails/);
    const list = await listStuckEmails();
    expect(list.total).toBe(STUCK_TASKS_PER_RUN + 15);
    expect(list.items.filter((m) => m.hasTask)).toHaveLength(
      STUCK_TASKS_PER_RUN
    );

    // Staff closed them: the rest gets its own, and the summary ends.
    await db.update(payoutTasks).set({ status: 'done' }).where(mine);
    await PayoutEmailService.runDaily();
    expect(await single()).toBe(STUCK_TASKS_PER_RUN + 15);
    expect(await summary()).toMatchObject([{ status: 'done' }]);
    expect((await listStuckEmails()).total).toBe(15);

    // Nothing was sent again.
    const logs = await db
      .select()
      .from(payoutEmailLog)
      .where(like(payoutEmailLog.eventKey, `BACKLOG:%:${p.id}`));
    expect(logs.every((l) => l.status === 'sending')).toBe(true);
    await db
      .delete(payoutEmailLog)
      .where(like(payoutEmailLog.eventKey, `BACKLOG:%:${p.id}`));
    await db.delete(staffTasks).where(eq(staffTasks.type, 'email_backlog'));
  });
});

describe('"You can continue with your payout"', () => {
  it('once per review, and never without one', async () => {
    const p = await client('drv_refund');
    await review(p);
    expect(told()).toBe(0);
    await underReview(p);
    await Promise.all([review(p), review(p)]);
    await review(p);
    expect(told()).toBe(1);
    // The client saves another account, which is reviewed again.
    await underReview(p, new Date(Date.now() + 1000));
    await review(p);
    expect(told()).toBe(2);
  });

  it.each([
    [
      'the case is on hold',
      (p: P) =>
        db
          .update(claimsTable)
          .set({ payoutHoldAt: new Date(), payoutHoldReason: 'Sample' })
          .where(eq(claimsTable.id, p.claimId)),
    ],
    ['the payout is held', (p: P) => set(p, { heldAt: new Date() })],
    [
      'the payment may be somebody else’s',
      (p: P) => set(p, { assignmentStoppedAt: new Date() }),
    ],
    [
      'the client withdrew',
      (p: P) =>
        db.insert(contractWithdrawals).values({
          claimId: p.claimId,
          userId: p.userId,
          policyVersion: 'test',
          declarationText: 'test',
        }),
    ],
  ])('not while %s', async (_name, stop) => {
    const p = await client('drv_refund');
    await underReview(p);
    await stop(p);
    await review(p);
    expect(told()).toBe(0);
  });

  it('not sent, it waits for a person', async () => {
    const p = await client('drv_refund');
    await underReview(p);
    works = false;
    await review(p);
    const [row] = await db
      .select()
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, p.claimId));
    expect(row).toMatchObject({ template: 'CONT', status: 'sending' });
  });
});

describe('the service the client knows', () => {
  const notices = async (caseType: 'drv_refund' | 'bav_cashout') => {
    const p = await client(caseType);
    await PayoutFlowService.chooseDestination(p.userId, p.id, {
      country: 'DE',
      currency: 'EUR',
    });
    // Another holder: the details need a review.
    await PayoutFlowService.saveBankDetails(p.userId, p.id, 'A', {
      accountHolder: 'Kim Sample',
      bank: 'Commerzbank',
      account: 'DE89370400440532013000',
    });
    await review(p);
    return mails.filter((m) =>
      [
        'Your payout details were updated',
        'You can continue with your payout',
      ].includes(m.subject)
    );
  };

  it('Germany Pension Refund', async () => {
    const sent = await notices('drv_refund');
    expect(sent).toHaveLength(2);
    for (const m of sent) {
      expect(m.gpr).toBe(true);
      expect(m.all).toContain('your Germany Pension Refund account');
      expect(m.all).not.toContain('CompanyPension');
    }
  });

  it('CompanyPension', async () => {
    const sent = await notices('bav_cashout');
    expect(sent).toHaveLength(2);
    for (const m of sent) {
      expect(m.from).toContain('CompanyPension');
      expect(m.all).toContain('your CompanyPension account');
      expect(m.all).not.toContain('Germany Pension Refund');
    }
  });
});
