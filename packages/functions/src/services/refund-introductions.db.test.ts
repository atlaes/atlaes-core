import fs from 'fs';
import path from 'path';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  friendReferrals,
  friendRewards,
} from '../drizzle/schema/friend-referrals';
import { leads } from '../drizzle/schema/leads';
import {
  refundIntroductionChanges,
  refundIntroductions,
  refundMilestones,
} from '../drizzle/schema/partners';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import {
  auditLogs,
  documents,
  partnerIntroductions,
  users,
} from '../drizzle/schema/shared';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import { db } from '../utils/db';
import { ClaimsApplicationService } from './claims-application';
import { addIntroduction } from './friend-referrals/introductions';
import { holdsOf, resolvePartnerHold } from './partner-holds';
import { parseQuarter, partnerReport } from './partner-report';
import {
  importLegacySheet,
  recordIntroduction,
  type StaffIntroduction,
} from './partner-introductions';
import {
  claimAttribution,
  inheritPartnerFromLeads,
  setPartnerByStaff,
} from './partners';
import {
  captureMilestones,
  milestonesView,
  runMilestonesDaily,
} from './refund-milestones';

// One introduction per refund, and its milestones (launch task 139).
const stamp = Date.now();
const mail = (who: string) => `test-refintro-${who}-${stamp}@example.com`;
const mine = `test-refintro-%-${stamp}@example.com`;
const all: string[] = [];
let actor: string;

async function person(who: string): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: mail(who),
      emailVerified: true,
      authProvider: 'magic_link',
      role: 'user',
    })
    .returning();
  all.push(u.id);
  return u.id;
}
const order = async (
  userId: string,
  attribution: Record<string, unknown> | null = null,
  caseType: 'drv_refund' | 'vbl_refund' = 'drv_refund'
): Promise<string> =>
  (
    await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      caseType,
      attribution
    )
  ).id;
const introduce = (who: string, o: Partial<StaffIntroduction>) =>
  recordIntroduction(
    {
      email: mail(who),
      partner: 'afarly',
      placement: null,
      channel: 'manual',
      introducedOn: '2026-01-05',
      reference: null,
      evidence: null,
      ...o,
    },
    actor
  );
const claimOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
const visit = (utmSource: string, at: string) => ({
  touches: [{ at, utmSource, landingPage: '/' }],
});

beforeAll(async () => {
  actor = await person('actor');
});
afterAll(async () => {
  const own = db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(inArray(claimsTable.userId, all));
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, own));
  await db.delete(payoutReleases).where(inArray(payoutReleases.claimId, own));
  await db.delete(payoutDecisions).where(inArray(payoutDecisions.claimId, own));
  await db.delete(claimsTable).where(inArray(claimsTable.userId, all));
  await db.delete(documents).where(inArray(documents.userId, all));
  await db
    .delete(partnerIntroductions)
    .where(sql`${partnerIntroductions.email} like ${mine}`);
  await db.delete(leads).where(sql`${leads.email} like ${mine}`);
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

