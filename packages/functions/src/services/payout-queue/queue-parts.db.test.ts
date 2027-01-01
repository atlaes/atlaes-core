/**
 * Payout queue with large payouts (spec v1.5, part C): order by signature,
 * two parts under one instruction, the daily limit, corrections, other
 * debits and the priority request. Real PostgreSQL, own law firm.
 */
import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { lawFirmDebits, payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { resendReturned } from '../../test/payout';
import { clearPayoutAccountCache } from '../payout-accounts';
import { OpsSettingsService } from '../ops-settings';
import * as deadlines from '../payout-flow/deadlines';
import { PayoutQueueError, PayoutQueueService } from '.';
import { pendingTransferMateRows } from '../payout-flow/transfermate-sheet';

const tag = Math.random().toString(36).slice(2, 8);
const THU = '2026-12-17';
const FRI = '2026-12-18';
const MON = '2026-12-21';
const TUE = '2026-12-22';
let today = FRI;
let firmId = '';
let userId = '';
let staffId = '';
const claimIds: string[] = [];

async function release(input: {
  name: string;
  client: number;
  signedAt: string;
  route?: 'A' | 'B';
}) {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId,
      firstName: input.name,
      lastName: tag,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(claim.id);
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: claim.id,
      amountReceivedEur: (input.client + 2500).toFixed(2),
      valueDate: '2026-12-01',
      feeEur: '2500.00',
      feeCapped: true,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '2321.50',
      clientAmountEur: input.client.toFixed(2),
      invoiceNumber: `RE-${input.name}`,
      status: 'signed',
      signedAt: new Date(input.signedAt),
      route: input.route ?? 'A',
      account: {
        accountHolder: input.name,
        bank: 'Test Bank',
        country: 'DE',
        currency: 'EUR',
        iban: 'DE89370400440532013000',
      },
    })
    .returning();
  return { claimId: claim.id, releaseId: r.id };
}

const queue = () => PayoutQueueService.listQueue(firmId);
const pay = (lineId: string, paidOn = today, confirmOverrun = false) =>
  PayoutQueueService.markLinePaid({
    firmId,
    lineId,
    paidOn,
    confirmOverrun,
    actorId: staffId,
  });

