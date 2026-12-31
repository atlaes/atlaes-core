/** Friend referrals (0151) through the routes, against PostgreSQL. */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { claimsTable } from '../drizzle/schema/claims';
import {
  friendCodes,
  friendReferrals,
  friendRewards,
} from '../drizzle/schema/friend-referrals';
import { leads } from '../drizzle/schema/leads';
import { payoutReleases } from '../drizzle/schema/payout';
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
import { friendRewardOfClaim } from '../services/friend-referrals/views';
import { todayBerlin } from '../services/payout-flow/deadlines';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { gprOrders } from '../test/gpr-order';
import { AuthService } from '../utils/auth';
import { db } from '../utils/db';
import auth from './auth';
import eligibilityLeads from './eligibility-leads';
import { accountFriends, adminFriends } from './friend-referrals';

const t = gprOrders('friends');
const app = new Hono()
  .route('/account', accountFriends)
  .route('/admin', adminFriends)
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
  over: Partial<typeof claimsTable.$inferInsert> = {}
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
        accountNumber: '000011112222',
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
  const own = await finished(user, 3000);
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
    expect(await eventsOf(r.id)).toEqual(['referral_made', 'referral_offered']);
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
    expect(await friendRewardOfClaim(f.claimId)).toBe('held');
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
