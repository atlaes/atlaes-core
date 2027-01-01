/**
 * After the signature (spec v1.5 screens 5 and 6, handover v1.6) against
 * PostgreSQL: the automatic payment summary,
 * receipt, delay update, two-part and managed transfers, private evidence
 * until it is published, returned payments and the client's answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutConfirmations,
  payoutReleases,
} from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { resendReturned } from '../../test/payout';
import { clearPayoutAccountCache } from '../payout-accounts';
import { OpsSettingsService } from '../ops-settings';
import { PayoutEmailService } from '../payout-emails';
import * as send from '../payout-emails/send';
import * as s3 from '../../utils/s3';
import * as working from '../payout-queue/config';
import { PayoutQueueService } from '../payout-queue';
import * as deadlines from './deadlines';
import { PayoutFlowService } from '.';
import { PayoutEscrowService } from './escrow';
import { PayoutOverviewService } from './overview';
import { confirmationProblems, transferRecord } from './confirmations';

const tag = Math.random().toString(36).slice(2, 8);
let today = '2026-12-02';
let firmId = '';
let staffId = '';
const claimIds: string[] = [];
const mails: { subject: string; text: string }[] = [];
const actor = () => ({ id: staffId });

const file = (content: string) =>
  new File([Buffer.from(`%PDF-1.4\n${content}\n%%EOF`)], 'confirmation.pdf', {
    type: 'application/pdf',
  });

/** Signed on 2 December 2026, the example of the spec. */
async function signed(input: { client: number; route: 'A' | 'B' | 'C' }) {
  const [u] = await db
    .insert(users)
    .values({
      email: `pc-${tag}-${claimIds.length}@example.com`,
      emailVerified: true,
    })
    .returning();
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      firstName: 'Asha',
      lastName: tag,
      status: 'submitted',
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(claim.id);
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: claim.id,
      amountReceivedEur: (input.client + 1178.5).toFixed(2),
      valueDate: '2026-11-20',
      feeEur: '1178.50',
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '1000.00',
      clientAmountEur: input.client.toFixed(2),
      invoiceNumber: `RE-${tag}-${claimIds.length}`,
      status: 'signed',
      signedAt: new Date('2026-12-02T08:03:00Z'),
      matchedAt: new Date('2026-11-25T08:00:00Z'),
      route: input.route,
      account: {
        accountHolder: 'Asha',
        bank: 'Sample Bank',
        country: input.route === 'A' ? 'DE' : 'IN',
        currency: input.route === 'B' ? 'INR' : 'EUR',
        iban: 'DE89370400440532013000',
      },
    })
    .returning();
  const [line] = await db
    .insert(payoutLines)
    .values({
      lawFirmId: firmId,
      claimId: claim.id,
      payoutReleaseId: r.id,
      kind: 'client',
      route: input.route,
      recipient: 'Asha',
      amount: input.client.toFixed(2),
      account: 'DE89370400440532013000',
      transferMethod: 'SEPA',
      reference: `Beitragserstattung ${tag}`,
    })
    .returning();
  return { userId: u.id, claimId: claim.id, id: r.id, lineId: line.id };
}

const state = async (userId: string) =>
  (await PayoutFlowService.getClientState(userId)).transfer!;
const pay = (lineId: string, paidOn: string) =>
  PayoutQueueService.markLinePaid({
    firmId,
    lineId,
    paidOn,
    confirmOverrun: true,
    actorId: staffId,
  });
const openTasks = async (claimId: string) =>
  (
    await db
      .select({ kind: payoutTasks.kind })
      .from(payoutTasks)
      .where(
        and(eq(payoutTasks.claimId, claimId), eq(payoutTasks.status, 'open'))
      )
  )
    .map((t) => t.kind)
    .sort();
const adminTransfer = async (claimId: string) =>
  (await PayoutEscrowService.adminView(claimId)).transfers[0];
