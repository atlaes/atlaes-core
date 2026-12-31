/**
 * Payment portal of the SummitFX operator (launch task 114) through its
 * routes, against PostgreSQL. All people, accounts and amounts are made up.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import app from '../../index';
import { moneyWorld } from '../../test/money';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutReleases, payoutSummaries } from '../../drizzle/schema/payout';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  summitfxAllocations,
  summitfxBookings,
  summitfxDispatches,
  summitfxOperators,
} from '../../drizzle/schema/summitfx';
import { AuthService } from '../../utils/auth';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { consumeMagicLinkToken } from '../../utils/link-tokens';
import { clearOpsSettingsCache, OpsSettingsService } from '../ops-settings';
import * as mail from '../email';
import * as send from '../payout-emails/send';
import { BankChangeService } from '../payout-flow/bank-change';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { PayoutOverviewService } from '../payout-flow/overview';
import { pendingTransferMateRows } from '../payout-flow/transfermate-sheet';
import { PayoutQueueService } from '../payout-queue';
import * as limits from '../payout-queue/config';

const w = moneyWorld();
const ACCOUNT = '000123456789';
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);
const mails: string[] = [];
let n = 0;

interface Person {
  id: string;
  email: string;
  token: string;
}
let op: Person;
let other: Person;

const token = (id: string, email: string, role: string, mfa = true) =>
  AuthService.generateTokens({
    userId: id,
    email,
    emailVerified: true,
    role,
    ...(mfa ? { mfa: Math.floor(Date.now() / 1000) } : {}),
  } as never).accessToken;

async function as(
  who: { token: string },
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any; text: string }> {
  const res = await app.request(`/api${path}`, {
    method,
    headers: {
      'x-forwarded-for': '203.0.113.79',
      Authorization: `Bearer ${who.token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}
const portal = (method: string, path: string, body?: unknown, who = op) =>
  as(who, method, `/summitfx${path}`, body);

async function invite(name: string): Promise<Person> {
  const email = `fx-${name}-${w.tag}@example.com`;
  const res = await w.call('manager', 'POST', '/admin/summitfx/operators', {
    email,
    firstName: 'Sam',
    lastName: name,
  });
  expect(res.status).toBe(200);
  const [u] = await db.select().from(users).where(eq(users.email, email));
  return { id: u.id, email, token: token(u.id, email, 'payment_operator') };
}

const forget = async (who: Person) => {
  await db.delete(auditLogs).where(eq(auditLogs.userId, who.id));
  await db.delete(profiles).where(eq(profiles.userId, who.id));
  await db.delete(users).where(eq(users.id, who.id));
};

const turn = async (value: object) => {
  await OpsSettingsService.set('summitfx_portal', value, {
    id: w.ids.manager,
  } as never);
  clearOpsSettingsCache();
};

/** A signed SummitFX payout of EUR 10,000 with its transfer lines. */
async function payout(
  over: Partial<typeof payoutReleases.$inferInsert> = {},
  parts?: number[]
) {
  n += 1;
  const c = await w.newCase();
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: c.id,
      amountReceivedEur: '12500.00',
      valueDate: day(-20),
      feeEur: '2500.00',
      feeCapped: true,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '2321.50',
      clientAmountEur: '10000.00',
      invoiceNumber: `FX-${w.tag}-${n}`,
      status: 'signed',
      signedAt: new Date(Date.now() - 18 * 86_400_000),
      matchedAt: new Date(),
      route: 'B',
      account: {
        accountHolder: `Holder ${w.tag}${n}`,
        bank: 'Sample Bank',
        country: 'IN',
        currency: 'INR',
        accountNumber: ACCOUNT,
      },
      ...over,
    })
    .returning();
  await PayoutQueueService.onReleased(r.id);
  if (parts) {
    const [line] = await lines(r.id);
    await db.delete(payoutLines).where(eq(payoutLines.payoutReleaseId, r.id));
    await db.insert(payoutLines).values(
      parts.map((amount, i) => ({
        ...line,
        id: undefined,
        kind: 'client' as const,
        amount: amount.toFixed(2),
        part: i + 1,
        parts: parts.length,
      }))
    );
  }
  return { id: r.id as string, claimId: c.id, name: c.name };
}
type P = Awaited<ReturnType<typeof payout>>;

