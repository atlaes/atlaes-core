/**
 * Payment portal of the SummitFX operator (launch task 114) through its
 * routes, against PostgreSQL. All people, accounts and amounts are made up.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import app from '../../index';
import { moneyWorld } from '../../test/money';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutReleases, payoutSummaries } from '../../drizzle/schema/payout';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import {
  auditLogs,
  lawFirmMembers,
  profiles,
  users,
} from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { userTotp } from '../../drizzle/schema/two-factor';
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
import { ClosedCasesService } from '../closed-cases';
import { clearOpsSettingsCache, OpsSettingsService } from '../ops-settings';
import * as mail from '../email';
import { PayoutEmailService } from '../payout-emails';
import * as send from '../payout-emails/send';
import { BankChangeService } from '../payout-flow/bank-change';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { PayoutOverviewService } from '../payout-flow/overview';
import { pendingTransferMateRows } from '../payout-flow/transfermate-sheet';
import { PayoutQueueService } from '../payout-queue';
import * as limits from '../payout-queue/config';

const w = moneyWorld();
const ACCOUNT = '000123456789';
const day = (offset: number) => addDaysIso(todayBerlin(), offset);
const today = day(0);
const mails: string[] = [];
let n = 0;
let calls = 0;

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

async function call(
  who: { token: string } | null,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any; text: string }> {
  const res = await app.request(`/api${path}`, {
    method,
    headers: {
      // Another address now and then: this file makes more calls than one
      // person may.
      'x-forwarded-for': `203.0.113.${100 + (Math.floor(calls++ / 50) % 100)}`,
      ...(who ? { Authorization: `Bearer ${who.token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}
const as = (
  who: { token: string },
  method: string,
  path: string,
  body?: unknown
) => call(who, method, path, body);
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
/** Every address of the portal, with a body it would accept. */
const everyRoute = (id: string): [string, string, unknown?][] => [
  ['GET', '/me'],
  ['GET', '/payouts'],
  ['GET', `/payouts/${id}`],
  ['POST', `/payouts/${id}/recipient`, { instructionVersion: 1 }],
  ['POST', `/payouts/${id}/setup`, { instructionVersion: 1 }],
  [
    'POST',
    `/payouts/${id}/booking`,
    {
      instructionVersion: 1,
      bookedOn: today,
      receiptConfirmed: true,
      allocations: [
        { lineId: '00000000-0000-4000-8000-000000000001', amountEur: 1 },
      ],
    },
  ],
  ['POST', `/payouts/${id}/dispatch`, sending()],
  [
    'POST',
    `/payouts/${id}/question`,
    { instructionVersion: 1, message: 'Which branch?' },
  ],
  ['GET', '/history'],
];
const ownerOf = async (p: P) =>
  (
    await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .innerJoin(claimsTable, eq(claimsTable.userId, users.id))
      .where(eq(claimsTable.id, p.claimId))
  )[0];
const withdraw = async (p: P) => {
  await db.insert(contractWithdrawals).values({
    claimId: p.claimId,
    userId: (await ownerOf(p)).id,
    policyVersion: 'test',
    declarationText: 'test',
  });
};
const setClaim = (p: P, set: object) =>
  db.update(claimsTable).set(set).where(eq(claimsTable.id, p.claimId));
const logOf = (who: Person, action: string) =>
  db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, who.id), eq(auditLogs.action, action)))
    .orderBy(auditLogs.createdAt);
const staffRecord = async (
  who: 'manager' | 'case_manager',
  p: P,
  over: Record<string, string> = {}
) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({
    amount: '1.00',
    currency: 'INR',
    transferDate: today,
    ...over,
  }))
    form.append(k, v);
  const res = await app.request(
    `/api/admin/payout/claims/${p.claimId}/releases/${p.id}/onward`,
    {
      method: 'POST',
      headers: {
        'x-forwarded-for': '203.0.113.80',
        Authorization: `Bearer ${token(w.ids[who], `money-${who}-${w.tag}@example.com`, 'admin')}`,
      },
      body: form,
    }
  );
  return { status: res.status, body: (await res.json()) as any };
};
const row = async (p: P) =>
  (
    await db.select().from(payoutReleases).where(eq(payoutReleases.id, p.id))
  )[0];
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
  // The published sample account; a transfer without one is not recorded.
  vi.spyOn(limits, 'collectionAccount').mockResolvedValue({
    holder: 'Sample Collection',
    iban: 'DE02120300000000202051',
    bic: null,
    bank: 'Sample Bank',
    reference: null,
    holderVerified: true,
  });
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
      // Word for word what an address that does not exist answers.
      const absent = async (method: string, path: string, body?: unknown) => {
        const { status, body: b } = await portal(method, path, body);
        return { status, error: b.error, message: b.message };
      };
      const nothing = await as(op, 'GET', '/no-such-address');
      const plain = {
        token: token(op.id, op.email, 'payment_operator', false),
      };
      for (const [method, path, body] of everyRoute(p.id)) {
        expect(await absent(method, path, body), path).toEqual({
          status: 404,
          error: nothing.body.error,
          message: nothing.body.message,
        });
        expect((await as(plain, method, `/summitfx${path}`, body)).status).toBe(
          404
        );
        expect(
          (await call(null, method, `/summitfx${path}`, body)).status
        ).toBe(404);
      }
      expect((await row(p)).onwardTransferDate).toBeNull();
      expect((await pendingTransferMateRows()).length).toBeGreaterThan(0);
      await record();
      expect((await row(p)).onwardTransferDate).toBe(today);
    } finally {
      await turn({ enabled: true });
    }
  });
});