const subjects = () => mails.splice(0).map((m) => m.subject);

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  // Stored signature dates keep their own day; "now" is the test's day.
  const real = deadlines.todayBerlin;
  vi.spyOn(deadlines, 'todayBerlin').mockImplementation((d) =>
    d && Math.abs(Date.now() - d.getTime()) > 60_000 ? real(d) : today
  );
  vi.spyOn(OpsSettingsService, 'closures').mockResolvedValue(new Set());
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://files.test/x');
  vi.spyOn(working, 'dailyTransferLimitEur').mockReturnValue(50_000);
  // The account the funding lines below are made with.
  vi.spyOn(working, 'collectionAccount').mockResolvedValue({
    holder: 'Asha',
    iban: 'DE89370400440532013000',
    bic: null,
    bank: null,
    reference: null,
    holderVerified: true,
  });
  vi.spyOn(send, 'sendRawPayoutEmail').mockImplementation(async (m) => {
    mails.push({ subject: m.subject, text: m.text });
    return true;
  });
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `PC ${tag}`, contactEmail: `pcf-${tag}@example.com` })
    .returning();
  firmId = firm.id;
  const [staff] = await db
    .insert(users)
    .values({ email: `pc-staff-${tag}@example.com`, emailVerified: true })
    .returning();
  staffId = staff.id;
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (claimIds.length) {
    await db
      .delete(payoutConfirmations)
      .where(
        inArray(
          payoutConfirmations.releaseId,
          db
            .select({ id: payoutReleases.id })
            .from(payoutReleases)
            .where(inArray(payoutReleases.claimId, claimIds))
        )
      );
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
});