const lines = (id: string) =>
  db
    .select()
    .from(payoutLines)
    .where(
      and(eq(payoutLines.payoutReleaseId, id), eq(payoutLines.kind, 'client'))
    )
    .orderBy(payoutLines.part);
const fund = async (p: P, paidOn = today, only?: number) => {
  for (const l of await lines(p.id))
    if (!only || l.part === only)
      await PayoutQueueService.markLinePaid({
        firmId: w.firmId(),
        lineId: l.id,
        paidOn,
        confirmOverrun: true,
        actorId: w.ids.manager,
      } as never);
};
const one = async (p: P, who = op) =>
  portal('GET', `/payouts/${p.id}`, undefined, who);
const setUp = (p: P, instructionVersion = 1) =>
  portal('POST', `/payouts/${p.id}/setup`, { instructionVersion });
const booking = async (p: P, over: object = {}) => ({
  instructionVersion: 1,
  bookedOn: today,
  receiptConfirmed: true,
  allocations: (await lines(p.id)).map((l) => ({
    lineId: l.id,
    amountEur: Number(l.amount),
  })),
  ...over,
});
const book = async (p: P, over: object = {}) =>
  portal('POST', `/payouts/${p.id}/booking`, await booking(p, over));
const sending = (over: object = {}) => ({
  instructionVersion: 1,
  attempt: 0,
  amountEur: 10_000,
  amount: 905_000.5,
  currency: 'INR',
  sentOn: today,
  expectedArrival: null,
  recipientConfirmed: true,
  ...over,
});
const dispatch = (p: P, over: object = {}, who = op) =>
  portal('POST', `/payouts/${p.id}/dispatch`, sending(over), who);
const ready = async (p: P) => {
  await setUp(p);
  await fund(p);
  expect((await book(p)).body).toMatchObject({ recorded: true });
};
const row = async (p: P) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, p.id)))[0];
const listed = async () =>
  (await portal('GET', '/payouts')).body.items.map((i: any) => i.releaseId);
const tasks = (p: P) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, p.claimId),
        eq(staffTasks.type, 'provider_details')
      )
    );

beforeAll(async () => {
  await w.start();
  vi.spyOn(limits, 'dailyTransferLimitEur').mockReturnValue(5_000_000);
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined);
  vi.spyOn(s3, 'getPresignedUrl').mockResolvedValue('https://files.test/x');
  vi.spyOn(send, 'sendRawPayoutEmail').mockImplementation(async (m) => {
    mails.push(m.subject);
    return true;
  });
  op = await invite('one');
  other = await invite('two');
  await turn({ enabled: true });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'summitfx_portal'));
  clearOpsSettingsCache();
  await w.stop();
  for (const who of [op, other]) await forget(who);
});