describe('one introduction per refund', () => {
  it('credits an enquiry from years ago, at sign-up and at the order', async () => {
    await db.insert(leads).values({
      type: 'claim-lead',
      email: mail('old'),
      partner: 'creet',
      placement: 'creet',
      attribution: {
        touches: [{ utmSource: 'creet' }],
        resolution: {
          partner: 'creet',
          touchIndex: 0,
          matchedBy: 'utm_source',
        },
      },
      createdAt: new Date('2024-02-03T09:00:00Z'),
    });
    const user = await person('old');
    await inheritPartnerFromLeads(user, mail('old'));
    const claim = await order(
      user,
      visit('allaboutberlin', '2026-12-01T08:00:00Z')
    );
    const view = (await claimAttribution(claim))!;
    expect(view).toMatchObject({ partner: 'creet', conflicts: [] });
    expect(view.introduction).toMatchObject({
      partner: 'creet',
      introducedAt: '2024-02-03T09:00:00.000Z',
      signals: [{ partner: 'allaboutberlin', result: 'later' }],
    });
  });

  it('gives an earlier documented introduction the refund, once', async () => {
    const user = await person('early');
    const claim = await order(user, visit('creet', '2026-06-01T10:00:00Z'));
    const saved = await introduce('early', { introducedOn: '2026-05-01' });
    expect(saved).toMatchObject({
      outcome: 'replaced',
      currentPartner: 'creet',
    });
    expect((await claimOf(claim)).partner).toBe('afarly');
    const [account] = await db.select().from(users).where(eq(users.id, user));
    expect(account.partner).toBe('afarly');
    const changes = await db
      .select()
      .from(refundIntroductionChanges)
      .where(eq(refundIntroductionChanges.claimId, claim));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      actorId: actor,
      previous: {
        partner: 'creet',
        introducedAt: '2026-06-01T10:00:00.000Z',
      },
      next: { partner: 'afarly' },
    });
    // A later one changes nothing but is kept.
    expect(
      await introduce('early', {
        partner: 'phoebe',
        introducedOn: '2026-12-01',
      })
    ).toMatchObject({ outcome: 'conflict', currentPartner: 'afarly' });
    const view = (await claimAttribution(claim))!;
    expect(view.partner).toBe('afarly');
    expect(view.introduction.signals.map((s) => s.result)).toEqual([
      'replaced',
      'later',
    ]);
    expect(view.conflicts).toEqual([]);
    // A second claim for the same refund has the same one.
    const second = await order(user, visit('creet', '2026-12-05T10:00:00Z'));
    expect((await claimAttribution(second))!.introduction).toMatchObject({
      partner: 'afarly',
      introducedAt: '2026-05-01T12:00:00.000Z',
    });
  });

  it('an imported row with a website alone replaces nobody', async () => {
    const user = await person('import-site');
    const claim = await order(user, visit('creet', '2026-06-01T10:00:00Z'));
    const csv = `Received,Email,Page referrer,utm_source\n2026-02-01T09:00:00Z,${mail('import-site')},https://expatica.com/,\n`;
    const done = await importLegacySheet(csv, 'leads', {
      dryRun: false,
      actorId: actor,
    });
    expect(done.accounts).toMatchObject({ conflict: 1, replaced: 0 });
    expect(Object.values(done.accounts).every(Number.isInteger)).toBe(true);
    expect((await claimOf(claim)).partner).toBe('creet');
  });

  it('leaves an older imported row to a manager, and only once', async () => {
    const user = await person('import');
    const claim = await order(user, visit('creet', '2026-06-01T10:00:00Z'));
    const csv = `Received,Email,Landing page,utm_source\n2026-02-01T09:00:00Z,${mail('import')},https://www.germanypensionrefund.com/,allaboutberlin\n`;
    const run = () =>
      importLegacySheet(csv, 'leads', { dryRun: false, actorId: actor });
    // The check before the import names the claim and changes nothing.
    const listed = [
      {
        row: 2,
        email: mail('import'),
        claimId: claim,
        from: 'creet',
        to: 'allaboutberlin',
        result: 'conflict',
      },
    ];
    const dry = await importLegacySheet(csv, 'leads', {
      dryRun: true,
      actorId: actor,
    });
    expect(dry.claims).toEqual(listed);
    expect(dry.accounts.conflict).toBe(1);
    expect(await holdsOf(claim)).toHaveLength(0);
    const first = await run();
    expect(first.accounts.conflict).toBe(1);
    expect(first.claims).toEqual(listed);
    expect((await claimOf(claim)).partner).toBe('creet');
    const [hold] = await holdsOf(claim);
    expect(hold).toMatchObject({ source: 'system', resolvedAt: null });
    await resolvePartnerHold(claim, 'Creet stays', actor);
    expect((await run()).imported).toBe(0);
    expect(await holdsOf(claim)).toHaveLength(1);
    // Decided for this refund: a further claim does not ask again.
    const second = await order(user);
    expect(await holdsOf(second)).toHaveLength(0);
    expect((await claimOf(second)).partner).toBe('creet');
  });

  it('an import names the claims whose partner it replaces', async () => {
    const user = await person('import-tag');
    const claim = await order(user, {
      touches: [
        {
          at: '2026-05-01T10:00:00Z',
          referrer: 'expatica.com',
          landingPage: '/',
        },
      ],
    });
    // As a claim from before the table.
    await db
      .delete(refundIntroductions)
      .where(eq(refundIntroductions.claimId, claim));
    const csv = `Received,Email,Landing page,utm_source\n2026-02-01T09:00:00Z,${mail('import-tag')},https://www.germanypensionrefund.com/,creet\n`;
    const run = (dryRun: boolean) =>
      importLegacySheet(csv, 'leads', { dryRun, actorId: actor });
    const listed = [
      {
        row: 2,
        email: mail('import-tag'),
        claimId: claim,
        from: 'expatica',
        to: 'creet',
        result: 'replaced',
      },
    ];
    const dry = await run(true);
    expect(dry.claims).toEqual(listed);
    expect(dry.accounts.replaced).toBe(1);
    expect((await claimOf(claim)).partner).toBe('expatica');
    expect(
      await db
        .select()
        .from(refundIntroductions)
        .where(eq(refundIntroductions.claimId, claim))
    ).toHaveLength(0);

    const done = await run(false);
    expect(done.claims).toEqual(listed);
    expect(done.accounts.replaced).toBe(1);
    expect((await claimOf(claim)).partner).toBe('creet');
    expect((await run(false)).claims).toEqual([]);
  });

  it('does not credit an introduction made after the order', async () => {
    const user = await person('after');
    const claim = await order(user);
    await db
      .update(claimsTable)
      .set({ submittedAt: new Date('2026-03-01T10:00:00Z') })
      .where(eq(claimsTable.id, claim));
    expect(
      (await introduce('after', { introducedOn: '2026-03-02' })).outcome
    ).toBe('after_order');
    expect((await claimOf(claim)).partner).toBeNull();
    expect(
      (await introduce('after', { introducedOn: '2026-02-02' })).outcome
    ).toBe('applied');
    expect((await claimOf(claim)).partner).toBe('afarly');
  });

  it('gives way from a website alone to a tagged visit', async () => {
    const user = await person('website');
    const site = (at: string) => ({
      touches: [{ at, referrer: 'expatica.com', landingPage: '/' }],
    });
    const first = await order(user, site('2026-05-01T10:00:00Z'));
    expect((await claimAttribution(first))!.introduction).toMatchObject({
      partner: 'expatica',
      matchedBy: 'referrer_domain',
    });
    const second = await order(user, visit('creet', '2026-06-01T10:00:00Z'));
    expect((await claimAttribution(second))!.introduction).toMatchObject({
      partner: 'creet',
      matchedBy: 'utm_source',
    });
    const [account] = await db.select().from(users).where(eq(users.id, user));
    expect(account.partner).toBe('creet');
    // Another website later changes nothing.
    const third = await order(user, site('2026-07-01T10:00:00Z'));
    expect((await claimOf(third)).partner).toBe('creet');
  });

  it('corrects one refund, not a survivor claim or another service', async () => {
    const user = await person('staff');
    const one = await order(user, visit('creet', '2026-06-01T10:00:00Z'));
    const two = await order(user);
    const survivor = await order(user);
    await db
      .update(claimsTable)
      .set({ claimType: 'surviving_spouse' })
      .where(eq(claimsTable.id, survivor));
    const vbl = await order(user, null, 'vbl_refund');
    // As claims from before the table.
    await db
      .delete(refundIntroductions)
      .where(inArray(refundIntroductions.claimId, [one, two, survivor, vbl]));

    const view = await setPartnerByStaff(
      one,
      {
        partner: 'phoebe',
        placement: null,
        reason: 'E-mail from the partner',
        evidence: 'P-1',
        introducedOn: '2026-04-01',
      },
      actor
    );
    expect(view!.introduction).toMatchObject({
      partner: 'phoebe',
      origin: 'staff',
      reference: 'P-1',
    });
    const partnerOf = async (id: string) => (await claimOf(id)).partner;
    expect(await partnerOf(two)).toBe('phoebe');
    expect(await partnerOf(survivor)).toBe('creet');
    expect(await partnerOf(vbl)).toBe('creet');
    expect((await claimAttribution(survivor))!.introduction).toMatchObject({
      partner: 'creet',
      origin: 'visit',
    });
    // A manager's decision is not overruled by an earlier record.
    await introduce('staff', { introducedOn: '2026-01-01' });
    expect(await partnerOf(one)).toBe('phoebe');
    expect(await holdsOf(one)).toHaveLength(1);
    // The next claim of this refund follows the refund, not the account.
    expect(await partnerOf(await order(user))).toBe('phoebe');
  });
});

