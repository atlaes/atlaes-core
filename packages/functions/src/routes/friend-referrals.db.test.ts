/** Friend referrals (0151) through the routes, against PostgreSQL. */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import {
  friendCodes,
  friendReferrals,
  friendRewards,
} from '../drizzle/schema/friend-referrals';
import { leads } from '../drizzle/schema/leads';
import { payoutReleases } from '../drizzle/schema/payout';
import { privacyRequests } from '../drizzle/schema/privacy';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { serviceEvents } from '../drizzle/schema/service-events';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { auditLogs, users } from '../drizzle/schema/shared';
import {
  evaluateRewards,
  runFriendReferralsDaily,
} from '../services/friend-referrals/rewards';
import {
  introduceByCode,
  linkFriends,
} from '../services/friend-referrals/introductions';
import {
  friendIntroductionOfClaim,
  friendIntroductionsOfClaims,
} from '../services/friend-referrals/on-record';
import * as partnerJoin from '../services/friend-referrals/partner-join';
import { PrivacyRequestsService } from '../services/privacy/requests';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { gprOrders } from '../test/gpr-order';
import { AuthService } from '../utils/auth';
import { db } from '../utils/db';
import auth from './auth';
import eligibilityLeads from './eligibility-leads';
import {
  accountFriends,
  adminFriends,
  publicFriends,
} from './friend-referrals';

const t = gprOrders('friends');
const app = new Hono()
  .route('/account', accountFriends)
  .route('/admin', adminFriends)
  // The closed-case guard reads the real path.
  .route('/api/admin/friend-referrals', adminFriends)
  .route('/public', publicFriends)
  .route('/leads', eligibilityLeads)
  .route('/auth', auth);
type Person = { id: string; email: string };