describe('who gets in', () => {
  it('needs the role, a current invitation and the second factor', async () => {
    const plain = { token: token(op.id, op.email, 'payment_operator', false) };
    expect((await as(plain, 'GET', '/summitfx/payouts')).body.code).toBe(
      'two_factor_required'
    );
    expect((await w.call('manager', 'GET', '/summitfx/payouts')).status).toBe(
      403
    );
    expect((await portal('GET', '/me')).body).toMatchObject({
      enabled: true,
      historyDays: 30,
    });
  });

  it('opens nothing else of the platform', async () => {
    const p = await payout();
    for (const path of [
      '/admin/payouts',
      `/admin/summitfx/claims/${p.claimId}`,
      `/claims/${p.claimId}`,
      '/claims',
      '/account/case',
      '/law-firm/me',
    ])
      expect((await as(op, 'GET', path)).status, path).toBe(403);
    expect((await as(op, 'GET', '/auth/me')).status).toBe(200);
  });

  it('only a manager invites, and never staff or a client', async () => {
    const body = {
      email: `fx-x-${w.tag}@example.com`,
      firstName: 'A',
      lastName: 'B',
    };
    const path = '/admin/summitfx/operators';
    expect((await w.call('case_manager', 'POST', path, body)).status).toBe(403);
    expect((await w.call('caller', 'GET', path)).status).toBe(403);
    const c = await w.newCase();
    const [client] = await db
      .select()
      .from(users)
      .where(eq(users.id, c.userId));
    for (const email of [client.email, `money-manager-${w.tag}@example.com`])
      expect(
        (await w.call('manager', 'POST', path, { ...body, email })).status
      ).toBe(409);
  });

  it('a removal ends the session and the links at once', async () => {
    const gone = await invite('gone');
    expect((await portal('GET', '/me', undefined, gone)).status).toBe(200);
    const list = await w.call('manager', 'GET', '/admin/summitfx/operators');
    const id = list.body.data.operators.find(
      (o: any) => o.email === gone.email
    ).id;
    const link = AuthService.generateMagicLinkToken(gone.email);
    await w.call('manager', 'DELETE', `/admin/summitfx/operators/${id}`);
    expect((await portal('GET', '/me', undefined, gone)).status).toBe(401);
    await expect(consumeMagicLinkToken(link)).rejects.toThrow(/Invalid/);
    // Even with a session of another age: the invitation decides.
    await db
      .update(users)
      .set({ role: 'payment_operator', sessionsRevokedAt: null })
      .where(eq(users.id, gone.id));
    expect((await portal('GET', '/me', undefined, gone)).status).toBe(403);
    await forget(gone);
  });

  it('mails the invitation to the operator only', async () => {
    const spy = vi.spyOn(mail, 'sendPaymentPortalEmail');
    const p = await invite('mail');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual([
      p.email,
      { magicLinkUrl: expect.stringContaining('summitfx'), invitation: true },
    ]);
    spy.mockRestore();
    await forget(p);
  });
});

describe('the portal switched off', () => {
  it('shows nothing, and staff record the dispatch as before', async () => {
    const p = await payout();
    await fund(p);
    const record = () =>
      PayoutEscrowService.recordOnwardTransfer(
        p.claimId,
        p.id,
        { amount: 905_000, currency: 'INR', transferDate: today },
        { id: w.ids.case_manager }
      );
    // On: the portal is the only source.
    await expect(record()).rejects.toMatchObject({ code: 'portal_only' });
    expect((await pendingTransferMateRows()).length).toBe(0);
    await turn({ enabled: false });
    try {
      expect((await portal('GET', '/payouts')).body.code).toBe('portal_off');
      expect((await dispatch(p)).body.code).toBe('portal_off');
      expect((await portal('GET', '/me')).body.enabled).toBe(false);
      expect((await pendingTransferMateRows()).length).toBeGreaterThan(0);
      await record();
      expect((await row(p)).onwardTransferDate).toBe(today);
    } finally {
      await turn({ enabled: true });
    }
  });
});