const joined = (user: string, at: string) =>
  db
    .update(users)
    .set({ createdAt: new Date(at) })
    .where(eq(users.id, user));

describe('the partner report after a correction', () => {
  // A quarter that no other test uses.
  const range = parseQuarter('2019-Q1')!;
  const count = async (partner: string) => {
    const r = await partnerReport(range);
    const { persons, personsCounted, orders, ordersCounted } = r.rows.find(
      (x) => x.partner === partner
    )!;
    return [persons, personsCounted, orders, ordersCounted];
  };
  const total = async () => (await partnerReport(range)).totals.persons;
  const ordered = async (user: string, partner: string) => {
    await joined(user, '2019-01-10T10:00:00Z');
    const claim = await order(user, visit(partner, '2019-01-10T10:00:00Z'));
    await db
      .update(claimsTable)
      .set({
        status: 'submitted',
        createdAt: new Date('2019-01-20T10:00:00Z'),
        submittedAt: new Date('2019-02-01T10:00:00Z'),
      })
      .where(eq(claimsTable.id, claim));
    return claim;
  };
  const correct = (claim: string, partner: string | null) =>
    setPartnerByStaff(
      claim,
      {
        partner,
        placement: null,
        reason: 'Checked with the partner',
        evidence: 'P-2',
        introducedOn: partner ? '2019-01-05' : null,
      },
      actor
    );

  it('counts nobody for the old partner after "no partner"', async () => {
    const user = await person('rep-none');
    const claim = await ordered(user, 'creet');
    expect(await count('creet')).toEqual([1, 1, 1, 1]);
    await correct(claim, null);
    expect(await count('creet')).toEqual([0, 0, 0, 0]);
    expect(await total()).toBe(0);
  });

  it('moves person and order together, also with a VBL claim', async () => {
    const user = await person('rep-move');
    const claim = await ordered(user, 'creet');
    const vbl = await order(user, null, 'vbl_refund');
    await correct(claim, 'phoebe');
    expect((await claimOf(vbl)).partner).toBe('creet');
    expect(await count('creet')).toEqual([0, 0, 0, 0]);
    expect(await count('phoebe')).toEqual([1, 1, 1, 1]);
    expect(await total()).toBe(1);
    await correct(claim, null);
  });

  it('counts two claims for one refund once, a survivor claim apart', async () => {
    const user = await person('rep-two');
    const one = await ordered(user, 'creet');
    await ordered(user, 'creet');
    expect(await count('creet')).toEqual([1, 1, 1, 1]);
    const survivor = await ordered(user, 'creet');
    await db
      .update(claimsTable)
      .set({ claimType: 'surviving_spouse' })
      .where(eq(claimsTable.id, survivor));
    await correct(survivor, 'phoebe');
    expect(await count('creet')).toEqual([1, 1, 1, 1]);
    expect(await count('phoebe')).toEqual([1, 1, 1, 1]);
    expect(await total()).toBe(1);
    await correct(survivor, null);
    await correct(one, null);
  });
});