let big: { claimId: string; releaseId: string };
let small: { claimId: string; releaseId: string };

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  const berlin = deadlines.todayBerlin;
  vi.spyOn(deadlines, 'todayBerlin').mockImplementation((at) =>
    at ? berlin(at) : today
  );
  vi.spyOn(OpsSettingsService, 'closures').mockResolvedValue(new Set());
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, contactEmail: `f-${tag}@example.com` })
    .returning();
  firmId = firm.id;
  const [client] = await db
    .insert(users)
    .values({ email: `qp-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [staff] = await db
    .insert(users)
    .values({ email: `qp-staff-${tag}@example.com`, emailVerified: true })
    .returning();
  userId = client.id;
  staffId = staff.id;
  // Created in the reverse order of the signatures.
  small = await release({
    name: 'Later',
    client: 9_950,
    signedAt: '2026-12-03T13:40:00Z',
  });
  big = await release({
    name: 'Earlier',
    client: 78_000,
    signedAt: '2026-12-01T09:12:00Z',
  });
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (claimIds.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  await db.delete(lawFirmDebits).where(eq(lawFirmDebits.lawFirmId, firmId));
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('payout queue: order, limit and split transfers', () => {
  it('lists the oldest signature first, client line before ATLAES', async () => {
    const v = await queue();
    expect(v.cases.map((c) => c.releaseId)).toEqual([
      big.releaseId,
      small.releaseId,
    ]);
    const [client, atlaes] = v.cases[0].lines;
    expect([client.kind, atlaes.kind]).toEqual(['client', 'atlaes']);
    expect(client.proposal).toEqual([
      { amount: 50_000, date: FRI },
      { amount: 28_000, date: MON },
    ]);
    expect(v).toMatchObject({ remainingTodayEur: 50_000, paidTodayEur: 0 });
  });

  it('counts other debits once and lets them be removed', async () => {
    await PayoutQueueService.addDebit({
      firmId,
      paidOn: FRI,
      amount: 7_500,
      note: 'Court fee',
      actorId: staffId,
    });
    const v = await queue();
    expect(v).toMatchObject({
      paidTodayEur: 7_500,
      otherDebitsTodayEur: 7_500,
      remainingTodayEur: 42_500,
    });
    expect(v.cases[0].lines[0].proposal?.[0]).toEqual({
      amount: 42_500,
      date: FRI,
    });
    await PayoutQueueService.removeDebit({
      firmId,
      id: v.debits[0].id,
      actorId: staffId,
    });
    expect((await queue()).remainingTodayEur).toBe(50_000);
  });

  it('refuses the whole amount and a split of an ordinary transfer', async () => {
    const v = await queue();
    await expect(pay(v.cases[0].lines[0].id)).rejects.toThrow(
      /separate transfers/
    );
    await expect(
      PayoutQueueService.splitLine({
        firmId,
        lineId: v.cases[1].lines[0].id,
        parts: [
          { amount: 5_000, date: FRI },
          { amount: 4_950, date: MON },
        ],
        actorId: staffId,
      })
    ).rejects.toBeInstanceOf(PayoutQueueError);
  });

  it('replaces the payment with two parts under the same instruction', async () => {
    const line = (await queue()).cases[0].lines[0];
    await PayoutQueueService.splitLine({
      firmId,
      lineId: line.id,
      parts: line.proposal!,
      actorId: staffId,
    });
    const c = (await queue()).cases[0];
    expect(
      c.lines.map((l) => [l.kind, l.part, l.parts, l.amount, l.forecast?.date])
    ).toEqual([
      ['client', 1, 2, 50_000, FRI],
      ['client', 2, 2, 28_000, MON],
      ['atlaes', 1, 1, 2_321.5, MON],
    ]);
    // The original line became part 1: nothing over 78,000 is payable.
    expect(c.lines[0].id).toBe(line.id);
    expect(c.lines[0].reference).toBe(`Beitragserstattung Earlier ${tag} 1/2`);
    expect(c.lines[1].reference).toBe(`Beitragserstattung Earlier ${tag} 2/2`);
  });

  it('records only the amount the firm had on screen', async () => {
    const [p1] = (await queue()).cases[0].lines;
    const record = (amount: number, parts: number) =>
      PayoutQueueService.markLinePaid({
        firmId,
        lineId: p1.id,
        paidOn: today,
        seen: { amount, part: 1, parts },
        actorId: staffId,
      });
    await expect(record(40_000, 2)).rejects.toThrow(/has changed/);
    await expect(record(50_000, 3)).rejects.toThrow(/has changed/);
    expect((await queue()).cases[0].lines[0].status).toBe('open');
  });

  it('keeps the case open after part 1 and pays each part once', async () => {
    const [p1, p2] = (await queue()).cases[0].lines;
    await expect(pay(p2.id)).rejects.toThrow(/earlier part/);
    await pay(p1.id);
    await pay(p1.id); // repeated click
    const v = await queue();
    expect(v.paidTodayEur).toBe(50_000);
    expect(v.remainingTodayEur).toBe(0);
    expect(v.cases[0]).toMatchObject({
      releaseId: big.releaseId,
      clientAmount: 78_000,
      clientSent: 50_000,
    });
    // Too late to split again.
    await expect(
      PayoutQueueService.splitLine({
        firmId,
        lineId: p1.id,
        parts: [
          { amount: 40_000, date: MON },
          { amount: 38_000, date: TUE },
        ],
        actorId: staffId,
      })
    ).rejects.toThrow(/already been sent/);
  });

  it('refuses a transfer that takes the day over the limit', async () => {
    const [, p2] = (await queue()).cases[0].lines;
    await expect(pay(p2.id, FRI)).rejects.toMatchObject({ code: 'over_limit' });
  });

  it('keeps the unpaid part first on the next day and completes', async () => {
    today = MON;
    const v = await queue();
    expect(v.cases[0].releaseId).toBe(big.releaseId);
    expect(v.remainingTodayEur).toBe(50_000);
    const [, p2, atlaes] = v.cases[0].lines;
    expect(p2.forecast).toEqual({ date: MON, leftAfter: 22_000 });
    expect(atlaes.forecast).toEqual({ date: MON, leftAfter: 19_678.5 });
    await pay(p2.id);
    const { caseClosed } = await pay(atlaes.id);
    expect(caseClosed).toBe(true);
  });

  it('moves a backdated correction to its actual day', async () => {
    const [line] = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.payoutReleaseId, big.releaseId),
          eq(payoutLines.kind, 'atlaes')
        )
      );
    await expect(
      PayoutQueueService.correctLine({
        firmId,
        lineId: line.id,
        paidOn: FRI,
        reason: ' ',
        actorId: staffId,
      })
    ).rejects.toThrow(/reason/);
    const moveTo = (paidOn: string) =>
      PayoutQueueService.correctLine({
        firmId,
        lineId: line.id,
        paidOn,
        reason: 'Sent earlier',
        actorId: staffId,
      });
    // Friday is full: no way around the limit through a correction.
    await expect(moveTo(FRI)).rejects.toMatchObject({ code: 'over_limit' });
    expect((await queue()).paidTodayEur).toBe(30_321.5);
    await moveTo(THU);
    const v = await queue();
    expect(v.paidTodayEur).toBe(28_000);
    expect(v.overruns).toEqual([]);
  });

  it('shows a day that another debit took over the limit', async () => {
    const id = randomUUID();
    await PayoutQueueService.addDebit({
      id,
      firmId,
      paidOn: FRI,
      amount: 100,
      note: null,
      actorId: staffId,
    });
    expect((await queue()).overruns).toEqual([{ date: FRI, totalEur: 50_100 }]);
    await PayoutQueueService.removeDebit({ firmId, id, actorId: staffId });
  });

  it('reopens a returned transfer and tells ATLAES', async () => {
    const lines = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.payoutReleaseId, big.releaseId),
          eq(payoutLines.kind, 'client')
        )
      )
      .orderBy(payoutLines.part);
    const correct = (lineId: string) =>
      PayoutQueueService.correctLine({
        firmId,
        lineId,
        paidOn: null,
        reason: 'Returned by the bank.',
        actorId: staffId,
      });
    await expect(correct(lines[0].id)).rejects.toThrow(/later part/);
    await correct(lines[1].id);
    const c = (await queue()).cases.find((x) => x.releaseId === big.releaseId)!;
    expect(c.clientSent).toBe(50_000);
    const tasks = await db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, big.claimId),
          eq(payoutTasks.kind, 'payment_returned')
        )
      );
    expect(tasks).toHaveLength(1);
    expect(tasks[0].urgent).toBe(true);
    // Not again before a manager has decided (handover ch. 09).
    expect(c.onHold).toBe(true);
    await resendReturned(big.claimId, big.releaseId, { id: staffId });
    await pay(lines[1].id);
  });

  it('priority request: queued first, ends with the payment', async () => {
    const other = await release({
      name: 'Third',
      client: 1_000,
      signedAt: '2026-12-04T10:00:00Z',
    });
    await PayoutQueueService.setPriority(
      other.releaseId,
      'Client in hospital',
      staffId
    );
    const v = await queue();
    // v1.6 §5: priority first, then the signature time.
    expect(v.cases.map((c) => [c.releaseId, c.priority])).toEqual([
      [other.releaseId, true],
      [small.releaseId, false],
    ]);
    // The reason stays with ATLAES.
    expect(JSON.stringify(v)).not.toContain('hospital');
    await pay(v.cases[0].lines[0].id);
    const [r] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, other.releaseId));
    expect(r.priorityRequestedAt).toBeNull();
    const log = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, other.claimId));
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        'payout_priority_requested',
        'payout_priority_cleared',
      ])
    );
    await expect(
      PayoutQueueService.setPriority(other.releaseId, 'again', staffId)
    ).rejects.toThrow(/already been sent/);
  });

  it('more than two days needs the ATLAES plan', async () => {
    const huge = await release({
      name: 'Huge',
      client: 120_000,
      signedAt: '2026-12-05T10:00:00Z',
    });
    const line = (await queue()).cases.find(
      (c) => c.releaseId === huge.releaseId
    )!.lines[0];
    expect(line).toMatchObject({
      needsPlan: true,
      forecast: null,
      proposal: null,
    });
    await expect(
      PayoutQueueService.splitLine({
        firmId,
        lineId: line.id,
        parts: [
          { amount: 60_000, date: MON },
          { amount: 60_000, date: TUE },
        ],
        actorId: staffId,
      })
    ).rejects.toThrow(/ATLAES/);
    const parts = await PayoutQueueService.splitLine({
      releaseId: huge.releaseId,
      staff: true,
      actorId: staffId,
    });
    expect(parts.map((l) => Number(l.amount))).toEqual([
      50_000, 50_000, 20_000,
    ]);
  });

  it('funding in two parts stays one conversion for TransferMate', async () => {
    const fx = await release({
      name: `Fx${tag}`,
      client: 60_000,
      signedAt: '2026-12-06T10:00:00Z',
      route: 'B',
    });
    await queue();
    await PayoutQueueService.splitLine({
      releaseId: fx.releaseId,
      staff: true,
      actorId: staffId,
    });
    const rows = (await pendingTransferMateRows()).filter((r) =>
      r.some((cell) => cell.includes(`Fx${tag}`))
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].join('|')).toContain('60000');
    const refs = await db
      .select({ reference: payoutLines.reference })
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.payoutReleaseId, fx.releaseId),
          eq(payoutLines.kind, 'client')
        )
      );
    // The provider's reference is not touched.
    expect(new Set(refs.map((x) => x.reference)).size).toBe(1);
  });
});