describe('setup, booking and dispatch', () => {
  it('setup first or funding first; nobody hears of the booking', async () => {
    const first = await payout();
    expect((await one(first)).body.item.queues).toEqual(['setup']);
    expect((await setUp(first)).body).toMatchObject({ recorded: true });
    expect((await setUp(first)).body).toMatchObject({ recorded: false });
    expect((await one(first)).body.item.queues).toEqual([]);
    expect((await book(first)).body.error).toMatch(/funding is not complete/);
    await fund(first);
    expect((await one(first)).body.item.queues).toEqual(['booking']);

    const second = await payout();
    await fund(second);
    expect((await one(second)).body.item.queues).toEqual(['setup', 'booking']);
    expect((await book(second)).body.error).toMatch(/set up first/);
    await setUp(second);

    mails.length = 0;
    for (const p of [first, second]) {
      expect((await book(p)).body).toMatchObject({ recorded: true });
      expect((await one(p)).body.item).toMatchObject({
        queues: ['dispatch'],
        bookedOn: today,
        steps: ['dispatch'],
      });
      expect((await row(p)).onwardTransferDate).toBeNull();
    }
    expect(mails).toEqual([]);
  });

  it('two funding parts: every one, in full, once', async () => {
    const p = await payout({}, [6_000, 4_000]);
    const foreign = await payout();
    await fund(foreign);
    await setUp(p);
    await fund(p, today, 1);
    expect((await one(p)).body.item).toMatchObject({
      queues: ['booking'],
      funding: {
        receivedEur: 6_000,
        remainingEur: 4_000,
        completedOn: null,
      },
    });
    expect((await book(p)).status).toBe(409);
    await fund(p, today, 2);
    const all = (await booking(p)).allocations;
    const [strange] = await lines(foreign.id);
    for (const allocations of [
      [all[0]],
      [all[0], all[0]],
      [all[0], { ...all[1], amountEur: 3_999.99 }],
      [all[0], { lineId: strange.id, amountEur: 4_000 }],
      [...all, { lineId: strange.id, amountEur: 10_000 }],
    ])
      expect((await book(p, { allocations })).body.code).toBe(
        'booking_refused'
      );
    expect((await book(p, { bookedOn: day(-1) })).status).toBe(409);
    expect((await book(p, { bookedOn: day(2) })).status).toBe(409);
    expect((await book(p, { receiptConfirmed: false })).status).toBe(400);

    const both = await Promise.all([book(p), book(p)]);
    expect(both.map((r) => r.body.recorded).sort()).toEqual([false, true]);
    expect(
      await db
        .select()
        .from(summitfxBookings)
        .where(eq(summitfxBookings.releaseId, p.id))
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(summitfxAllocations)
        .where(
          inArray(
            summitfxAllocations.payoutLineId,
            all.map((a) => a.lineId)
          )
        )
    ).toHaveLength(2);
  });

  it('the database itself refuses a transfer used twice', async () => {
    const p = await payout();
    await ready(p);
    const q = await payout();
    const [b] = await db
      .insert(summitfxBookings)
      .values({
        claimId: q.claimId,
        releaseId: q.id,
        instructionVersion: 1,
        bookedOn: today,
        totalEur: '10000.00',
      })
      .returning();
    const [line] = await lines(p.id);
    await expect(
      db.insert(summitfxAllocations).values({
        bookingId: b.id,
        payoutLineId: line.id,
        amount: '10000.00',
        paidOn: today,
      })
    ).rejects.toThrow();
  });

  it('a dispatch is recorded once, with one summary and one e-mail', async () => {
    const p = await payout();
    await setUp(p);
    await fund(p);
    expect((await dispatch(p)).body.error).toMatch(/Record the booking first/);
    await book(p);
    for (const over of [
      { amount: 0 },
      { amount: -5 },
      { amount: 1.234 },
      { recipientConfirmed: false },
      { sentOn: day(2) },
    ])
      expect((await dispatch(p, over)).status, JSON.stringify(over)).toBe(400);
    for (const over of [
      { amountEur: 9_999 },
      { currency: 'PHP' },
      { sentOn: day(-1) },
      { expectedArrival: day(-3) },
    ])
      expect((await dispatch(p, over)).status, JSON.stringify(over)).toBe(409);
    expect((await row(p)).onwardTransferDate).toBeNull();

    mails.length = 0;
    const sent = await Promise.all([dispatch(p), dispatch(p)]);
    expect(sent.map((r) => r.body.recorded).sort()).toEqual([false, true]);
    expect((await dispatch(p)).body).toMatchObject({ recorded: false });
    expect((await dispatch(p, { amount: 1 })).body.code).toBe(
      'already_dispatched'
    );
    expect((await dispatch(p, {}, other)).status).toBe(409);
    expect(await row(p)).toMatchObject({
      onwardAmount: '905000.50',
      onwardCurrency: 'INR',
      onwardTransferDate: today,
      onwardRecordedBy: op.id,
    });
    for (const [table, count] of [
      [summitfxDispatches, 1],
      [payoutSummaries, 1],
    ] as const)
      expect(
        await db
          .select({ id: table.id })
          .from(table)
          .where(eq(table.releaseId, p.id))
      ).toHaveLength(count);
    const log = await db
      .select({ key: payoutEmailLog.eventKey })
      .from(payoutEmailLog)
      .where(
        and(
          eq(payoutEmailLog.claimId, p.claimId),
          like(payoutEmailLog.eventKey, 'E4%')
        )
      );
    expect(log).toHaveLength(1);
    expect(mails.filter((s) => /on its way/.test(s))).toHaveLength(1);
  });

  it('a failed summary keeps the dispatch and is made up for', async () => {
    const p = await payout();
    await ready(p);
    vi.mocked(s3.uploadFile).mockRejectedValueOnce(new Error('storage down'));
    expect((await dispatch(p)).body).toMatchObject({ recorded: true });
    expect((await row(p)).onwardTransferDate).toBe(today);
    const summary = async () =>
      (
        await db
          .select()
          .from(payoutSummaries)
          .where(eq(payoutSummaries.releaseId, p.id))
      ).map((s) => s.status);
    expect(await summary()).toEqual(['failed']);
    expect((await dispatch(p)).body).toMatchObject({ recorded: false });
    expect(await summary()).toEqual(['ready']);
  });

  it('sent again after a return: a second dispatch, once', async () => {
    const p = await payout();
    await ready(p);
    await dispatch(p);
    // What services/payout-flow/returned-payments leaves behind.
    await db.insert(payoutReturns).values({
      claimId: p.claimId,
      releaseId: p.id,
      leg: 'onward',
      instructionVersion: 1,
      sentEur: '10000',
      source: 'staff',
      reason: 'Closed account',
      outcome: 'retry',
      closedAt: new Date(),
    } as never);
    await db
      .update(payoutReleases)
      .set({ onwardTransferDate: null, onwardAmount: null })
      .where(eq(payoutReleases.id, p.id));
    expect((await one(p)).body.item).toMatchObject({
      sendAgain: true,
      attempt: 1,
      queues: ['dispatch'],
    });
    // A late repeat of the first request does not count for the second.
    expect((await dispatch(p)).body).toMatchObject({ recorded: false });
    expect((await row(p)).onwardTransferDate).toBeNull();
    expect((await dispatch(p, { attempt: 1 })).body).toMatchObject({
      recorded: true,
    });
    expect((await dispatch(p, { attempt: 1 })).body).toMatchObject({
      recorded: false,
    });
  });
});