describe('direct payment', () => {
  it('receipt once, day 8 and day 10 inside, delay update, then the transfer', async () => {
    const p = await signed({ client: 8000, route: 'A' });
    await PayoutEmailService.run(p.claimId);
    await PayoutEmailService.run(p.claimId);
    const receipt = mails[0].text;
    expect(subjects()).toEqual([
      'We’ve received your signed payment instruction',
    ]);
    expect(receipt).toContain('This usually takes around 10 working days.');
    expect(await openTasks(p.claimId)).toEqual([]);

    // Signed on Wednesday 2 December: day 8 is Monday 14, day 10 Wednesday 16.
    today = '2026-12-11';
    await PayoutEmailService.run(p.claimId);
    expect(await openTasks(p.claimId)).toEqual([]);
    today = '2026-12-14';
    await PayoutEmailService.run(p.claimId);
    expect(await openTasks(p.claimId)).toEqual(['preparation_check']);
    today = '2026-12-16';
    await PayoutEmailService.run(p.claimId);
    expect(await openTasks(p.claimId)).toEqual(['delay_update_due']);
    expect(subjects()).toEqual([]);

    await PayoutEscrowService.setDelay(
      p.claimId,
      p.id,
      {
        reason: 'We’re checking the status of your transfer',
        updateBy: '2026-12-18',
      },
      actor()
    );
    expect(mails[0].text).toContain(
      'We’re checking the status of your transfer. We’ll update you by 18 December 2026, or sooner if your transfer is on its way.'
    );
    expect(subjects()).toEqual(['An update on your payout']);
    expect(await openTasks(p.claimId)).toEqual([]);
    expect((await state(p.userId)).delay?.updateBy).toBe('2026-12-18');
    today = '2026-12-19';
    await PayoutEmailService.run(p.claimId);
    expect(await openTasks(p.claimId)).toEqual(['delay_update_due']);

    today = '2026-12-21';
    await pay(p.lineId, today);
    // v1.6: the summary is saved and the one e-mail goes out at once.
    expect(mails[0].text).toContain(
      'Your refund was sent on 21 December 2026.'
    );
    expect(mails[0].text).toContain('View payment summary');
    expect(subjects()).toEqual(['Your refund is on its way']);
    expect(await openTasks(p.claimId)).toEqual([]);
    const s = await state(p.userId);
    expect(s).toMatchObject({
      stage: 'sent',
      sentOn: '2026-12-21',
      hasReceipt: true,
      summary: 'payment',
      confirmed: true,
      delay: null,
      // No arrival date is worked out from the payment date.
      expectedArrival: null,
    });

    const add = (over: Record<string, unknown> = {}) =>
      PayoutEscrowService.addConfirmation(
        p.claimId,
        p.id,
        {
          part: 1,
          amount: 8000,
          currency: 'EUR',
          reference: `SEPA-${tag}`,
          transferDate: '2026-12-21',
          rate: null,
          chargesEur: null,
          file: file(`sepa ${tag}`),
          ...over,
        },
        actor()
      );
    // Wrong amount: stored, but it cannot be published.
    await add({ amount: 800 });
    let t = await adminTransfer(p.claimId);
    expect(t.confirmations[0].problems.join(' ')).toMatch(/amount differs/);
    await expect(
      PayoutEscrowService.publishConfirmation(
        p.claimId,
        p.id,
        t.confirmations[0].id,
        actor()
      )
    ).rejects.toThrow(/amount differs/);
    // The corrected upload replaces it and stays private.
    const id = await add();
    t = await adminTransfer(p.claimId);
    expect(t.confirmations.map((c) => c.id)).toEqual([id]);
    expect(t.confirmations[0].problems).toEqual([]);
    expect(t.summaries?.map((x) => x.status)).toEqual(['ready']);
    expect(t.summaryEmail?.template).toBe('E4S');
    // The client's download is the platform's summary.
    expect(
      await PayoutEscrowService.clientReceiptUrl(p.userId, p.id)
    ).toBeTruthy();
    expect((await state(p.userId)).confirmations).toEqual([]);
    expect(subjects()).toEqual([]);
    expect(await openTasks(p.claimId)).toEqual([]);

    // v1.6 §7: the client e-mails that nothing arrived; CS marks it once.
    await PayoutEscrowService.staffReceipt(
      p.claimId,
      p.id,
      'not_received',
      { problem: 'not_received', note: 'Client e-mail of 22 Dec' },
      actor()
    );
    await PayoutEscrowService.staffReceipt(
      p.claimId,
      p.id,
      'not_received',
      {},
      actor()
    );
    t = await adminTransfer(p.claimId);
    expect(t.receiptStatus).toBe('not_received');
    expect(t.investigation).toMatchObject({
      open: true,
      owner: `pc-staff-${tag}@example.com`,
      // Monday 21 December → the next working day.
      nextFollowUpOn: '2026-12-22',
    });
    expect(t.investigation?.entries).toHaveLength(1);
    expect(await openTasks(p.claimId)).toEqual(['payment_not_received']);
    expect(subjects()).toEqual([]);
    await PayoutEscrowService.logFollowUp(
      p.claimId,
      p.id,
      { traceRequested: true, nextFollowUpOn: '2026-12-23', owner: 'Trixie' },
      actor()
    );
    t = await adminTransfer(p.claimId);
    expect(t.investigation).toMatchObject({
      owner: 'Trixie',
      nextFollowUpOn: '2026-12-23',
    });
    expect(t.investigation?.entries[0].action).toBe('Trace requested');
    // v1.6 H01: the payouts overview shows the investigation.
    const row = async () =>
      (await PayoutOverviewService.list(today)).rows.find(
        (r) => r.releaseId === p.id
      );
    expect(await row()).toMatchObject({
      status: 'not_received',
      statusLabel: 'Under investigation',
      reason: 'Trace requested',
      method: 'SEPA',
      owner: 'Trixie',
      nextFollowUpOn: '2026-12-23',
      summary: 'ready',
      parts: { sent: 1, total: 1 },
    });

    // Proof of payment, published during the investigation: one e-mail.
    await PayoutEscrowService.publishConfirmation(p.claimId, p.id, id, actor());
    await PayoutEmailService.run(p.claimId);
    expect(mails[0].text).toContain(
      'You can show the document to your bank to help them locate the transfer.'
    );
    expect(subjects()).toEqual(['Your proof of payment is available']);
    const proofs = (await state(p.userId)).confirmations;
    expect(proofs).toMatchObject([{ part: 1, proof: true }]);
    expect(
      await PayoutEscrowService.clientReceiptUrl(p.userId, p.id, 1, 'proof')
    ).toBeTruthy();
    // Proof alone never closes the case.
    expect((await state(p.userId)).receiptStatus).toBe('not_received');

    await PayoutEscrowService.clientReceipt(p.userId, p.id, 'confirmed');
    expect(subjects()).toEqual([
      'Thank you for trusting Germany Pension Refund',
    ]);
    t = await adminTransfer(p.claimId);
    expect(t.investigation).toMatchObject({ open: false });
    expect(t.investigation?.entries[0].action).toBe(
      'Receipt confirmed in the account'
    );
    expect(await openTasks(p.claimId)).toEqual([]);
    expect(await row()).toMatchObject({
      status: 'received',
      nextAction: 'Done',
      alerts: [],
    });
  });

  it('two parts: status after the first, one notice after both', async () => {
    today = '2026-12-07';
    const p = await signed({ client: 78_000, route: 'C' });
    await PayoutEmailService.run(p.claimId);
    subjects();
    await PayoutQueueService.splitLine({
      firmId,
      lineId: p.lineId,
      actorId: staffId,
    });
    const lines = await db
      .select()
      .from(payoutLines)
      .where(eq(payoutLines.payoutReleaseId, p.id))
      .orderBy(payoutLines.part);
    await pay(lines[0].id, '2026-12-07');
    expect(subjects()).toEqual([]);
    await PayoutEscrowService.setExpectedArrival(
      p.claimId,
      p.id,
      '2026-12-09',
      actor()
    );
    let s = await state(p.userId);
    expect(s.stage).toBe('part_sent');
    expect(s.expectedArrival).toBe('2026-12-09');
    expect(s.amountSent! + Number(lines[1].amount)).toBe(78_000);

    const add = (i: number, date: string) =>
      PayoutEscrowService.addConfirmation(
        p.claimId,
        p.id,
        {
          part: i + 1,
          amount: Number(lines[i].amount),
          currency: 'EUR',
          reference: `SWIFT-${tag}-${i}`,
          transferDate: date,
          rate: null,
          chargesEur: 25,
          file: file(`swift ${tag} ${i}`),
        },
        actor()
      );
    await PayoutEscrowService.publishConfirmation(
      p.claimId,
      p.id,
      await add(0, '2026-12-07'),
      actor()
    );
    expect(subjects()).toEqual([]);

    today = '2026-12-08';
    await pay(lines[1].id, today);
    // One summary and one e-mail, after the final part only.
    expect(mails[0].text).toContain(
      'We sent your refund in two transfers. The final transfer was sent on 8 December 2026.'
    );
    expect(subjects()).toEqual(['Your refund is on its way']);
    s = await state(p.userId);
    expect(s.stage).toBe('sent');
    expect(s.expectedArrival).toBeNull();
    expect(s.summary).toBe('payment');
    expect(s.confirmed).toBe(true);

    // The bank returns the second part: the client sees it is checked.
    await PayoutQueueService.correctLine({
      firmId,
      lineId: lines[1].id,
      paidOn: null,
      reason: 'Returned by the bank',
      actorId: staffId,
    });
    s = await state(p.userId);
    expect(s).toMatchObject({
      stage: 'part_sent',
      receiptStatus: 'not_received',
      summary: null,
      confirmed: false,
    });
    expect(
      (await adminTransfer(p.claimId)).summaries?.map((x) => x.status)
    ).toEqual(['withdrawn']);
    expect(await openTasks(p.claimId)).toEqual([
      'payment_not_received',
      'payment_returned',
    ]);
    expect(subjects()).toEqual([]);
    today = '2026-12-10';
    await resendReturned(p.claimId, p.id, actor());
    await pay(lines[1].id, today);
    s = await state(p.userId);
    expect(s.receiptStatus).toBeNull();
    expect(s.summary).toBe('payment');
    expect(
      (await adminTransfer(p.claimId)).summaries?.map((x) => [
        x.version,
        x.status,
      ])
    ).toEqual([
      [2, 'ready'],
      [1, 'withdrawn'],
    ]);
    expect(subjects()).toEqual(['Your refund is on its way']);
  });
});