/** More of this, through the routes: routes/partner-friend.db.test.ts. */
describe('a friend referral on the same claim', () => {
  let referrerId: string;
  const referred = async (who: string) => {
    referrerId ??= await person('referrer');
    const { outcome } = await db.transaction((tx: any) =>
      addIntroduction(tx, {
        referrerId,
        email: mail(who),
        entry: 'staff',
        introducedAt: new Date('2017-12-01T10:00:00Z'),
      })
    );
    expect(outcome).toBe('recorded');
  };
  const conflicts = async (claim: string) => ({
    open: (await holdsOf(claim)).filter((h) => !h.resolvedAt).length,
    tasks: (
      await db.select().from(staffTasks).where(eq(staffTasks.claimId, claim))
    ).filter(
      (x: { type: string; status: string }) =>
        x.type === 'partner_conflict' && x.status === 'open'
    ).length,
  });
  const ordered = (claim: string) =>
    db
      .update(claimsTable)
      .set({
        status: 'submitted',
        submittedAt: new Date('2018-02-01T10:00:00Z'),
      })
      .where(eq(claimsTable.id, claim));
  const addReward = async (
    user: string,
    claim: string,
    status: 'approved' | 'declined'
  ) => {
    const [r] = await db
      .insert(friendRewards)
      .values({
        referrerId,
        friendUserId: user,
        claimId: claim,
        refundCents: 900000,
        amountCents: 5000,
        minRefundCents: 800000,
        status,
        holdReasons: [],
        earnedAt: new Date(),
      })
      .returning();
    return r.id as string;
  };
  const approvedReward = async (who: string) => {
    const user = await person(who);
    await referred(who);
    const claim = await order(user);
    await ordered(claim);
    return { claim, reward: await addReward(user, claim, 'approved') };
  };
  afterAll(async () => {
    await db
      .delete(friendRewards)
      .where(inArray(friendRewards.friendUserId, all));
    await db
      .delete(friendReferrals)
      .where(inArray(friendReferrals.referrerId, all));
  });

  it('gives a manager a task when the claim gets a partner', async () => {
    const user = await person('friend');
    await referred('friend');
    const claim = await order(user);
    // Left alone while the claim has no partner.
    expect(await conflicts(claim)).toEqual({ open: 0, tasks: 0 });
    const before = await claimOf(claim);
    await introduce('friend', { introducedOn: '2026-02-02' });
    const [hold] = await holdsOf(claim);
    expect(hold).toMatchObject({ source: 'system', resolvedAt: null });
    expect(hold.reason).toContain('friend');
    const after = await claimOf(claim);
    expect(after.partner).toBe('afarly');
    // The case itself goes on.
    expect([after.status, after.workflowState]).toEqual([
      before.status,
      before.workflowState,
    ]);
  });

  it('partner first, then a friend: held, and counted once declined', async () => {
    const user = await person('friend-report');
    await joined(user, '2018-01-10T10:00:00Z');
    const claim = await order(user, visit('phoebe', '2018-01-10T10:00:00Z'));
    await ordered(claim);
    const row = async () =>
      (await partnerReport(parseQuarter('2018-Q1')!)).rows.find(
        (r) => r.partner === 'phoebe'
      );
    expect(await row()).toMatchObject({ persons: 1, ordersCounted: 1 });
    await referred('friend-report');
    expect(await row()).toMatchObject({
      persons: 1,
      personsCounted: 0,
      orders: 1,
      ordersCounted: 0,
    });
    expect(await conflicts(claim)).toEqual({ open: 1, tasks: 1 });
    await addReward(user, claim, 'declined');
    expect(await row()).toMatchObject({ ordersCounted: 0 });
    await resolvePartnerHold(claim, 'The friend was declined', actor);
    expect(await row()).toMatchObject({ personsCounted: 1, ordersCounted: 1 });
  });

  it('an approved reward, then an imported partner', async () => {
    const { claim } = await approvedReward('friend-import');
    const before = await claimOf(claim);
    const csv = `Received,Email,Landing page,utm_source\n2017-11-01T09:00:00Z,${mail('friend-import')},https://www.germanypensionrefund.com/,creet\n`;
    await importLegacySheet(csv, 'leads', { dryRun: false, actorId: actor });
    const after = await claimOf(claim);
    expect(after.partner).toBe('creet');
    expect(after.status).toBe(before.status);
    expect(await conflicts(claim)).toEqual({ open: 1, tasks: 1 });
  });

  it("an approved reward, then a manager's correction", async () => {
    const { claim, reward } = await approvedReward('friend-correct');
    const before = await claimOf(claim);
    await setPartnerByStaff(
      claim,
      {
        partner: 'phoebe',
        placement: null,
        reason: 'E-mail of the partner',
        evidence: null,
        introducedOn: '2017-11-01',
      },
      actor
    );
    expect(await conflicts(claim)).toEqual({ open: 1, tasks: 1 });
    // Neither side moves the claim or the reward.
    const after = await claimOf(claim);
    expect([after.status, after.workflowState, after.submittedAt]).toEqual([
      before.status,
      before.workflowState,
      before.submittedAt,
    ]);
    const [r] = await db
      .select()
      .from(friendRewards)
      .where(eq(friendRewards.id, reward));
    expect(r.status).toBe('approved');
  });
});