describe('a withdrawal while the portal is off', () => {
  const settle = (p: P) =>
    db
      .update(contractWithdrawals)
      .set({ notEffectiveAt: new Date() })
      .where(eq(contractWithdrawals.claimId, p.claimId));
  const off = async (run: () => Promise<void>) => {
    await turn({ enabled: false });
    try {
      await run();
    } finally {
      await turn({ enabled: true });
    }
  };
  const holder = async (p: P) => (await row(p)).account!.accountHolder;
  const onList = async (p: P) => {
    const name = await holder(p);
    return (await pendingTransferMateRows()).some((r) => r[4] === name);
  };
  const shown = async (p: P) =>
    (await PayoutEscrowService.adminView(p.claimId)).transfers.find(
      (t: any) => t.releaseId === p.id
    )!.withdrawalOpen;

  it.each(['GPR', 'bAV'])('%s: off the list until it is settled', (kind) =>
    off(async () => {
      const p = await payout();
      const free = await payout();
      if (kind === 'bAV') await setClaim(p, { caseType: 'bav_cashout' });
      expect(await onList(p)).toBe(true);
      await withdraw(p);
      expect(await onList(p)).toBe(false);
      expect(await onList(free)).toBe(true);
      expect(await shown(p)).toBe(true);
      const file = await w.call(
        'manager',
        'GET',
        '/admin/payouts/transfermate.csv'
      );
      expect(file.status).toBe(200);
      expect(String(file.body)).toContain(await holder(free));
      expect(String(file.body)).not.toContain(await holder(p));
      expect((await row(p)).providerListedAt).toBeNull();
      await settle(p);
      expect(await onList(p)).toBe(true);
      expect(await shown(p)).toBe(false);
    })
  );

  it.each([
    ['manager', 'GPR'],
    ['case_manager', 'GPR'],
    ['manager', 'bAV'],
    ['case_manager', 'bAV'],
  ] as const)('a %s cannot record it (%s) until it is settled', (who, kind) =>
    off(async () => {
      const p = await payout();
      await fund(p);
      if (kind === 'bAV') await setClaim(p, { caseType: 'bav_cashout' });
      await withdraw(p);
      // Closed to case managers by now, unless a manager opens it again.
      if (kind === 'GPR' && who === 'case_manager') {
        expect((await staffRecord(who, p)).status).toBe(403);
        await ClosedCasesService.restore(p.claimId, 'Test', {
          id: w.ids.manager,
        });
      }
      const res = await staffRecord(who, p, { reason: 'It has left' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('claim_withdrawn');
      expect(res.body.error).toMatch(/withdrawn from the contract/);
      expect(await row(p)).toMatchObject({
        onwardTransferDate: null,
        onwardAmount: null,
      });
      await settle(p);
      expect((await staffRecord(who, p)).status).toBe(200);
      expect((await row(p)).onwardTransferDate).toBe(today);
    })
  );

  it('one sent before the withdrawal can still be corrected', () =>
    off(async () => {
      const p = await payout();
      await fund(p);
      expect((await staffRecord('case_manager', p)).status).toBe(200);
      await withdraw(p);
      expect((await staffRecord('manager', p, { amount: '2.00' })).status).toBe(
        200
      );
      expect((await row(p)).onwardAmount).toBe('2.00');
    }));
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
    for (const secret of [ACCOUNT, p.claimId, '12500', '2500', '178.5', 'FX-'])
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

describe('nobody else', () => {
  it('no other token opens any address of the portal', async () => {
    const p = await payout();
    const client = await ownerOf(p);
    const [lawyer] = await db
      .insert(users)
      .values({
        email: `fx-firm-${w.tag}@example.com`,
        emailVerified: true,
        role: 'law_firm',
      })
      .returning();
    await db
      .insert(lawFirmMembers)
      .values({ lawFirmId: w.firmId(), userId: lawyer.id });
    const strangers: [string, { token: string } | null, number][] = [
      ['client', { token: token(client.id, client.email!, 'user') }, 403],
      ['law firm', { token: token(lawyer.id, lawyer.email!, 'law_firm') }, 403],
      [
        'client who claims the role',
        { token: token(client.id, client.email!, 'payment_operator') },
        401,
      ],
      [
        'operator without the second factor',
        { token: token(op.id, op.email, 'payment_operator', false) },
        403,
      ],
      ['nobody', null, 401],
    ];
    for (const [method, path, body] of everyRoute(p.id)) {
      for (const [name, who, status] of strangers)
        expect(
          (await call(who, method, `/summitfx${path}`, body)).status,
          `${name} ${path}`
        ).toBe(status);
      expect(
        (await w.call('manager', method, `/summitfx${path}`, body)).status
      ).toBe(403);
    }
    expect(await db.select().from(summitfxOperators)).not.toContainEqual(
      expect.objectContaining({ userId: client.id })
    );
    await db.delete(lawFirmMembers).where(eq(lawFirmMembers.userId, lawyer.id));
    await db.delete(users).where(eq(users.id, lawyer.id));
  });

  it('another operator learns nothing about a sent payment', async () => {
    const p = await payout();
    await ready(p);
    await dispatch(p);
    for (const [method, path, body] of everyRoute(p.id).filter(([, x]) =>
      x.includes(p.id)
    ))
      expect((await portal(method, path, body, other)).status, path).toBe(
        path.endsWith('/dispatch') ? 409 : 404
      );
    // After the interval nobody does, with any address.
    await db
      .update(summitfxDispatches)
      .set({ sentOn: day(-31) })
      .where(eq(summitfxDispatches.releaseId, p.id));
    for (const [method, path, body] of everyRoute(p.id).filter(
      ([, x]) => x.includes(p.id) && !x.endsWith('/dispatch')
    ))
      expect((await portal(method, path, body)).status, path).toBe(404);
  });
});

describe('a payout that must not go out', () => {
  // Each comes after the booking, with the payout open on the screen.
  it.each<[string, (p: P) => Promise<unknown>]>([
    ['a withdrawal', withdraw],
    ['a rejected claim', (p) => setClaim(p, { status: 'rejected' })],
    ['a hold on the claim', (p) => setClaim(p, { payoutHoldAt: new Date() })],
    [
      'a check of the bank details',
      (p) => setClaim(p, { payoutDetailsReviewRequired: true }),
    ],
    [
      'a hold on the payout',
      (p) =>
        db
          .update(payoutReleases)
          .set({ heldAt: new Date() })
          .where(eq(payoutReleases.id, p.id)),
    ],
    [
      'a cancelled payout',
      (p) =>
        db
          .update(payoutReleases)
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where(eq(payoutReleases.id, p.id)),
    ],
    [
      'a payout released back for a new signature',
      (p) =>
        db
          .update(payoutReleases)
          .set({ status: 'open' })
          .where(eq(payoutReleases.id, p.id)),
    ],
  ])('%s: not listed, not opened, not recorded', async (_name, stop) => {
    const p = await payout();
    await ready(p);
    expect(await listed()).toContain(p.id);
    await stop(p);
    expect(await listed()).not.toContain(p.id);
    expect(
      (await portal('GET', `/payouts?q=${p.id.slice(0, 8)}`)).body.items
    ).toEqual([]);
    expect((await portal('GET', '/payouts')).body.stopped).toContain(
      p.id.slice(0, 8)
    );
    for (const [method, path, body] of everyRoute(p.id).filter(([, x]) =>
      x.includes(p.id)
    )) {
      const res = await portal(method, path, body);
      expect(res.status, path).toBe(404);
      expect(res.body.error, path).toMatch(/Do not carry it out/);
      expect(res.text).not.toContain(ACCOUNT);
    }
    expect((await row(p)).onwardTransferDate).toBeNull();
    expect(
      await db
        .select()
        .from(summitfxDispatches)
        .where(eq(summitfxDispatches.releaseId, p.id))
    ).toEqual([]);
  });

  it('a hold that comes with the dispatch stops it in the same words', async () => {
    const p = await payout();
    await ready(p);
    const real =
      PayoutEscrowService.recordOnwardTransfer.bind(PayoutEscrowService);
    const spy = vi
      .spyOn(PayoutEscrowService, 'recordOnwardTransfer')
      .mockImplementationOnce(async (...args) => {
        await setClaim(p, { payoutHoldAt: new Date() });
        return real(...args);
      })
      .mockImplementationOnce(async (...args) => {
        await withdraw(p);
        return real(...args);
      });
    expect((await dispatch(p)).body).toMatchObject({
      code: 'not_available',
      error: expect.stringMatching(/Do not carry it out/),
    });
    await setClaim(p, { payoutHoldAt: null });
    expect((await dispatch(p)).body.code).toBe('not_available');
    spy.mockRestore();
    expect((await row(p)).onwardTransferDate).toBeNull();
  });

  it('staff get one task, no mail, until the withdrawal is settled', async () => {
    const p = await payout();
    await ready(p);
    await withdraw(p);
    const ops = vi.spyOn(mail, 'sendOpsClaimAttentionEmail');
    const open = async () => {
      await PayoutEmailService.run(p.claimId);
      return db
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.releaseId, p.id),
            eq(payoutTasks.kind, 'ended_claim_payout'),
            eq(payoutTasks.status, 'open')
          )
        );
    };
    await open();
    const [task, ...more] = await open();
    expect(more).toEqual([]);
    expect(task.detail).toMatch(/withdrew.*SummitFX/s);
    expect(ops).not.toHaveBeenCalled();
    ops.mockRestore();
    // Settled: SummitFX sees the payout again and the task is over.
    await db
      .update(contractWithdrawals)
      .set({ notEffectiveAt: new Date() })
      .where(eq(contractWithdrawals.claimId, p.claimId));
    expect(await open()).toEqual([]);
    expect((await dispatch(p)).body).toMatchObject({ recorded: true });
  });
});

describe('the log of what was looked at', () => {
  it('names each payout shown, also from the history, and no person', async () => {
    const p = await payout();
    await ready(p);
    await portal('GET', '/payouts?q=Holder');
    expect((await logOf(op, 'summitfx_list_opened')).pop()).toMatchObject({
      details: { releaseIds: expect.arrayContaining([p.id]) },
    });
    await one(p);
    const opened = async () =>
      (await logOf(op, 'summitfx_payout_opened')).filter(
        (l) => (l.details as any).releaseId === p.id
      );
    expect(await opened()).toHaveLength(1);
    await dispatch(p);
    await one(p);
    expect(await opened()).toHaveLength(2);
    expect((await opened())[1]).toMatchObject({
      resourceId: p.claimId,
      details: { releaseId: p.id, sent: true },
      createdAt: expect.any(Date),
    });
    await portal('GET', '/history?q=Holder');
    expect((await logOf(op, 'summitfx_history_opened')).pop()).toMatchObject({
      details: { releaseIds: expect.arrayContaining([p.id]), search: true },
    });
    const all = JSON.stringify(
      await db.select().from(auditLogs).where(eq(auditLogs.userId, op.id))
    );
    expect(all).not.toContain('Holder');
    expect(all).not.toContain(ACCOUNT);
  });
});

describe('a dispatch SummitFX confirmed', () => {
  it('only a manager corrects it, with a reason; the first entry stays', async () => {
    const p = await payout();
    await ready(p);
    await dispatch(p);
    const refused = await staffRecord('case_manager', p, { reason: 'Typo' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/manager/);
    const silent = await staffRecord('manager', p);
    expect(silent.status).toBe(400);
    expect(silent.body.code).toBe('reason_required');
    // Not by the way of the arrival date either.
    expect(
      (
        await w.call(
          'case_manager',
          'PUT',
          `/admin/payout/claims/${p.claimId}/releases/${p.id}/arrival`,
          { date: day(3) }
        )
      ).status
    ).toBe(409);
    expect(await row(p)).toMatchObject({
      onwardAmount: '905000.50',
      onwardRecordedBy: op.id,
      expectedArrivalDate: null,
    });
    // Switched off, it is still SummitFX's entry.
    await turn({ enabled: false });
    expect((await staffRecord('case_manager', p)).status).toBe(403);
    await turn({ enabled: true });

    expect(
      (
        await staffRecord('manager', p, {
          amount: '905000.05',
          reason: 'Two digits swapped',
        })
      ).status
    ).toBe(200);
    expect((await row(p)).onwardAmount).toBe('905000.05');
    const [log, ...more] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, p.claimId),
          eq(auditLogs.action, 'summitfx_dispatch_corrected')
        )
      );
    expect(more).toEqual([]);
    expect(log).toMatchObject({
      userId: w.ids.manager,
      details: {
        releaseId: p.id,
        reason: 'Two digits swapped',
        before: { amount: '905000.50', currency: 'INR', transferDate: today },
        after: { amount: '905000.05', currency: 'INR', transferDate: today },
      },
    });
    // What SummitFX confirmed stays in its history and on the claim page.
    expect(
      (await portal('GET', `/history?q=${p.id.slice(0, 8)}`)).body.items
    ).toMatchObject([{ amount: 905_000.5 }]);
    const progress = await w.call(
      'case_manager',
      'GET',
      `/admin/summitfx/claims/${p.claimId}`
    );
    expect(progress.body.data.releases[0].confirmed).toMatchObject({
      amount: 905_000.5,
      currency: 'INR',
      sentOn: today,
    });
  });

  it('two operators and staff at the same moment: one dispatch', async () => {
    const p = await payout();
    await ready(p);
    const [a, b, staff] = await Promise.all([
      dispatch(p),
      dispatch(p, {}, other),
      staffRecord('case_manager', p),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([403, 409]).toContain(staff.status);
    expect((await row(p)).onwardAmount).toBe('905000.50');
    expect(
      await db
        .select()
        .from(summitfxDispatches)
        .where(eq(summitfxDispatches.releaseId, p.id))
    ).toHaveLength(1);
  });
});

describe('helping an operator', () => {
  const operatorId = async (who: Person) =>
    (
      await w.call('manager', 'GET', '/admin/summitfx/operators')
    ).body.data.operators.find((o: any) => o.email === who.email).id;

  it('a manager resets a lost authenticator, logged', async () => {
    const who = await invite('lost');
    await db.insert(userTotp).values({
      userId: who.id,
      secretEncrypted: 'made-up',
      enabled: true,
      enabledAt: new Date(),
    });
    const path = `/admin/summitfx/operators/${await operatorId(who)}/authenticator/reset`;
    expect((await w.call('case_manager', 'POST', path)).status).toBe(403);
    const enrolled = () =>
      db.select().from(userTotp).where(eq(userTotp.userId, who.id));
    expect(await enrolled()).toHaveLength(1);
    expect((await w.call('manager', 'POST', path)).body.data).toEqual({
      reset: true,
    });
    expect(await enrolled()).toHaveLength(0);
    // The device may be in other hands: signed out as well.
    expect((await portal('GET', '/me', undefined, who)).status).toBe(401);
    const log = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, w.ids.manager),
          eq(auditLogs.action, 'summitfx_operator_authenticator_reset')
        )
      );
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({ operatorUserId: who.id });
    // Of an operator only, not of any account.
    expect(
      (
        await w.call(
          'manager',
          'POST',
          `/admin/summitfx/operators/${w.ids.case_manager}/authenticator/reset`
        )
      ).status
    ).toBe(404);
    await forget(who);
  });

  it('an invitation mail that failed is said, and can be sent again', async () => {
    const spy = vi
      .spyOn(mail, 'sendPaymentPortalEmail')
      .mockResolvedValueOnce(false);
    const email = `fx-refused-${w.tag}@example.com`;
    const res = await w.call('manager', 'POST', '/admin/summitfx/operators', {
      email,
      firstName: 'Sam',
      lastName: 'refused',
    });
    expect(res.body.data).toMatchObject({ mailSent: false });
    const [u] = await db.select().from(users).where(eq(users.email, email));
    const who = { id: u.id, email, token: '' };
    const path = `/admin/summitfx/operators/${await operatorId(who)}/invitation`;
    expect((await w.call('case_manager', 'POST', path)).status).toBe(403);
    spy.mockRejectedValueOnce(new Error('mail server down'));
    expect((await w.call('manager', 'POST', path)).body.data).toMatchObject({
      mailSent: false,
    });
    expect((await w.call('manager', 'POST', path)).body.data).toMatchObject({
      mailSent: true,
    });
    expect(spy).toHaveBeenCalledTimes(3);
    expect(new Set(spy.mock.calls.map((c) => c[0]))).toEqual(new Set([email]));
    spy.mockRestore();
    await forget(who);
  });
});

it('the migration runs twice and keeps what is there', async () => {
  const count = async () =>
    (await db.select({ id: summitfxDispatches.id }).from(summitfxDispatches))
      .length;
  const before = await count();
  expect(before).toBeGreaterThan(0);
  const file = readFileSync(
    new URL(
      '../../drizzle/migrations/0144_summitfx_portal.sql',
      import.meta.url
    ),
    'utf8'
  );
  for (const statement of file.split('--> statement-breakpoint'))
    if (statement.trim()) await db.execute(sql.raw(statement));
  expect(await count()).toBe(before);
});