describe('what the operator sees', () => {
  it('only cleared SummitFX payouts, with the ending of the account', async () => {
    const p = await payout();
    const hidden = [
      await payout({ route: 'A' }),
      await payout({ status: 'open', signedAt: null }),
      await payout({ heldAt: new Date() }),
      await payout({ assignmentStoppedAt: new Date() }),
      await payout({
        reviewRequired: true,
        reviewReasons: [{ kind: 'holder_not_client' }] as never,
      }),
    ];
    const ids = await listed();
    expect(ids).toContain(p.id);
    for (const h of hidden) {
      expect(ids).not.toContain(h.id);
      expect((await one(h)).status).toBe(404);
      expect(
        (
          await portal('POST', `/payouts/${h.id}/recipient`, {
            instructionVersion: 1,
          })
        ).status
      ).toBe(404);
      expect((await setUp(h)).status).toBe(404);
    }
    const page = await one(p);
    expect(page.text).toContain('6789');
    for (const secret of [
      ACCOUNT,
      p.claimId,
      '12500',
      '2500',
      '178.5',
      'FX-',
    ])
      expect(page.text, secret).not.toContain(secret);
  });

  it('an approved third party is marked as one', async () => {
    const p = await payout({
      reviewRequired: true,
      reviewReasons: [{ kind: 'holder_not_client' }] as never,
      reviewClearedAt: new Date(),
    });
    expect((await one(p)).body.item.thirdParty).toBe(true);
  });

  it('full details on request, logged without them', async () => {
    const p = await payout();
    const path = `/payouts/${p.id}/recipient`;
    const all = await portal('POST', path, { instructionVersion: 1 });
    const number = all.body.rows.find((r: any) => r.value === ACCOUNT);
    expect(number).toBeTruthy();
    expect(all.body.rows.map((r: any) => r.label)).not.toContain(
      'Date of birth'
    );
    expect(
      (
        await portal('POST', path, {
          instructionVersion: 1,
          field: number.label,
        })
      ).body.rows
    ).toEqual([number]);
    expect((await row(p)).providerListedAt).not.toBeNull();
    await portal('GET', `/payouts?q=Holder`);
    const logged = JSON.stringify(
      await db.select().from(auditLogs).where(eq(auditLogs.userId, op.id))
    );
    expect(logged).toContain('summitfx_recipient_shown');
    expect(logged).toContain('summitfx_recipient_copied');
    expect(logged).not.toContain(ACCOUNT);
    expect(logged).not.toContain('Holder');
  });

  it('a changed recipient: the old instruction cannot be carried out', async () => {
    const p = await payout({}, [6_000, 4_000]);
    await setUp(p);
    await fund(p, today, 1);
    await BankChangeService.request(
      p.claimId,
      p.id,
      { reason: 'New account', execution: 'not_sent' } as never,
      { id: w.ids.manager }
    );
    expect((await one(p)).status).toBe(404);
    expect(await listed()).not.toContain(p.id);
    const list = await portal('GET', '/payouts');
    expect(list.body.stopped).toContain(p.id.slice(0, 8));
    // Signed again with another account.
    await db
      .update(payoutReleases)
      .set({ heldAt: null, instructionVersion: 2 })
      .where(eq(payoutReleases.id, p.id));
    await fund(p, today, 2).catch(() => undefined);
    for (const res of [
      await setUp(p, 1),
      await book(p),
      await dispatch(p),
      await portal('POST', `/payouts/${p.id}/recipient`, {
        instructionVersion: 1,
      }),
    ])
      expect(res.status).toBe(409);
    expect((await one(p)).body.item).toMatchObject({
      recipientChanged: true,
      setUpOn: null,
    });
  });

  it('a funding transfer taken back undoes the booking', async () => {
    const p = await payout();
    await ready(p);
    const [line] = await lines(p.id);
    await db
      .update(payoutLines)
      .set({ paidAt: new Date(Date.now() + 1000) })
      .where(eq(payoutLines.id, line.id));
    expect((await one(p)).body.item).toMatchObject({
      queues: ['booking'],
      bookedOn: null,
    });
    expect((await dispatch(p)).status).toBe(409);
    expect((await book(p)).body).toMatchObject({ recorded: true });
    expect((await dispatch(p)).body).toMatchObject({ recorded: true });
  });
});

