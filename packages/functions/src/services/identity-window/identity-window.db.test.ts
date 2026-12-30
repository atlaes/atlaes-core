/**
 * Waiting for eligibility (to-do 44), the invitation and "Has anything
 * changed?" (45) and the link sent again (46), against PostgreSQL. Mails and
 * S3 are stubbed.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
} from '../../drizzle/schema/claims';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import claimsRouter from '../../routes/claims';
import identityAdmin from '../../routes/identity-window-admin';
import {
  claimRow,
  gprOrders,
  requestsAs,
  type TestClaim,
} from '../../test/gpr-order';
import * as mail from '../email';
import * as rawMail from '../payout-emails/send';
import { ClaimReviewService } from '../claim-review';
import { ClientUpdatesService } from '../client-updates';
import { EligibilityDecisionsService } from '../eligibility-decisions';
import { OpsSettingsService } from '../ops-settings';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { sendIdentityInvitations } from './index';

const g = gprOrders('identity');
const today = todayBerlin();
const inDays = (n: number) => addDaysIso(today, n);
let sent: { to: string; subject: string; text: string }[] = [];
let sending: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  sent = [];
  vi.spyOn(mail, 'sendOpsClaimAttentionEmail').mockResolvedValue(true as never);
  vi.spyOn(mail, 'sendOpsLawFirmActivityEmail').mockResolvedValue(
    true as never
  );
  sending = vi.spyOn(rawMail, 'sendRawPayoutEmail').mockImplementation((async (
    m: any
  ) => {
    sent.push(m);
    return true;
  }) as never);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(opsSettings).where(eq(opsSettings.key, 'identity_window'));
});
afterAll(() => g.cleanUp());

const client = (c: TestClaim) => requestsAs('/claims', claimsRouter, c.user);
const seen = async (c: TestClaim) =>
  ((await (await client(c)(`/${c.claimId}`)).json()) as any).claim;
const openTask = async (claimId: string) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.type, 'identity_change_review'),
        eq(staffTasks.status, 'open')
      )
    );
const mine = (c: TestClaim) => sent.filter((m) => m.to === c.user.email);
const startInvitations = (startsOn: string | null) =>
  vi
    .spyOn(OpsSettingsService, 'identityWindow')
    .mockResolvedValue({ windowDays: 45, invitationStartsOn: startsOn });

/** Ordered early, and the 45 days before the filing date have begun. */
async function dayHasCome(fileFrom = inDays(40)): Promise<TestClaim> {
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(200));
  await g.order(c);
  await db
    .update(claimsTable)
    .set({ fileFrom })
    .where(eq(claimsTable.id, c.claimId));
  await db
    .update(refundOrders)
    .set({ placedAt: new Date(Date.now() - 60 * 86_400_000) })
    .where(eq(refundOrders.claimId, c.claimId));
  return c;
}
const NOTHING = { residence: false, citizenship: false, work: false };

it('an early order waits: no form, no upload, by no link', async () => {
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(100));
  await g.order(c);
  const waiting = {
    fileFrom: inDays(100),
    contactOn: inDays(55),
    waitingEnds: expect.any(String),
  };
  expect(await seen(c)).toMatchObject({
    fileFrom: inDays(100),
    identityStep: false,
    identityPhase: 'waiting',
    identityWaiting: waiting,
  });
  const form = await client(c)(`/${c.claimId}/forms/a1002`);
  expect(form.status).toBe(409);
  expect(((await form.json()) as any).error).toMatch(/will be available from/);
  expect(
    (await client(c)(`/${c.claimId}/identity-form-downloaded`, {})).status
  ).toBe(409);
  await expect(
    g.upload(c.user.id, c.claimId, 'certified_id_form')
  ).rejects.toThrow(/will be available from/);
  const account = (await ClientUpdatesService.getAccountCase(c.user.id))!;
  expect(account).toMatchObject({
    identityStep: false,
    identityWaiting: waiting,
  });
  expect(account.anythingToDo.text).toMatch(
    /^Everything is on track\. We'll contact you on /
  );
  const viewer = { id: c.user.id, role: 'manager' as const };
  expect(
    await EligibilityDecisionsService.state(c.claimId, viewer)
  ).toMatchObject({
    label: 'Waiting for eligibility',
    waitingUntil: inDays(100),
  });
  // Nothing to answer or to send before the day.
  expect(
    (await client(c)(`/${c.claimId}/identity/changes`, NOTHING)).status
  ).toBe(409);
  expect(
    (await client(c)(`/${c.claimId}/identity/resend-link`, {})).status
  ).toBe(409);
});

