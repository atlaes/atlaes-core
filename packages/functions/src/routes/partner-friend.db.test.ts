/** Partners and friend referrals together, through the routes. */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { claimsTable } from '../drizzle/schema/claims';
import {
  friendCodes,
  friendReferrals,
  friendRewards,
} from '../drizzle/schema/friend-referrals';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { partners, refundIntroductions } from '../drizzle/schema/partners';
import { payoutReleases } from '../drizzle/schema/payout';
import { serviceEvents } from '../drizzle/schema/service-events';
import { partnerIntroductions, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { ClaimsApplicationService } from '../services/claims-application';
import {
  addIntroduction,
  introduceByCode,
  linkFriends,
} from '../services/friend-referrals/introductions';
import {
  evaluateRewards,
  runFriendReferralsDaily,
} from '../services/friend-referrals/rewards';
import { clearOpsSettingsCache } from '../services/ops-settings';
import * as holds from '../services/partner-holds';
import { recordIntroduction } from '../services/partner-introductions';
import { refreshPartnerRegister } from '../services/partner-register-store';
import {
  currentQuarter,
  parseQuarter,
  partnerReport,
} from '../services/partner-report';
import { setPartnerByStaff } from '../services/partners';
import { gprOrders } from '../test/gpr-order';
import { AuthService } from '../utils/auth';
import { db } from '../utils/db';
import { accountFriends, adminFriends } from './friend-referrals';
import partnerRegisterAdmin from './partner-register-admin';
import partnersAdmin from './partners-admin';

const t = gprOrders('partner-friend');
const app = new Hono()
  .route('/account', accountFriends)
  .route('/api/admin/friend-referrals', adminFriends)
  .route('/api/admin/partners', partnerRegisterAdmin)
  .route('/api/admin/partners', partnersAdmin);
type Person = { id: string; email: string; admin?: boolean };
let manager: Person;
let caseManager: Person;

const call = async (
  who: Person,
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
const staff = async (role: 'manager' | 'case_manager') => {
  const u = await t.newUser('admin');
  await db.insert(staffRoles).values({ userId: u.id, role });
  return { ...u, admin: true };
};

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
let codes = 0;
async function referrer() {
  const user = await t.newUser();
  codes += 1;
  const code = `PFTEST${LETTERS[Math.floor(codes / 23)]}${LETTERS[codes % 23]}`;
  await db.insert(friendCodes).values({ userId: user.id, code });
  return { ...user, code };
}
const enter = async (friend: Person, r: { code: string }) =>
  expect(
    (await call(friend, 'POST', '/account/code', { code: r.code })).status
  ).toBe(200);
const order = async (user: Person, partner: string | null): Promise<string> =>
  (
    await ClaimsApplicationService.createClaim(
      user.id,
      undefined,
      'drv_refund',
      partner
        ? {
            touches: [
              {
                at: new Date().toISOString(),
                utmSource: partner,
                landingPage: '/',
              },
            ],
          }
        : null
    )
  ).id;
/** Ordered, and with `eur` the refund is paid out in full. */
async function progress(claimId: string, eur?: number) {
  await db
    .update(claimsTable)
    .set({ submittedAt: new Date(), status: eur ? 'completed' : 'submitted' })
    .where(eq(claimsTable.id, claimId));
  if (!eur) return;
  await db.insert(payoutReleases).values({
    claimId,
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
  } as never);
}

const tasks = async (claimId: string) =>
  (
    await db
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claimId),
          eq(staffTasks.type, 'partner_conflict')
        )
      )
  ).map((x: { status: string }) => x.status);
const openHolds = async (claimId: string) =>
  (await holds.holdsOf(claimId)).filter((h) => !h.resolvedAt);
/** Orders of a partner in this quarter: all of them, and those counted. */
const report = async (partner: string) => {
  const row = (await partnerReport(parseQuarter(currentQuarter())!)).rows.find(
    (r) => r.partner === partner
  );
  return [row?.orders ?? 0, row?.ordersCounted ?? 0];
};
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const rewardOf = async (userId: string) =>
  (
    await db
      .select()
      .from(friendRewards)
      .where(eq(friendRewards.friendUserId, userId))
  )[0];
const introductions = (userId: string) =>
  db
    .select()
    .from(friendReferrals)
    .where(eq(friendReferrals.friendUserId, userId));
const decide = (claimId: string, body: object, who = manager) =>
  call(
    who,
    'POST',
    `/api/admin/partners/claims/${claimId}/conflict/decide`,
    body
  );
const shown = async (claimId: string) =>
  (
    await call(
      manager,
      'GET',
      `/api/admin/partners/claims/${claimId}/attribution`
    )
  ).body.attribution;