describe('history', () => {
  it('masked at once, own payments only, gone after the interval', async () => {
    const p = await payout();
    await ready(p);
    await dispatch(p);
    expect(await listed()).not.toContain(p.id);
    expect(
      (
        await portal('POST', `/payouts/${p.id}/recipient`, {
          instructionVersion: 1,
        })
      ).status
    ).toBe(404);
    const page = await one(p);
    expect(page.body.sent).toMatchObject({
      amount: 905_000.5,
      currency: 'INR',
      sentOn: today,
    });
    expect(page.text).not.toContain(ACCOUNT);
    const history = async (who = op, q = '') =>
      (await portal('GET', `/history${q}`, undefined, who)).body.items.map(
        (i: any) => i.releaseId
      );
    expect(await history()).toContain(p.id);
    expect(await history(op, `?q=${p.id.slice(0, 8)}`)).toEqual([p.id]);
    expect(await history(other)).not.toContain(p.id);
    expect((await one(p, other)).status).toBe(404);

    const sentOn = (offset: number) =>
      db
        .update(summitfxDispatches)
        .set({ sentOn: day(offset) })
        .where(eq(summitfxDispatches.releaseId, p.id));
    await sentOn(-30);
    expect(await history()).toContain(p.id);
    await sentOn(-31);
    expect(await history()).not.toContain(p.id);
    expect(await history(op, `?q=${p.id.slice(0, 8)}`)).toEqual([]);
    expect((await one(p)).status).toBe(404);
    // Its own setting, apart from the dispatch delay.
    await turn({ enabled: true, historyDays: 40 });
    expect(await history()).toContain(p.id);
    await turn({ enabled: true });
  });
});