describe('milestones', () => {
  const show = async (id: string) =>
    Object.fromEntries((await milestonesView(id)).map((m) => [m.milestone, m]));

  it('keep the first day and show what the case says now', async () => {
    const user = await person('steps');
    await db.insert(leads).values([
      {
        type: 'v0900-guide',
        email: mail('steps'),
        createdAt: new Date('2025-01-01T10:00:00Z'),
      },
      {
        type: 'gpr-elig-reminder',
        email: mail('steps'),
        createdAt: new Date('2026-01-31T23:30:00Z'),
      },
    ]);
    const claim = await order(user);
    await db
      .update(claimsTable)
      .set({
        status: 'submitted',
        submittedAt: new Date('2026-02-10T10:00:00Z'),
        lawFirmReleasedAt: new Date('2026-03-01T10:00:00Z'),
      })
      .where(eq(claimsTable.id, claim));
    const [doc] = await db
      .insert(documents)
      .values({
        userId: user,
        fileName: 'a1002.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        s3Key: `test/${stamp}/a1002.pdf`,
      })
      .returning();
    await db.insert(claimDocuments).values({
      claimId: claim,
      documentId: doc.id,
      documentRole: 'certified_id_form',
      createdAt: new Date('2026-02-20T10:00:00Z'),
    });
    const [decision] = await db
      .insert(payoutDecisions)
      .values({
        claimId: claim,
        receivedAt: '2026-08-05',
        decisionDate: '2026-08-01',
        clientReviewBy: '2026-08-20',
        refundAmountEur: '5000.00',
      })
      .returning();
    await captureMilestones(claim);
    // Not checked by staff yet: no outcome.
    expect((await show(claim)).outcome).toBeUndefined();
    await db
      .update(payoutDecisions)
      .set({ publishedAt: new Date() })
      .where(eq(payoutDecisions.id, decision.id));
    expect(await captureMilestones(claim)).toBe(1);
    expect(await captureMilestones(claim)).toBe(0);

    await db
      .update(payoutDecisions)
      .set({ refundAmountEur: '5100.00' })
      .where(eq(payoutDecisions.id, decision.id));
    await db
      .update(claimDocuments)
      .set({ createdAt: new Date('2026-04-20T10:00:00Z') })
      .where(eq(claimDocuments.claimId, claim));
    await captureMilestones(claim);
    const steps = await show(claim);
    expect(steps.enquiry).toMatchObject({ reachedOn: '2026-02-01', now: null });
    expect(steps.order.reachedOn).toBe('2026-02-10');
    expect(steps.file_complete.reachedOn).toBe('2026-03-01');
    expect(steps.certified_id).toMatchObject({
      reachedOn: '2026-02-20',
      now: { reachedOn: '2026-04-20' },
    });
    expect(steps.outcome).toMatchObject({
      reachedOn: '2026-08-01',
      grossEur: '5000.00',
      now: { grossEur: '5100.00' },
    });
    expect(steps.client_receipt).toBeUndefined();
  });

  it('are stored by the daily run, and a receipt needs the client', async () => {
    const user = await person('daily');
    const claim = await order(user);
    await db
      .update(claimsTable)
      .set({ status: 'completed', submittedAt: new Date() })
      .where(eq(claimsTable.id, claim));
    await db.insert(payoutReleases).values({
      claimId: claim,
      amountReceivedEur: '10000.00',
      valueDate: '2026-12-01',
      fundsRecordedAt: new Date(),
      feeEur: '975.00',
      lawFirmFeeEur: '200.00',
      atlaesShareEur: '775.00',
      clientAmountEur: '9025.00',
      status: 'completed',
      completedAt: new Date(),
      completionReason: 'no_issue_reported',
    });
    const problems: unknown[] = [];
    const run = await runMilestonesDaily((...p) => problems.push(p));
    expect(problems).toEqual([]);
    expect(run.failed).toBe(0);
    const rows: { milestone: string }[] = await db
      .select()
      .from(refundMilestones)
      .where(eq(refundMilestones.claimId, claim));
    expect(rows.map((r) => r.milestone).sort()).toEqual(['account', 'order']);
  });

  it('has a migration that can run twice', async () => {
    const text = fs.readFileSync(
      path.join(
        __dirname,
        '../drizzle/migrations/0154_refund_introductions.sql'
      ),
      'utf8'
    );
    const count = async () =>
      (await db.select().from(refundIntroductions)).length;
    const before = await count();
    for (const part of text.split('--> statement-breakpoint'))
      await db.execute(sql.raw(part));
    expect(await count()).toBe(before);
  });
});