const reward = (id: string, what: string, body: object) =>
  call(
    manager,
    'POST',
    `/api/admin/friend-referrals/rewards/${id}/${what}`,
    body
  );
const correct = (claimId: string) =>
  setPartnerByStaff(
    claimId,
    {
      partner: 'phoebe',
      placement: null,
      reason: 'E-mail of the partner',
      evidence: null,
      introducedOn: '2026-01-05',
    },
    manager.id
  );

/** Partner first, then a friend's code, ordered. */
async function both(partner: string, eur?: number) {
  const user = await t.newUser();
  const claimId = await order(user, partner);
  expect((await claimOf(claimId)).partner).toBe(partner);
  await enter(user, await referrer());
  await progress(claimId, eur);
  return { user, claimId };
}

beforeAll(async () => {
  manager = await staff('manager');
  caseManager = await staff('case_manager');
});
beforeEach(async () => {
  const value = { enabled: true };
  await db
    .insert(opsSettings)
    .values({ key: 'friend_referrals', value })
    .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
  clearOpsSettingsCache();
});
afterAll(async () => {
  await db.delete(opsSettings).where(eq(opsSettings.key, 'friend_referrals'));
  clearOpsSettingsCache();
  await db
    .delete(staffTasks)
    .where(inArray(staffTasks.type, ['friend_reward', 'partner_conflict']));
  await db.delete(friendRewards);
  await db.delete(friendReferrals);
  await db.delete(friendCodes);
  await db
    .delete(serviceEvents)
    .where(
      inArray(serviceEvents.event, ['referral_made', 'referral_reward_owed'])
    );
  await db
    .delete(partnerIntroductions)
    .where(sql`${partnerIntroductions.email} like 'partner-friend-%'`);
  await db.delete(partners).where(eq(partners.id, 'joinpartner'));
  await refreshPartnerRegister(true);
  await t.cleanUp();
});