describe('details needed', () => {
  it('stops the payout, opens one task, and goes on after the answer', async () => {
    const p = await payout();
    await ready(p);
    const ask = () =>
      portal('POST', `/payouts/${p.id}/question`, {
        instructionVersion: 1,
        message: 'Which branch? Is it DE89 3704 0044 0532 0130 00?',
      });
    expect((await ask()).body).toMatchObject({ recorded: true });
    expect((await ask()).body).toMatchObject({ recorded: false });
    expect((await dispatch(p)).body.code).toBe('details_needed');
    const [task, ...more] = await tasks(p);
    expect(more).toEqual([]);
    expect(task.status).toBe('open');
    expect(JSON.stringify(task)).not.toContain('0532');
    const overview = await PayoutOverviewService.list(undefined, p.claimId);
    expect(overview.rows[0].alerts).toContain('SummitFX: details needed');

    const progress = await w.call(
      'case_manager',
      'GET',
      `/admin/summitfx/claims/${p.claimId}`
    );
    const q = progress.body.data.releases[0].question;
    expect(q.message).toContain('Which branch?');
    const answer = (who: 'case_manager' | 'caller') =>
      w.call(
        who,
        'POST',
        `/admin/summitfx/claims/${p.claimId}/questions/${q.id}/answer`,
        { answer: 'The main branch' }
      );
    expect((await answer('caller')).status).toBe(403);
    expect((await answer('case_manager')).body.data.answered).toBe(true);
    expect((await answer('case_manager')).body.data.answered).toBe(false);
    expect((await tasks(p))[0].status).not.toBe('open');
    expect((await one(p)).body.item).toMatchObject({
      question: null,
      answers: [{ answer: 'The main branch' }],
    });
    expect((await dispatch(p)).body).toMatchObject({ recorded: true });
  });
});

describe('customer service', () => {
  it('one line for a late dispatch, with the step it waits for', async () => {
    const p = await payout();
    await fund(p, day(-14));
    const alerts = async () =>
      (
        await PayoutOverviewService.list(undefined, p.claimId)
      ).rows[0].alerts.filter((a) => a.startsWith('SummitFX'));
    expect(await alerts()).toEqual([
      expect.stringMatching(/no dispatch for \d+ working days \(recipient not/),
    ]);
    await setUp(p);
    expect(await alerts()).toEqual([
      expect.stringContaining('(payment not booked)'),
    ]);
    await book(p);
    expect(await alerts()).toEqual([
      expect.stringContaining('(dispatch not confirmed)'),
    ]);
    await dispatch(p);
    expect(await alerts()).toEqual([]);
  });

  it('a manager takes a wrong booking back', async () => {
    const p = await payout();
    await ready(p);
    const path = `/admin/summitfx/claims/${p.claimId}/releases/${p.id}/booking/void`;
    const body = { reason: 'Wrong date' };
    expect((await w.call('case_manager', 'POST', path, body)).status).toBe(403);
    expect((await w.call('manager', 'POST', path, {})).status).toBe(400);
    expect(
      (await w.call('manager', 'POST', path, body)).body.data.changed
    ).toBe(true);
    expect((await dispatch(p)).status).toBe(409);
    expect((await book(p)).body).toMatchObject({ recorded: true });
    await dispatch(p);
    expect((await w.call('manager', 'POST', path, body)).status).toBe(409);
  });

  it('every operator row is one account', async () => {
    await invite('one');
    expect(
      await db
        .select()
        .from(summitfxOperators)
        .where(eq(summitfxOperators.userId, op.id))
    ).toHaveLength(1);
  });
});