const call = async (
  who: Person & { admin?: boolean },
  method: string,
  path: string,
  body?: unknown
) => {
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${
        AuthService.generateTokens({
          userId: who.id,
          email: who.email,
          emailVerified: true,
          role: who.admin ? 'admin' : 'user',
        }).accessToken
      }`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

async function staff(staffRole: 'manager' | 'case_manager') {
  const u = await t.newUser('admin');
  await db.insert(staffRoles).values({ userId: u.id, role: staffRole });
  return { ...u, admin: true };
}

let born = 0;
/** A claim whose refund arrived and was paid out. */
async function finished(
  user: Person,
  eur: number,
  over: Partial<typeof claimsTable.$inferInsert> = {},
  accountNumber?: string
) {
  born += 1;
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId: user.id,
      claimType: 'own_refund',
      caseType: 'drv_refund',
      status: 'completed',
      firstName: 'Ana',
      lastName: `Specimen${born}`,
      dateOfBirth: '1985-11-03',
      submittedAt: new Date(),
      ...over,
    } as never)
    .returning();
  const [release] = await db
    .insert(payoutReleases)
    .values({
      claimId: claim.id,
      amountReceivedEur: eur.toFixed(2),
      valueDate: '2027-01-04',
      feeEur: '0',
      lawFirmFeeEur: '0',
      atlaesShareEur: '0',
      clientAmountEur: eur.toFixed(2),
      status: 'signed',
      route: 'A',
      signedAt: new Date(),
      completedAt: new Date(),
      account: {
        accountHolder: 'Ana Specimen',
        bank: 'Sample Bank',
        country: 'DE',
        currency: 'EUR',
        accountNumber: accountNumber ?? `90000000${born}`,
      },
    } as never)
    .returning();
  return { claimId: claim.id as string, releaseId: release.id as string };
}

const enable = async (enabled: boolean) => {
  await db
    .insert(opsSettings)
    .values({ key: 'friend_referrals', value: { enabled } })
    .onConflictDoUpdate({
      target: opsSettings.key,
      set: { value: { enabled } },
    });
  clearOpsSettingsCache();
};

/** A client with a finished refund, and their code. */
async function referrer() {
  const user = await t.newUser();
  const own = await finished(user, 3000, {}, '000011112222');
  const { body } = await call(user, 'POST', '/account/open');
  return { ...user, ...own, code: body.referral.code as string };
}
const rewardOf = async (userId: string) =>
  (
    await db
      .select()
      .from(friendRewards)
      .where(eq(friendRewards.friendUserId, userId))
  )[0];
const taskOf = async (rewardId: string) =>
  (
    await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.dedupeKey, `friend_reward:${rewardId}`))
  )[0];
const eventsOf = (userId: string) =>
  db
    .select()
    .from(serviceEvents)
    .where(eq(serviceEvents.userId, userId))
    .then((rows: { event: string }[]) => rows.map((r) => r.event).sort());

beforeEach(() => enable(true));
afterAll(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'friend_referrals'));
  clearOpsSettingsCache();
  await db.delete(staffTasks).where(eq(staffTasks.type, 'friend_reward'));
  await db.delete(friendRewards);
  await db.delete(friendReferrals);
  await db.delete(friendCodes);
  await db
    .delete(serviceEvents)
    .where(
      inArray(serviceEvents.event, [
        'referral_offered',
        'referral_made',
        'referral_reward_owed',
      ])
    );
  await t.cleanUp();
});

/** Friend introduced by `r`, then with a refund of `eur`. */
async function referred(
  r: { code: string },
  eur: number,
  over: Parameters<typeof finished>[2] = {}
) {
  const friend = await t.newUser();
  expect(
    (await call(friend, 'POST', '/account/code', { code: r.code })).status
  ).toBe(200);
  return { ...friend, ...(await finished(friend, eur, over)) };
}

describe('the card', () => {
  it('needs the setting and a finished refund, and is offered once', async () => {
    const nobody = await t.newUser();
    expect((await call(nobody, 'GET', '/account')).body.referral).toBeNull();
    const user = await t.newUser();
    await finished(user, 100);
    await enable(false);
    expect(
      (await call(user, 'POST', '/account/open')).body.referral
    ).toBeNull();
    await enable(true);
    // Reading writes nothing, so the staff view leaves no trace.
    expect((await call(user, 'GET', '/account')).body.referral).toMatchObject({
      offered: true,
      code: null,
      rewardEur: 50,
      minRefundEur: 8000,
    });
    expect(await eventsOf(user.id)).toEqual([]);
    const a = await call(user, 'POST', '/account/open');
    const b = await call(user, 'POST', '/account/open');
    expect(a.body.referral.code).toMatch(/^[2-9A-Z]{8}$/);
    expect(b.body.referral.code).toBe(a.body.referral.code);
    expect(await eventsOf(user.id)).toEqual(['referral_offered']);
  });

  it('shows accounts by their ending and nothing about friends', async () => {
    const r = await referrer();
    const f = await referred(r, 9000);
    await evaluateRewards();
    const { body } = await call(r, 'GET', '/account');
    const text = JSON.stringify(body);
    expect(text).not.toContain('000011112222');
    expect(text).not.toContain(f.email);
    expect(text).not.toContain(f.id);
    expect(body.referral.rewards).toEqual([]);
    expect(body.referral.accounts).toHaveLength(1);
    expect(body.referral.account.state).toBe('missing');
  });

  it('takes only an account of the client themself', async () => {
    const [a, b] = [await referrer(), await referrer()];
    const mine = { releaseId: a.releaseId, version: 1 };
    expect((await call(b, 'PUT', '/account/account', mine)).status).toBe(409);
    expect(
      (await call(a, 'PUT', '/account/account', mine)).body.referral.account
        .state
    ).toBe('chosen');
    expect((await call(a, 'PUT', '/account/account', {})).status).toBe(400);
  });
});

describe('introductions', () => {
  it('come in with a reminder, once, and never block it', async () => {
    const r = await referrer();
    const email = `later-${r.email}`;
    const send = (friendCode: unknown) =>
      app.request('/leads', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'review',
          email: email.toUpperCase(),
          firstName: 'Ana',
          lastName: 'Specimen',
          ruleSet: 'TEST',
          result: 'NOT_NOW',
          blockReason: 'EU_EFTA_UK',
          answers: {
            citizenship: 'IN',
            secondCitizenship: null,
            residence: 'ES',
            lastContributionMonth: '2025-03',
            localPension: 'no',
            localPensionEndMonth: null,
            effectiveLastMonth: '2025-03',
            germanMonths: 'lt60',
          },
          friendCode,
        }),
      });
    for (const code of ['nonsense', { a: 1 }, r.code.toLowerCase(), r.code])
      expect((await send(code)).status).toBe(201);
    const rows = await db
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.friendEmail, email));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entry: 'review',
      friendUserId: null,
      referrerId: r.id,
    });
    // Counted once the person confirms it.
    expect(await eventsOf(r.id)).toEqual(['referral_offered']);
    await db.delete(leads).where(eq(leads.email, email));
  });

  it('come in with the sign-up, which works with a wrong code too', async () => {
    const r = await referrer();
    const email = `signup-${r.email}`;
    for (const friendCode of [undefined, 42, 'WRONG', r.code]) {
      const res = await app.request('/auth/magic-link/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, friendCode }),
      });
      expect(res.status).toBe(200);
    }
    const rows = await db
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.friendEmail, email));
    expect(rows.map((x: { entry: string }) => x.entry)).toEqual(['signup']);
  });

  it('are found again when the account is opened much later', async () => {
    const r = await referrer();
    const friend = await t.newUser();
    await db.insert(friendReferrals).values({
      referrerId: r.id,
      friendEmail: friend.email,
      entry: 'reminder',
      introducedAt: new Date('2025-01-05T10:00:00Z'),
    });
    await linkFriends();
    const [row] = await db
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.friendEmail, friend.email));
    expect(row.friendUserId).toBe(friend.id);
    expect(row.introducedAt.toISOString()).toBe('2025-01-05T10:00:00.000Z');
  });

  it('refuse the client themself, a client who ordered and a wrong code', async () => {
    const r = await referrer();
    expect(
      (await call(r, 'POST', '/account/code', { code: r.code })).status
    ).toBe(400);
    expect(
      await introduceByCode({ code: r.code, email: r.email, entry: 'signup' })
    ).toBe('self');
    // An address they used themself for the eligibility check.
    await t.signUp({ user: r, claimId: r.claimId }, '2027-01-01');
    await db
      .update(leads)
      .set({ email: `old-${r.email}` })
      .where(eq(leads.userId, r.id));
    expect(
      await introduceByCode({
        code: r.code,
        email: `old-${r.email}`,
        entry: 'signup',
      })
    ).toBe('self');
    const old = await referrer();
    expect(
      (await call(old, 'POST', '/account/code', { code: r.code })).status
    ).toBe(409);
    expect(
      (await call(old, 'POST', '/account/code', { code: 'ABCD2345' })).status
    ).toBe(400);
  });
});

const seen = (seenReasons: string[] = [], over = {}) => ({
  seenReasons,
  ...over,
});

describe('the reward', () => {
  it('waits for a manager, is owed once and paid by nobody', async () => {
    const r = await referrer();
    const manager = await staff('manager');
    const caseManager = await staff('case_manager');
    const f = await referred(r, 8000);
    const small = await referred(r, 7999.99);
    await Promise.all([evaluateRewards(), evaluateRewards()]);
    await runFriendReferralsDaily(() => undefined);
    const reward = await rewardOf(f.id);
    expect(reward).toMatchObject({
      status: 'review',
      amountCents: 5000,
      refundCents: 800000,
      referrerId: r.id,
    });
    expect(await rewardOf(small.id)).toBeUndefined();
    expect((await taskOf(reward.id)).status).toBe('open');
    expect(await eventsOf(r.id)).not.toContain('referral_reward_owed');

    const path = `/admin/rewards/${reward.id}`;
    for (const [m, p] of [
      ['GET', '/admin/rewards'],
      ['GET', '/admin/introductions'],
      ['POST', `${path}/approve`],
      ['POST', `${path}/bank-details`],
    ])
      expect(
        (await call(caseManager, m, p, m === 'POST' ? seen() : undefined))
          .status
      ).toBe(403);
    expect((await call(r, 'GET', '/admin/rewards')).status).toBe(403);

    // Not before the approval.
    expect((await call(manager, 'POST', `${path}/bank-details`)).status).toBe(
      409
    );
    const both = await Promise.all([
      call(manager, 'POST', `${path}/approve`, seen()),
      call(manager, 'POST', `${path}/approve`, seen()),
    ]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(
      (await eventsOf(r.id)).filter((e: string) => e === 'referral_reward_owed')
    ).toHaveLength(1);

    // The account is the referrer's own choice, never taken by itself.
    expect((await call(manager, 'POST', `${path}/bank-details`)).status).toBe(
      404
    );
    const list = await call(manager, 'GET', '/admin/rewards');
    const row = list.body.rewards.find((x: any) => x.id === reward.id);
    expect(row.bank).toEqual({ state: 'missing', account: null });
    await call(r, 'PUT', '/account/account', {
      releaseId: r.releaseId,
      version: 1,
    });
    const shown = await call(manager, 'POST', `${path}/bank-details`);
    expect(shown.body.details.rows).toContainEqual({
      label: 'Account number',
      value: '000011112222',
    });
    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.userId, manager.id));
    expect(logs.map((l: { action: string }) => l.action)).toEqual(
      expect.arrayContaining([
        'friend_reward_bank_details_shown',
        'payout_bank_details_shown',
      ])
    );
    expect(JSON.stringify(logs)).not.toContain('000011112222');

    // Another version was signed since: not used silently.
    await db
      .update(payoutReleases)
      .set({ instructionVersion: 2 })
      .where(eq(payoutReleases.id, r.releaseId));
    const again = await call(manager, 'GET', '/admin/rewards');
    expect(
      again.body.rewards.find((x: any) => x.id === reward.id).bank.state
    ).toBe('changed');

    const settle = {
      settledOn: todayBerlin(new Date()),
      note: 'Credit note made',
    };
    expect((await call(manager, 'POST', `${path}/settle`, settle)).status).toBe(
      200
    );
    expect((await call(manager, 'POST', `${path}/settle`, settle)).status).toBe(
      409
    );
    expect((await taskOf(reward.id)).status).toBe('done');
  });

  it('is held for a partner while the claim goes on', async () => {
    const r = await referrer();
    const manager = await staff('manager');
    const caseManager = await staff('case_manager');
    const f = await referred(r, 9000);
    await db.update(users).set({ partner: 'phoebe' }).where(eq(users.id, f.id));
    const before = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, f.claimId));
    await evaluateRewards();
    const reward = await rewardOf(f.id);
    expect(reward).toMatchObject({ status: 'held', holdReasons: ['partner'] });
    expect((await friendIntroductionOfClaim(f.claimId))?.state).toBe(
      'undecided'
    );
    expect(
      await db.select().from(claimsTable).where(eq(claimsTable.id, f.claimId))
    ).toEqual(before);

    const view = await call(caseManager, 'GET', `/admin/claims/${f.claimId}`);
    expect(view.body.referral).toMatchObject({
      reward: { status: 'held' },
      partners: [{ partner: 'Phoebe', at: null, order: 'unclear' }],
    });
    expect(JSON.stringify(view.body)).not.toMatch(/Cents|5000|bank|iban/i);

    const approve = (body: object) =>
      call(manager, 'POST', `/admin/rewards/${reward.id}/approve`, body);
    expect((await approve(seen())).status).toBe(409);
    expect((await approve(seen(['partner'], { note: 'Checked' }))).status).toBe(
      400
    );
    expect(
      (await approve(seen(['partner'], { partnerNotPaid: true }))).status
    ).toBe(400);
    expect(
      (
        await approve(
          seen(['partner'], { note: 'Checked', partnerNotPaid: true })
        )
      ).status
    ).toBe(200);
  });

  it('goes to the first of two referrers and follows a correction', async () => {
    const [a, b] = [await referrer(), await referrer()];
    const manager = await staff('manager');
    const friend = await t.newUser();
    for (const r of [a, b])
      await call(friend, 'POST', '/account/code', { code: r.code });
    await finished(friend, 8500);
    await evaluateRewards();
    const reward = await rewardOf(friend.id);
    expect(reward.referrerId).toBe(a.id);
    const [first] = await db
      .select()
      .from(friendReferrals)
      .where(
        and(
          eq(friendReferrals.friendUserId, friend.id),
          eq(friendReferrals.referrerId, a.id)
        )
      );
    const withdraw = `/admin/introductions/${first.id}/withdraw`;
    expect((await call(manager, 'POST', withdraw, {})).status).toBe(400);
    expect(
      (await call(manager, 'POST', withdraw, { reason: 'Wrong person' })).status
    ).toBe(200);
    expect((await rewardOf(friend.id)).referrerId).toBe(b.id);
    // Put back by staff with the day alone: held when the order is unclear.
    const back = await call(manager, 'POST', '/admin/introductions', {
      referrerEmail: a.email,
      friendEmail: friend.email,
      introducedOn: '2026-12-20',
      note: 'E-mail of the client',
    });
    expect(back.status).toBe(200);
    expect((await rewardOf(friend.id)).referrerId).toBe(a.id);
    const twice = await call(manager, 'POST', '/admin/introductions', {
      referrerEmail: a.email,
      friendEmail: friend.email,
      introducedOn: '2026-12-20',
      note: 'E-mail of the client',
    });
    expect(twice.status).toBe(409);
  });

  it('is held by a conflict a case manager reports, also in advance', async () => {
    const r = await referrer();
    const caseManager = await staff('case_manager');
    const manager = await staff('manager');
    // Still open: a closed case is read-only for a case manager.
    const f = await referred(r, 9000, { status: 'submitted' });
    const other = await finished(await t.newUser(), 1, { status: 'submitted' });
    const report = (claimId: string) =>
      call(caseManager, 'POST', `/admin/claims/${claimId}/conflict`, {
        note: 'The client names somebody else',
      });
    expect((await report(other.claimId)).status).toBe(409);
    expect((await report(f.claimId)).status).toBe(200);
    await evaluateRewards();
    const reward = await rewardOf(f.id);
    expect(reward.holdReasons).toEqual(['conflict']);
    const act = (what: string) =>
      call(manager, 'POST', `/admin/rewards/${reward.id}/${what}`, {
        note: 'Somebody else introduced them',
      });
    expect((await act('decline')).status).toBe(200);
    expect((await taskOf(reward.id)).status).toBe('done');
    await evaluateRewards();
    expect((await rewardOf(f.id)).status).toBe('declined');
    expect((await act('reopen')).status).toBe(200);
    expect((await rewardOf(f.id)).status).toBe('held');
    expect((await taskOf(reward.id)).status).toBe('open');
  });

  it('looks twice at one person with two accounts, and at a refund taken back', async () => {
    const r = await referrer();
    const manager = await staff('manager');
    await db
      .update(claimsTable)
      .set({ passportNumber: 'P0000000B' })
      .where(eq(claimsTable.id, r.claimId));
    const f = await referred(r, 9000);
    await db
      .update(claimsTable)
      .set({ passportNumber: 'P0000000B' })
      .where(eq(claimsTable.id, f.claimId));
    await evaluateRewards();
    const reward = await rewardOf(f.id);
    expect(reward.holdReasons).toEqual(['same_person']);
    await db
      .update(payoutReleases)
      .set({ status: 'cancelled' })
      .where(eq(payoutReleases.id, f.releaseId));
    const res = await call(
      manager,
      'POST',
      `/admin/rewards/${reward.id}/approve`,
      seen(['same_person'], { note: 'Checked' })
    );
    expect(res.status).toBe(409);
    expect((await rewardOf(f.id)).status).toBe('held');
  });
});

const act = (
  who: Person & { admin?: boolean },
  id: string,
  what: string,
  body: object
) => call(who, 'POST', `/admin/rewards/${id}/${what}`, body);
const settleToday = () => ({ settledOn: todayBerlin(new Date()) });
const listed = async (manager: Person & { admin: boolean }, id: string) =>
  (await call(manager, 'GET', '/admin/rewards?filter=all')).body.rewards.find(
    (x: any) => x.id === id
  );

/** A reward that a manager has approved. */
async function approved(over: Parameters<typeof finished>[2] = {}) {
  const r = await referrer();
  const manager = await staff('manager');
  const f = await referred(r, 9000, over);
  await evaluateRewards();
  const { id } = await rewardOf(f.id);
  expect((await act(manager, id, 'approve', seen())).status).toBe(200);
  return { r, manager, f, id: id as string };
}
const cancelRefund = (releaseId: string) =>
  db
    .update(payoutReleases)
    .set({ status: 'cancelled' })
    .where(eq(payoutReleases.id, releaseId));
const withdraw = (f: Person & { claimId: string }) =>
  db.insert(contractWithdrawals).values({
    claimId: f.claimId,
    userId: f.id,
    policyVersion: 'test',
    declarationText: 'I withdraw',
  } as never);

describe('an approval', () => {
  it.each([
    ['cancelled', (f: any) => cancelRefund(f.releaseId)],
    ['withdrawn', (f: any) => withdraw(f)],
    [
      'not received',
      (f: any) =>
        db
          .update(payoutReleases)
          .set({ receiptStatus: 'not_received', completedAt: null })
          .where(eq(payoutReleases.id, f.releaseId)),
    ],
  ])('cannot be paid once the refund is %s', async (_what, undo) => {
    const { r, manager, f, id } = await approved();
    await undo(f);
    // At once, before the daily job.
    const paid = await act(manager, id, 'settle', settleToday());
    expect(paid.status).toBe(409);
    expect(await rewardOf(f.id)).toMatchObject({
      status: 'held',
      holdReasons: ['refund_gone'],
      settledOn: null,
      decidedAt: null,
    });
    expect((await taskOf(id)).title).toBe('Decide on a friend referral reward');
    expect((await act(manager, id, 'settle', settleToday())).status).toBe(409);
    expect(
      (
        await act(
          manager,
          id,
          'approve',
          seen(['refund_gone'], { note: 'x y z' })
        )
      ).status
    ).toBe(409);
    expect((await call(r, 'GET', '/account')).body.referral.rewards).toEqual(
      []
    );
  });

  it('is held by the daily job, and shows no bank details then', async () => {
    const one = await approved();
    const two = await approved();
    await cancelRefund(one.f.releaseId);
    await cancelRefund(two.f.releaseId);
    expect((await act(two.manager, two.id, 'bank-details', {})).status).toBe(
      409
    );
    await runFriendReferralsDaily(() => undefined);
    expect((await rewardOf(one.f.id)).status).toBe('held');
    expect((await rewardOf(two.f.id)).status).toBe('held');
    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, one.id));
    expect(logs.map((l: { action: string }) => l.action)).toContain(
      'friend_reward_approval_ended'
    );
    // The refund came after all: a manager decides again.
    await db
      .update(payoutReleases)
      .set({ status: 'signed' })
      .where(eq(payoutReleases.id, one.f.releaseId));
    await evaluateRewards();
    expect((await rewardOf(one.f.id)).status).toBe('review');
  });

  it('is held for a partner who turns up later, not for one that was seen', async () => {
    const { manager, f, id } = await approved();
    await db.update(users).set({ partner: 'phoebe' }).where(eq(users.id, f.id));
    await evaluateRewards();
    expect((await rewardOf(f.id)).holdReasons).toEqual(['partner']);
    await act(
      manager,
      id,
      'approve',
      seen(['partner'], { note: 'Checked', partnerNotPaid: true })
    );
    await evaluateRewards();
    expect((await rewardOf(f.id)).status).toBe('approved');
    expect((await act(manager, id, 'settle', settleToday())).status).toBe(200);
  });

  it('is taken back with a reason until the reward is paid', async () => {
    const { manager, f, id } = await approved();
    expect((await act(manager, id, 'decline', {})).status).toBe(400);
    expect(
      (await act(manager, id, 'decline', { note: 'Approved by mistake' }))
        .status
    ).toBe(200);
    expect(await rewardOf(f.id)).toMatchObject({
      status: 'declined',
      decisionNote: 'Approved by mistake',
    });
    expect((await taskOf(id)).status).toBe('done');
    expect((await act(manager, id, 'settle', settleToday())).status).toBe(409);
    await act(manager, id, 'reopen', { note: 'It was right' });
    await act(manager, id, 'approve', seen());
    await act(manager, id, 'settle', settleToday());
    expect(
      (await act(manager, id, 'decline', { note: 'Too late now' })).status
    ).toBe(409);
    // After the payment the manager is only told.
    expect((await listed(manager, id)).remarks).toEqual([]);
    await cancelRefund(f.releaseId);
    await evaluateRewards();
    expect(await rewardOf(f.id)).toMatchObject({ status: 'approved' });
    expect((await listed(manager, id)).remarks[0]).toMatch(/after .* paid/);
  });
});

describe('an address somebody else entered', () => {
  const enter = (code: string, email: string) =>
    introduceByCode({ code, email, entry: 'reminder' });
  const ask = async (p: Person) =>
    (await call(p, 'GET', '/account')).body.question;

  it('claims nothing, and does not beat the real friend', async () => {
    const [stranger, real] = [await referrer(), await referrer()];
    const manager = await staff('manager');
    const friend = await t.newUser();
    expect(await enter(stranger.code, friend.email)).toBe('recorded');
    expect(await ask(friend)).toEqual({
      open: true,
      pending: true,
      code: stranger.code,
    });
    expect(
      (await call(friend, 'POST', '/account/code', { code: real.code })).status
    ).toBe(200);
    expect(await ask(friend)).toMatchObject({ pending: false, code: null });
    await finished(friend, 9000);
    await evaluateRewards();
    const reward = await rewardOf(friend.id);
    expect(reward).toMatchObject({ referrerId: real.id, status: 'review' });
    const row = await listed(manager, reward.id);
    expect(row.introductions.map((i: any) => i.confirmed)).toEqual([
      false,
      true,
    ]);
    expect(row.remarks.join()).toContain(stranger.email);
  });

  it('earns no reward alone, also when the account is opened later', async () => {
    const r = await referrer();
    const friend = await t.newUser();
    await enter(r.code, friend.email);
    const f = await finished(friend, 9000);
    await runFriendReferralsDaily(() => undefined);
    expect(await rewardOf(friend.id)).toBeUndefined();
    expect(await friendIntroductionOfClaim(f.claimId)).toBeNull();
    // The person confirms it, also after the order: the first date stands.
    const before = await db
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.friendUserId, friend.id));
    await db
      .update(claimsTable)
      .set({ submittedAt: new Date() })
      .where(eq(claimsTable.id, f.claimId));
    expect(
      (await call(friend, 'POST', '/account/code', { code: r.code })).status
    ).toBe(200);
    const [after] = await db
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.friendUserId, friend.id));
    expect(after.introducedAt).toEqual(before[0].introducedAt);
    expect(await eventsOf(r.id)).toContain('referral_made');
    await evaluateRewards();
    expect((await rewardOf(friend.id)).referrerId).toBe(r.id);
  });

  it('is asked about without a code when several were given', async () => {
    const [a, b] = [await referrer(), await referrer()];
    const friend = await t.newUser();
    await enter(a.code, friend.email);
    await enter(b.code, friend.email);
    expect(await ask(friend)).toEqual({
      open: true,
      pending: true,
      code: null,
    });
  });

  it('counts when staff vouch for it', async () => {
    const r = await referrer();
    const manager = await staff('manager');
    const friend = await t.newUser();
    await enter(r.code, friend.email);
    const res = await call(manager, 'POST', '/admin/introductions', {
      referrerEmail: r.email,
      friendEmail: friend.email,
      introducedOn: '2026-12-20',
      note: 'The friend wrote to us',
    });
    expect(res.status).toBe(200);
    const f = await finished(friend, 9000);
    await evaluateRewards();
    expect((await rewardOf(friend.id)).referrerId).toBe(r.id);
    expect(await friendIntroductionOfClaim(f.claimId)).toMatchObject({
      state: 'undecided',
    });
  });

  it('two confirmed referrers hold the reward', async () => {
    const [a, b] = [await referrer(), await referrer()];
    const manager = await staff('manager');
    const friend = await t.newUser();
    for (const r of [a, b])
      await call(friend, 'POST', '/account/code', { code: r.code });
    await finished(friend, 9000);
    await evaluateRewards();
    const reward = await rewardOf(friend.id);
    expect(reward).toMatchObject({
      status: 'held',
      holdReasons: ['two_referrers'],
      referrerId: a.id,
    });
    expect((await listed(manager, reward.id)).remarks.join()).toContain(
      b.email
    );
  });
});

it('while it is switched off no form asks for a code and none is taken', async () => {
  const r = await referrer();
  const friend = await t.newUser();
  const open = async () => (await (await app.request('/public')).json()) as any;
  expect((await open()).open).toBe(true);
  await enable(false);
  expect((await open()).open).toBe(false);
  expect((await call(friend, 'GET', '/account')).body.question).toEqual({
    open: false,
    pending: false,
    code: null,
  });
  expect(
    await introduceByCode({
      code: r.code,
      email: friend.email,
      entry: 'signup',
    })
  ).toBeNull();
  expect(
    (await call(friend, 'POST', '/account/code', { code: r.code })).status
  ).toBe(409);
  expect(
    await db
      .select()
      .from(friendReferrals)
      .where(eq(friendReferrals.referrerId, r.id))
  ).toEqual([]);
});

describe('what a manager looks at', () => {
  it('one insurance number or one bank account in both cases', async () => {
    const manager = await staff('manager');
    const r = await referrer();
    await db
      .update(claimsTable)
      .set({ vsnr: '00 000000 A 000' })
      .where(eq(claimsTable.id, r.claimId));
    const a = await referred(r, 9000, { vsnr: '00000000A000' });
    const b = await t.newUser();
    await call(b, 'POST', '/account/code', { code: r.code });
    await finished(b, 9000, {}, '0000 1111 2222');
    await evaluateRewards();
    expect((await rewardOf(a.id)).holdReasons).toEqual(['same_person']);
    const reward = await rewardOf(b.id);
    expect(reward).toMatchObject({
      status: 'held',
      holdReasons: ['same_account'],
    });
    expect(JSON.stringify(await listed(manager, reward.id))).not.toMatch(
      /0000 ?1111 ?2222/
    );
  });

  it('a plus address and an earlier enquiry', async () => {
    const manager = await staff('manager');
    const r = await referrer();
    const friend = await t.newUser();
    const email = r.email.replace('@', '+2@');
    await db
      .update(users)
      .set({ email, createdAt: new Date('2025-03-05T10:00:00Z') })
      .where(eq(users.id, friend.id));
    await db.insert(leads).values({
      type: 'gpr-elig-reminder',
      email,
      userId: friend.id,
      createdAt: new Date('2025-03-04T10:00:00Z'),
    } as never);
    const plus = { id: friend.id, email };
    await call(plus, 'POST', '/account/code', { code: r.code });
    await finished(friend, 9000);
    await evaluateRewards();
    const reward = await rewardOf(friend.id);
    expect(reward.status).toBe('review');
    const { remarks } = await listed(manager, reward.id);
    expect(remarks.join()).toMatch(/mailbox of the referrer/);
    expect(remarks.join()).toMatch(/enquiry on 2025-03-04/);
    expect(remarks.join()).toMatch(/an account before/);
  });

  it('an introduction by staff on the day of the order', async () => {
    const r = await referrer();
    const manager = await staff('manager');
    const friend = await t.newUser();
    const f = await finished(friend, 9000);
    const record = (introducedOn: string) =>
      call(manager, 'POST', '/admin/introductions', {
        referrerEmail: r.email,
        friendEmail: friend.email,
        introducedOn,
        note: 'By phone',
      });
    await db
      .update(claimsTable)
      .set({ submittedAt: new Date('2026-12-10T08:00:00Z') })
      .where(eq(claimsTable.id, f.claimId));
    expect((await record('2026-12-11')).status).toBe(409);
    expect((await record('2026-12-10')).status).toBe(200);
    await evaluateRewards();
    expect((await rewardOf(friend.id)).holdReasons).toEqual(['order_day']);
    expect(await friendIntroductionOfClaim(f.claimId)).toMatchObject({
      orderUnclear: true,
    });
  });

  it('a conflict a case manager reports on a completed claim', async () => {
    const r = await referrer();
    const caseManager = await staff('case_manager');
    const f = await referred(r, 9000);
    await evaluateRewards();
    const res = await call(
      caseManager,
      'POST',
      `/api/admin/friend-referrals/claims/${f.claimId}/conflict`,
      { note: 'The client names somebody else' }
    );
    expect(res.status).toBe(200);
    expect((await rewardOf(f.id)).holdReasons).toEqual(['conflict']);
  });

  it('how many rewards there are in all', async () => {
    const manager = await staff('manager');
    const { body } = await call(manager, 'GET', '/admin/rewards?filter=all');
    expect(body.total).toBe(body.rewards.length);
    expect(body.total).toBeGreaterThan(0);
  });
});

describe('a friend on record, for the partner side', () => {
  const introduced = async () => {
    const r = await referrer();
    const friend = await t.newUser();
    await call(friend, 'POST', '/account/code', { code: r.code });
    return friend;
  };

  it('is known long before the refund', async () => {
    const r = await referrer();
    const draft = await t.draft();
    await call(draft.user, 'POST', '/account/code', { code: r.code });
    expect(await friendIntroductionOfClaim(draft.claimId)).toMatchObject({
      state: 'running',
      blocksPartner: true,
      settledOn: null,
      orderUnclear: false,
    });
    const nobody = await t.draft();
    expect(await friendIntroductionOfClaim(nobody.claimId)).toBeNull();
  });

  it('says when no reward can arise, so the partner counts', async () => {
    const friend = await introduced();
    const small = await finished(friend, 5000);
    await evaluateRewards();
    const state = async (id: string) => {
      const f = await friendIntroductionOfClaim(id);
      return [f?.state, f?.blocksPartner];
    };
    expect(await state(small.claimId)).toEqual(['no_reward', false]);
    // A second order can still earn one; a draft beside it is no order.
    const [second] = await db
      .insert(claimsTable)
      .values({
        userId: friend.id,
        claimType: 'own_refund',
        caseType: 'drv_refund',
        status: 'draft',
      } as never)
      .returning();
    expect(await state(small.claimId)).toEqual(['no_reward', false]);
    expect(await state(second.id)).toEqual(['running', true]);
    await db
      .update(claimsTable)
      .set({ status: 'submitted', submittedAt: new Date() })
      .where(eq(claimsTable.id, second.id));
    expect(await state(small.claimId)).toEqual(['running', true]);
    await db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, second.id));
    expect(await state(second.id)).toEqual(['no_reward', false]);
    // Money that did not arrive is not the end of the refund.
    await db
      .update(payoutReleases)
      .set({ receiptStatus: 'not_received' })
      .where(eq(payoutReleases.id, small.releaseId));
    expect(await state(small.claimId)).toEqual(['running', true]);
  });

  it('follows the reward', async () => {
    const manager = await staff('manager');
    const friend = await introduced();
    const { claimId } = await finished(friend, 9000);
    const now = () => friendIntroductionOfClaim(claimId);
    // Complete and high enough, the daily job has not run yet.
    expect(await now()).toMatchObject({ state: 'running' });
    await evaluateRewards();
    expect(await now()).toMatchObject({
      state: 'undecided',
      blocksPartner: true,
    });
    const { id } = await rewardOf(friend.id);
    await act(manager, id, 'approve', seen());
    expect(await now()).toMatchObject({
      state: 'approved',
      blocksPartner: true,
    });
    await act(manager, id, 'decline', { note: 'A partner came first' });
    expect(await now()).toMatchObject({
      state: 'declined',
      blocksPartner: false,
    });
  });

  it('reads through the transaction of the caller', async () => {
    const friend = await introduced();
    await db
      .transaction(async (tx: any) => {
        const [claim] = await tx
          .insert(claimsTable)
          .values({
            userId: friend.id,
            claimType: 'own_refund',
            caseType: 'drv_refund',
          } as never)
          .returning();
        expect(await friendIntroductionOfClaim(claim.id, tx)).toMatchObject({
          state: 'running',
        });
        // Before the migration: nothing on record, and the caller goes on.
        await tx.execute(
          sql`alter table shared.friend_referrals rename to friend_referrals_gone`
        );
        expect(await friendIntroductionOfClaim(claim.id, tx)).toBeNull();
        expect(
          await tx
            .select()
            .from(claimsTable)
            .where(eq(claimsTable.id, claim.id))
        ).toHaveLength(1);
        throw new Error('undo');
      })
      .catch((e: Error) => {
        if (e.message !== 'undo') throw e;
      });
  });

  it('answers for many claims with the same number of queries', async () => {
    const [a, b] = [await introduced(), await introduced()];
    const ids = [
      (await finished(a, 5000)).claimId,
      (await finished(b, 9000)).claimId,
      (await finished(await t.newUser(), 9000)).claimId,
    ];
    const queries = async (asked: string[]) => {
      let n = 0;
      const counting = (tx: any): any =>
        new Proxy(tx, {
          get: (o, k) => {
            if (k === 'select') n += 1;
            if (k === 'transaction')
              return (f: any) => o.transaction((x: any) => f(counting(x)));
            const v = o[k];
            return typeof v === 'function' ? v.bind(o) : v;
          },
        });
      const found = await friendIntroductionsOfClaims(asked, counting(db));
      return { n, found };
    };
    const one = await queries([ids[0]]);
    const all = await queries(ids);
    expect(all.n).toBe(one.n);
    expect(one.n).toBeGreaterThan(0);
    expect(
      Object.fromEntries([...all.found].map(([id, f]) => [id, f.state]))
    ).toEqual({ [ids[0]]: 'no_reward', [ids[1]]: 'running' });
    expect((await friendIntroductionsOfClaims([])).size).toBe(0);
  });

  it('is reported when the code comes after the partner', async () => {
    const told = vi.spyOn(partnerJoin, 'reportToPartners');
    const r = await referrer();
    const own = await t.draft();
    const other = await t.draft();
    await db
      .update(claimsTable)
      .set({ partner: 'phoebe' })
      .where(eq(claimsTable.id, own.claimId));
    // Only the address: it claims nothing yet.
    await introduceByCode({
      code: r.code,
      email: own.user.email,
      entry: 'reminder',
    });
    expect(told).not.toHaveBeenCalled();
    for (const p of [own.user, own.user, other.user])
      await call(p, 'POST', '/account/code', { code: r.code });
    expect(told.mock.calls.map(([, hold]) => hold)).toEqual([
      {
        claimId: own.claimId,
        reason: expect.stringMatching(/^A friend's referral .* has PHOEBE/i),
      },
    ]);
    // A problem there does not stop the introduction.
    told.mockRejectedValueOnce(new Error('down'));
    const second = await referrer();
    expect(
      (await call(own.user, 'POST', '/account/code', { code: second.code }))
        .status
    ).toBe(200);
    told.mockRestore();
  });
});

describe('a transfer made before the refund was cancelled', () => {
  const day = (shift: number) =>
    todayBerlin(new Date(Date.now() + shift * 86_400_000));
  /** Approved, then cancelled `ago` days ago, and noticed today. */
  async function ended(ago = 0) {
    const a = await approved();
    await db
      .update(friendRewards)
      .set({ decidedAt: new Date(Date.now() - 10 * 86_400_000) })
      .where(eq(friendRewards.id, a.id));
    await db
      .update(payoutReleases)
      .set({
        status: 'cancelled',
        updatedAt: new Date(Date.now() - ago * 86_400_000),
      })
      .where(eq(payoutReleases.id, a.f.releaseId));
    expect((await act(a.manager, a.id, 'settle', settleToday())).status).toBe(
      409
    );
    return a;
  }
  const late = (a: { manager: any; id: string }, body: object) =>
    act(a.manager, a.id, 'late-payment', body);

  it('is recorded with a reason, and then waits for a decision', async () => {
    const a = await ended(3);
    expect((await listed(a.manager, a.id)).late).toEqual({
      approvedOn: day(-10),
      goneOn: day(-3),
    });
    expect((await late(a, { settledOn: day(-5) })).status).toBe(400);
    expect(
      (await late(a, { settledOn: day(1), reason: 'Paid by hand' })).status
    ).toBe(400);
    expect(
      (await late(a, { settledOn: day(-5), reason: 'Paid by hand' })).status
    ).toBe(200);
    expect(await rewardOf(a.f.id)).toMatchObject({
      status: 'approved',
      settledOn: day(-5),
      settledBy: a.manager.id,
      settledNote: 'Paid by hand',
      decidedBy: a.manager.id,
      recovery: 'open',
    });
    // Still a task, also after the daily job, and on the list of open ones.
    await evaluateRewards();
    expect(await taskOf(a.id)).toMatchObject({
      status: 'open',
      title: 'Friend referral: get the reward back?',
    });
    const todo = await call(a.manager, 'GET', '/admin/rewards');
    expect(todo.body.rewards.map((x: any) => x.id)).toContain(a.id);
    const row = await listed(a.manager, a.id);
    expect(row).toMatchObject({ late: null, recovery: { state: 'open' } });
    expect(row.remarks).toHaveLength(1);
    expect(
      (await late(a, { settledOn: day(-5), reason: 'Twice' })).status
    ).toBe(409);

    const decide = (body: object) => act(a.manager, a.id, 'recovery', body);
    expect((await decide({ decision: 'keep' })).status).toBe(400);
    expect(
      (await decide({ decision: 'get_back', note: 'Asked by phone' })).status
    ).toBe(200);
    expect(
      (await decide({ decision: 'keep', note: 'Changed my mind' })).status
    ).toBe(409);
    expect((await taskOf(a.id)).status).toBe('done');
    expect(await rewardOf(a.f.id)).toMatchObject({
      recovery: 'get_back',
      recoveryNote: 'Asked by phone',
      recoveryBy: a.manager.id,
    });
    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, a.id));
    expect(logs.map((l: { action: string }) => l.action)).toEqual(
      expect.arrayContaining([
        'friend_reward_paid_late',
        'friend_reward_get_back',
      ])
    );
  });

  it('needs a confirmation in words when the day is not before it', async () => {
    const a = await ended(3);
    const body = { settledOn: day(-3), reason: 'Paid by hand' };
    const refused = await late(a, body);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain(day(-3));
    expect((await rewardOf(a.f.id)).status).toBe('held');
    expect((await late(a, { ...body, madeAnyway: 'x' })).status).toBe(400);
    expect(
      (await late(a, { ...body, madeAnyway: 'The bank sent it that day' }))
        .status
    ).toBe(200);
    expect((await rewardOf(a.f.id)).settledNote).toBe(
      'Paid by hand Made anyway: The bank sent it that day'
    );
  });

  it('also after the approval was taken back', async () => {
    const a = await approved();
    await act(a.manager, a.id, 'decline', { note: 'Taken back' });
    const body = { settledOn: day(-1), reason: 'Paid by hand' };
    // The refund is still there: approve it again instead.
    expect((await late(a, body)).status).toBe(409);
    await withdraw(a.f);
    expect((await late(a, body)).status).toBe(200);
    expect((await rewardOf(a.f.id)).recovery).toBe('open');
  });

  it('not without an earlier approval, nor by a case manager', async () => {
    const r = await referrer();
    const manager = await staff('manager');
    const f = await referred(r, 9000);
    await evaluateRewards();
    const { id } = await rewardOf(f.id);
    await cancelRefund(f.releaseId);
    await evaluateRewards();
    const body = {
      settledOn: day(-1),
      reason: 'Paid by hand',
      madeAnyway: 'Really',
    };
    expect((await late({ manager, id }, body)).status).toBe(409);
    expect((await listed(manager, id)).late).toBeNull();
    const a = await ended(3);
    const caseManager = await staff('case_manager');
    expect((await late({ manager: caseManager, id: a.id }, body)).status).toBe(
      403
    );
  });
});

it('a privacy request lists the referrals, without the other person', async () => {
  const r = await referrer();
  const manager = await staff('manager');
  const f = await referred(r, 9000);
  const gone = `nobody-${f.email}`;
  await introduceByCode({ code: r.code, email: gone, entry: 'reminder' });
  await evaluateRewards();
  const viewer = { id: manager.id, role: 'manager' } as never;
  const recordsOf = async (who: { userId?: string; personEmail: string }) => {
    const [row] = await db
      .insert(privacyRequests)
      .values({
        kind: 'access',
        personName: 'Ana Specimen',
        receivedOn: '2027-01-01',
        receivedVia: 'email',
        responseDueOn: '2027-02-01',
        ...who,
      } as never)
      .returning();
    const records = await PrivacyRequestsService.linkedRecords(row.id, viewer);
    await db.delete(privacyRequests).where(eq(privacyRequests.id, row.id));
    return records;
  };
  const mine = await recordsOf({ userId: r.id, personEmail: r.email });
  expect(mine.counts.friendReferrals).toBe(2);
  expect(mine.friendCode).toBe(r.code);
  expect(mine.friendReferrals[0]).toMatchObject({
    role: 'referrer',
    reward: { status: 'review', amountCents: 5000 },
  });
  expect(JSON.stringify(mine)).not.toContain(f.email);
  const theirs = await recordsOf({ userId: f.id, personEmail: f.email });
  expect(theirs.friendReferrals).toMatchObject([
    { role: 'friend', reward: null },
  ]);
  expect(JSON.stringify(theirs)).not.toContain(r.email);
  // Somebody who never had an account.
  expect((await recordsOf({ personEmail: gone })).counts.friendReferrals).toBe(
    1
  );
});