describe('one conflict, one task, and the refund counts for nobody', () => {
  it('friend first, then an order through a partner', async () => {
    const user = await t.newUser();
    await enter(user, await referrer());
    const [all, counted] = await report('creet');
    const claimId = await order(user, 'creet');
    await progress(claimId);
    expect(await openHolds(claimId)).toHaveLength(1);
    expect(await tasks(claimId)).toEqual(['open']);
    expect(await report('creet')).toEqual([all + 1, counted]);
  });

  it('partner first, then the code of a friend', async () => {
    const [all, counted] = await report('creet');
    const { claimId } = await both('creet');
    expect(await openHolds(claimId)).toHaveLength(1);
    expect(await tasks(claimId)).toEqual(['open']);
    expect(await report('creet')).toEqual([all + 1, counted]);
  });

  it('a code from a public form, confirmed later', async () => {
    const r = await referrer();
    const user = await t.newUser();
    const claimId = await order(user, 'creet');
    await introduceByCode({
      code: r.code,
      email: user.email,
      entry: 'reminder',
    });
    // Anybody can type an address: nothing happens yet.
    expect(await openHolds(claimId)).toHaveLength(0);
    await enter(user, r);
    expect(await tasks(claimId)).toEqual(['open']);
  });

  it('an introduction connected with the account later', async () => {
    const r = await referrer();
    const email = `later-${r.email}`;
    await db.transaction((tx: any) =>
      addIntroduction(tx, {
        referrerId: r.id,
        email,
        entry: 'staff',
        introducedAt: new Date(),
      })
    );
    const user = await t.newUser();
    const claimId = await order(user, 'creet');
    await db.update(users).set({ email }).where(eq(users.id, user.id));
    expect(await openHolds(claimId)).toHaveLength(0);
    await linkFriends();
    expect(await openHolds(claimId)).toHaveLength(1);
    expect(await tasks(claimId)).toEqual(['open']);
  });

  const add = (_: string, email: string) =>
    recordIntroduction(
      {
        email,
        partner: 'afarly',
        placement: null,
        channel: 'manual',
        introducedOn: '2026-01-05',
        reference: null,
        evidence: null,
      },
      manager.id
    );
  it.each([
    ['an approved reward, then a correction', correct, false],
    ['a paid reward, then a correction', correct, true],
    ['an approved reward, then an introduction on file', add, false],
    ['a paid reward, then an introduction on file', add, true],
  ])('%s', async (_, name, paid) => {
    const user = await t.newUser();
    await enter(user, await referrer());
    const claimId = await order(user, null);
    await progress(claimId, 9000);
    await evaluateRewards();
    const { id } = await rewardOf(user.id);
    await reward(id, 'approve', { note: null, seenReasons: [] });
    if (paid)
      await reward(id, 'settle', {
        settledOn: new Date().toISOString().slice(0, 10),
      });
    expect(await rewardOf(user.id)).toMatchObject({
      status: 'approved',
      settledOn: paid ? expect.any(String) : null,
    });
    const before = await claimOf(claimId);
    await name(claimId, user.email);
    const after = await claimOf(claimId);
    expect(after.partner).not.toBeNull();
    expect([after.status, after.workflowState]).toEqual([
      before.status,
      before.workflowState,
    ]);
    expect(await tasks(claimId)).toEqual(['open']);
    if (!paid) return;
    // Paid already: only the friend can count.
    const refused = await decide(claimId, {
      resolution: 'Partner was first',
      counts: 'partner',
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('paid');
    expect(await tasks(claimId)).toEqual(['open']);
  });

  it('repeating the check opens no second task', async () => {
    const { claimId } = await both('creet', 9000);
    for (let i = 0; i < 3; i++) await runFriendReferralsDaily(() => {});
    const all = await holds.holdsOf(claimId);
    expect(all).toHaveLength(1);
    expect(all[0].reason.split('\n')).toHaveLength(1);
    expect(await tasks(claimId)).toEqual(['open']);
  });

  it('the daily check finds a conflict that was not reported', async () => {
    const failing = vi
      .spyOn(holds, 'openPartnerHold')
      .mockRejectedValue(new Error('down'));
    const { user, claimId } = await both('creet');
    failing.mockRestore();
    // The code was taken all the same.
    expect(await introductions(user.id)).toHaveLength(1);
    expect(await openHolds(claimId)).toHaveLength(0);
    await runFriendReferralsDaily(() => {});
    expect(await tasks(claimId)).toEqual(['open']);
  });
});

describe('the decision', () => {
  it('has to say who counts, and is for managers', async () => {
    const { claimId } = await both('creet');
    const text = { resolution: 'Looked at both' };
    expect((await decide(claimId, text)).status).toBe(400);
    expect(
      (await decide(claimId, { ...text, counts: 'partner' }, caseManager))
        .status
    ).toBe(403);
    expect(await tasks(claimId)).toEqual(['open']);
    // Without a friend on record there is nothing to choose.
    const plain = await order(await t.newUser(), 'creet');
    await call(
      caseManager,
      'POST',
      `/api/admin/partners/claims/${plain}/conflict`,
      { reason: 'An older e-mail exists' }
    );
    expect((await decide(plain, { ...text, counts: 'friend' })).status).toBe(
      409
    );
    expect((await decide(plain, text)).status).toBe(200);
  });

  it('a case manager reports it on a closed case, and decides nothing', async () => {
    const claimId = await order(await t.newUser(), 'creet');
    await progress(claimId, 9000);
    const path = `/api/admin/partners/claims/${claimId}/conflict`;
    const sent = await call(caseManager, 'POST', path, {
      reason: 'An older e-mail exists',
    });
    expect(sent.status).toBe(200);
    expect(await tasks(claimId)).toEqual(['open']);
    const text = { resolution: 'Creet stays' };
    expect((await decide(claimId, text, caseManager)).status).toBe(403);
    expect(await openHolds(claimId)).toHaveLength(1);
    expect((await decide(claimId, text)).status).toBe(200);
  });

  it('for the partner declines the reward and counts at once', async () => {
    const [all, counted] = await report('creet');
    const { user, claimId } = await both('creet', 9000);
    await evaluateRewards();
    const held = await rewardOf(user.id);
    expect(held.holdReasons).toEqual(['partner']);
    expect(await report('creet')).toEqual([all + 1, counted]);
    const before = await claimOf(claimId);
    const answer = await decide(claimId, {
      resolution: 'The link came first',
      counts: 'partner',
    });
    expect(answer.status).toBe(200);
    expect(await rewardOf(user.id)).toMatchObject({
      status: 'declined',
      decisionNote: 'The partner counts: The link came first',
      decidedBy: manager.id,
    });
    expect(await tasks(claimId)).toEqual(['done']);
    expect(await report('creet')).toEqual([all + 1, counted + 1]);
    expect(await claimOf(claimId)).toEqual(before);
    expect(await shown(claimId)).toMatchObject({
      friend: { state: 'declined', blocksPartner: false },
      conflicts: [{ counts: 'partner' }],
    });
    // The reward is opened again: the question is back as well.
    await reward(held.id, 'reopen', { note: 'Declined by mistake' });
    expect(await report('creet')).toEqual([all + 1, counted]);
    expect(await openHolds(claimId)).toHaveLength(1);
    expect(await tasks(claimId)).toContain('open');
  });

  it('for the partner withdraws the introduction before a reward', async () => {
    const [all, counted] = await report('creet');
    const { user, claimId } = await both('creet');
    const answer = await decide(claimId, {
      resolution: 'The link came first',
      counts: 'partner',
    });
    expect(answer.status).toBe(200);
    const rows = await introductions(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].voidReason).toBe('The partner counts: The link came first');
    expect(await report('creet')).toEqual([all + 1, counted + 1]);
    expect(await tasks(claimId)).toEqual(['done']);
    // Nor does a finished refund bring the friend back.
    await progress(claimId, 9000);
    await runFriendReferralsDaily(() => {});
    expect(await rewardOf(user.id)).toBeUndefined();
    expect(await report('creet')).toEqual([all + 1, counted + 1]);
  });

  it('for the friend keeps the refund from the partner', async () => {
    const [all, counted] = await report('creet');
    const { user, claimId } = await both('creet', 9000);
    await evaluateRewards();
    await decide(claimId, { resolution: 'Friend was first', counts: 'friend' });
    expect(await report('creet')).toEqual([all + 1, counted]);
    // Decided: the daily check does not ask again.
    await runFriendReferralsDaily(() => {});
    expect(await tasks(claimId)).toEqual(['done']);
    expect(await shown(claimId)).toMatchObject({
      partner: 'creet',
      friend: { state: 'undecided', blocksPartner: true },
      conflicts: [{ counts: 'friend' }],
    });
    // The approval still needs the word that no partner is paid.
    const { id } = await rewardOf(user.id);
    const seen = { note: 'Friend was first', seenReasons: ['partner'] };
    expect((await reward(id, 'approve', seen)).status).toBe(400);
    expect(
      (await reward(id, 'approve', { ...seen, partnerNotPaid: true })).status
    ).toBe(200);
    expect(await report('creet')).toEqual([all + 1, counted]);
    // Another partner is another question.
    await correct(claimId);
    expect(await openHolds(claimId)).toHaveLength(1);
  });

  it('counts a refund that can earn no reward for the partner', async () => {
    const [all, counted] = await report('creet');
    const { claimId } = await both('creet', 5000);
    expect((await shown(claimId)).friend).toMatchObject({
      state: 'no_reward',
      blocksPartner: false,
    });
    // The question from before is still open; no choice is needed now.
    expect((await decide(claimId, { resolution: 'Too small' })).status).toBe(
      200
    );
    expect(await report('creet')).toEqual([all + 1, counted + 1]);
    await runFriendReferralsDaily(() => {});
    expect(await tasks(claimId)).toEqual(['done']);
  });

  it('a reward declined or an introduction withdrawn by itself', async () => {
    const [all, counted] = await report('creet');
    const a = await both('creet', 9000);
    await evaluateRewards();
    await reward((await rewardOf(a.user.id)).id, 'decline', {
      note: 'Not a new client',
    });
    const b = await both('creet');
    const [i] = await introductions(b.user.id);
    await call(
      manager,
      'POST',
      `/api/admin/friend-referrals/introductions/${i.id}/withdraw`,
      { reason: 'A mistake' }
    );
    // The open question stays visible until a manager settles it.
    expect(await report('creet')).toEqual([all + 2, counted]);
    for (const { claimId } of [a, b]) {
      expect(await tasks(claimId)).toEqual(['open']);
      await decide(claimId, { resolution: 'Friend is out' });
    }
    expect(await report('creet')).toEqual([all + 2, counted + 2]);
  });
});

describe('the platform', () => {
  it('takes orders before the tables of the friends exist', async () => {
    const user = await t.newUser();
    const rename = (from: string, to: string) =>
      db.execute(sql.raw(`alter table shared.${from} rename to ${to}`));
    await rename('friend_referrals', 'friend_referrals_gone');
    let claimId: string;
    try {
      claimId = await order(user, 'creet');
      expect((await shown(claimId)).friend).toBeNull();
      await report('creet');
    } finally {
      await rename('friend_referrals_gone', 'friend_referrals');
    }
    const [row] = await db
      .select()
      .from(refundIntroductions)
      .where(eq(refundIntroductions.claimId, claimId));
    expect(row.partner).toBe('creet');
  });

  it('names a partner that was added a moment ago', async () => {
    await refreshPartnerRegister(true);
    await db
      .insert(partners)
      .values({ id: 'joinpartner', label: 'Join Partner Ltd', kind: 'paid' });
    const user = await t.newUser();
    const r = await referrer();
    const claimId = await order(user, null);
    await db
      .update(claimsTable)
      .set({ partner: 'joinpartner' })
      .where(eq(claimsTable.id, claimId));
    // The copy in memory is older than its minute.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    await enter(user, r);
    clock.mockRestore();
    expect((await openHolds(claimId))[0].reason).toContain('Join Partner Ltd');
  });
});