it('the direct route keeps the filing date with the order too', async () => {
  const c = await g.readyToOrder();
  await db
    .update(claimsTable)
    .set({ handlingRoute: 'direct' })
    .where(eq(claimsTable.id, c.claimId));
  await g.signUp(c, inDays(100));
  await g.order(c);
  expect((await claimRow(c.claimId)).fileFrom).toBe(inDays(100));
  expect(await seen(c)).toMatchObject({ identityPhase: 'waiting' });
});

it('an order inside the 45 days starts with the identity step', async () => {
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(45));
  await g.order(c);
  expect(await seen(c)).toMatchObject({
    identityStep: true,
    identityPhase: 'open',
    identityWaiting: null,
  });
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(200);
});

it('an order from before this step stays open, until staff set a later date', async () => {
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(100));
  await g.order(c);
  await db
    .delete(identityWindows)
    .where(eq(identityWindows.claimId, c.claimId));
  expect(await seen(c)).toMatchObject({ identityPhase: 'open' });
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(200);

  await EligibilityDecisionsService.decide(
    c.claimId,
    {
      outcome: 'eligible_later',
      reason: 'Worked in Austria until last month',
      earliestFilingDate: inDays(300),
      confirmed: true,
    } as never,
    { id: (await g.newUser('admin')).id, role: 'manager' }
  );
  expect(await seen(c)).toMatchObject({
    identityPhase: 'waiting',
    identityWaiting: { fileFrom: inDays(300), contactOn: inDays(255) },
  });
});

it('on the day the client answers first; unchanged opens the form', async () => {
  const c = await dayHasCome();
  expect(await seen(c)).toMatchObject({
    identityStep: true,
    identityPhase: 'questions',
  });
  const blocked = await client(c)(`/${c.claimId}/forms/a1002`);
  expect(blocked.status).toBe(409);
  await expect(
    g.upload(c.user.id, c.claimId, 'certified_id_form')
  ).rejects.toThrow(/whether anything has changed/);
  expect(
    (await client(c)(`/${c.claimId}/identity/changes`, { residence: false }))
      .status
  ).toBe(400);
  const both = await Promise.all([
    client(c)(`/${c.claimId}/identity/changes`, NOTHING),
    client(c)(`/${c.claimId}/identity/changes`, NOTHING),
  ]);
  expect(both.map((r) => r.status)).toContain(200);
  expect(await seen(c)).toMatchObject({ identityPhase: 'open' });
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(200);
  expect(await openTask(c.claimId)).toHaveLength(0);
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
  expect(await seen(c)).toMatchObject({
    identityStep: false,
    identityPhase: null,
  });
  // Nobody else's claim.
  const other = { ...c, user: await g.newUser() };
  expect(
    (await client(other)(`/${c.claimId}/identity/changes`, NOTHING)).status
  ).toBe(404);
});

it('a reported change holds the form until staff checked it', async () => {
  const c = await dayHasCome();
  const admin = await g.newUser('admin');
  const staff = requestsAs(
    '/api/admin/identity-window',
    identityAdmin,
    admin,
    'admin'
  );
  const res = await client(c)(`/${c.claimId}/identity/changes`, {
    ...NOTHING,
    residence: true,
    note: 'Moved to another city',
  });
  expect(res.status).toBe(200);
  expect(await seen(c)).toMatchObject({
    identityStep: false,
    identityPhase: 'review',
  });
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(409);
  const [task] = await openTask(c.claimId);
  expect(task.detail).toContain('where they live');
  expect(task.detail).not.toContain('Moved to another city');
  const state = ((await (await staff(`/claims/${c.claimId}`)).json()) as any)
    .identity;
  expect(state).toMatchObject({
    phase: 'review',
    changes: { residence: true, note: 'Moved to another city' },
  });
  // A client cannot settle it.
  const asClient = requestsAs(
    '/api/admin/identity-window',
    identityAdmin,
    c.user
  );
  expect(
    (await asClient(`/claims/${c.claimId}/check`, { note: 'x' })).status
  ).toBe(403);
  expect(
    (await staff(`/claims/${c.claimId}/check`, { note: ' ' })).status
  ).toBe(400);
  const done = await staff(`/claims/${c.claimId}/check`, {
    note: 'Address corrected',
    notify: true,
  });
  expect(await done.json()).toMatchObject({
    notified: true,
    identity: { phase: 'open', checkNote: 'Address corrected' },
  });
  expect(mine(c)).toHaveLength(1);
  expect(await openTask(c.claimId)).toHaveLength(0);
  expect((await client(c)(`/${c.claimId}/forms/a1002`)).status).toBe(200);
  expect(
    (await staff(`/claims/${c.claimId}/check`, { note: 'x' })).status
  ).toBe(409);
});