describe('managed conversion', () => {
  it('funding is not dispatch; the evidence must match amount and rate', async () => {
    today = '2026-12-07';
    const p = await signed({ client: 3835.62, route: 'B' });
    await PayoutEmailService.run(p.claimId);
    subjects();
    await expect(
      PayoutEscrowService.clientReceipt(p.userId, p.id, 'confirmed')
    ).rejects.toThrow(/not been sent/);
    await pay(p.lineId, today);
    expect(subjects()).toEqual([]);
    expect((await state(p.userId)).stage).toBe('funding');
    expect(await openTasks(p.claimId)).toEqual(['transfer_record_incomplete']);
    // The day 8 and day 10 checks go on after the funding.
    today = '2026-12-16';
    await PayoutEmailService.run(p.claimId);
    expect(await openTasks(p.claimId)).toContain('delay_update_due');

    await expect(
      PayoutEscrowService.recordOnwardTransfer(
        p.claimId,
        p.id,
        { transferDate: today },
        actor()
      )
    ).rejects.toThrow(/amount, the currency/);
    await PayoutEscrowService.recordOnwardTransfer(
      p.claimId,
      p.id,
      {
        amount: 374_356.51,
        currency: 'INR',
        transferDate: today,
        expectedArrival: '2026-12-18',
      },
      actor()
    );
    expect(mails[0].text).toContain('exchange and payment summary');
    expect(mails[0].text).toContain(
      'We expect the funds to reach your account by 18 December 2026.'
    );
    expect(subjects()).toEqual(['Your refund is on its way']);
    expect(await openTasks(p.claimId)).toEqual([]);
    expect((await state(p.userId)).summary).toBe('exchange_payment');

    const base = {
      amount: '374356.51',
      currency: 'INR',
      transferDate: today,
      rate: '97.6',
    };
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, p.id));
    const record = transferRecord(r, null, 1);
    expect(confirmationProblems(base, record)).toEqual([]);
    expect(confirmationProblems({ ...base, rate: '90.1' }, record)[0]).toMatch(
      /full amount was converted/
    );
    expect(confirmationProblems(base, record, 'file')[0]).toMatch(/same file/);

    const id = await PayoutEscrowService.addConfirmation(
      p.claimId,
      p.id,
      {
        part: 1,
        amount: 374_356.51,
        currency: 'INR',
        reference: `TM-${tag}`,
        transferDate: today,
        rate: 97.6,
        chargesEur: null,
        file: file(`tm ${tag}`),
      },
      actor()
    );
    await PayoutEscrowService.publishConfirmation(p.claimId, p.id, id, actor());
    // Published next to a saved summary, it is a proof of payment.
    expect(subjects()).toEqual(['Your proof of payment is available']);

    await PayoutEscrowService.onwardReturned(
      p.claimId,
      p.id,
      'Account closed',
      actor()
    );
    const s = await state(p.userId);
    expect(s).toMatchObject({
      stage: 'funding',
      receiptStatus: 'not_received',
      confirmations: [],
      summary: null,
    });
    expect(subjects()).toEqual([]);
    const log = await db
      .select()
      .from(payoutEmailLog)
      .where(
        and(
          eq(payoutEmailLog.claimId, p.claimId),
          like(payoutEmailLog.eventKey, 'E4%')
        )
      );
    expect(log.every((l) => l.eventKey.includes(':withdrawn:'))).toBe(true);
  });
});