it('one invitation, also when the job runs twice at once', async () => {
  const c = await dayHasCome(inDays(45));
  await sendIdentityInvitations();
  expect(mine(c)).toHaveLength(0); // off by default
  startInvitations(inDays(1));
  await sendIdentityInvitations();
  expect(mine(c)).toHaveLength(0); // its day came before the start date
  startInvitations(today);

  // Held: nothing; it follows once the hold is gone.
  await db
    .update(claimsTable)
    .set({ submissionHold: 'manual_submission_required' })
    .where(eq(claimsTable.id, c.claimId));
  await sendIdentityInvitations();
  expect(mine(c)).toHaveLength(0);
  await db
    .update(claimsTable)
    .set({ submissionHold: null })
    .where(eq(claimsTable.id, c.claimId));

  sending.mockResolvedValueOnce(false as never);
  expect((await sendIdentityInvitations()).failed).toBe(1);
  await Promise.all([sendIdentityInvitations(), sendIdentityInvitations()]);
  await sendIdentityInvitations();
  expect(mine(c)).toHaveLength(1);
  const [m] = mine(c);
  expect(m.subject).toBe(
    "It's time to prepare your German pension refund claim"
  );
  expect(m.text).toContain('Hi Juan,');
  expect(m.text).toContain('Has anything changed?');
  expect(m.text).toContain(`/claims/${c.claimId}`);
  expect(m.text).toContain('Best regards,\nGermany Pension Refund Team');
});

it('no invitation to an order inside the window, on file, stopped or waiting', async () => {
  startInvitations(inDays(-100));
  const inside = await g.readyToOrder();
  await g.signUp(inside, inDays(30));
  await g.order(inside);
  const waits = await g.readyToOrder();
  await g.signUp(waits, inDays(100));
  await g.order(waits);
  const done = await dayHasCome();
  await client(done)(`/${done.claimId}/identity/changes`, NOTHING);
  await g.upload(done.user.id, done.claimId, 'certified_id_form');
  const stopped = await dayHasCome();
  await db
    .update(claimsTable)
    .set({ status: 'rejected' })
    .where(eq(claimsTable.id, stopped.claimId));
  await sendIdentityInvitations();
  for (const c of [inside, waits, done, stopped])
    expect(mine(c)).toHaveLength(0);
});

it('the two-month mail is only for claims without the waiting step', async () => {
  const twoMonth = vi
    .spyOn(mail, 'sendFileFromConfirmEmail')
    .mockResolvedValue(true as never);
  const cases = [await g.readyToOrder(), await g.readyToOrder()];
  for (const c of cases) {
    await g.order(c);
    const [doc] = await db
      .select()
      .from(claimDocuments)
      .where(eq(claimDocuments.claimId, c.claimId));
    await db.insert(claimDocuments).values({
      claimId: c.claimId,
      documentId: doc.documentId,
      documentRole: 'certified_id_form',
    });
    await db
      .update(claimsTable)
      .set({
        reviewStatus: 'approved',
        fileFrom: inDays(40),
        submittedAt: new Date(Date.now() - 60 * 86_400_000),
      })
      .where(eq(claimsTable.id, c.claimId));
  }
  await db
    .delete(identityWindows)
    .where(eq(identityWindows.claimId, cases[1].claimId));
  await ClaimReviewService.runDaily();
  const to = twoMonth.mock.calls.map((x) => x[0]);
  expect(to).not.toContain(cases[0].user.email);
  expect(to).toContain(cases[1].user.email);
  const note = (await ClientUpdatesService.getAccountCase(cases[0].user.id))!
    .preparingNote;
  expect(note).toMatch(/first possible date\.$/);
});

it('the link is sent again on request, not without limit', async () => {
  const c = await g.readyToOrder();
  await g.order(c);
  const ask = () => client(c)(`/${c.claimId}/identity/resend-link`, {});
  const results = await Promise.all([ask(), ask()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
  expect(mine(c)).toHaveLength(1);
  expect(mine(c)[0].text).toContain(`/claims/${c.claimId}`);
  // Three a day, however far apart.
  const age = (hours: number) =>
    db
      .update(claimWorkflowStates)
      .set({ createdAt: new Date(Date.now() - hours * 3_600_000) })
      .where(eq(claimWorkflowStates.claimId, c.claimId));
  await age(1);
  expect((await ask()).status).toBe(200);
  await age(1);
  expect((await ask()).status).toBe(200);
  await age(1);
  expect((await ask()).status).toBe(429);
  await age(25);
  // A failed one does not count.
  sending.mockResolvedValueOnce(false as never);
  expect((await ask()).status).toBe(502);
  expect((await ask()).status).toBe(200);
});
