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
import { auditLogs } from '../../drizzle/schema/shared';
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
import { dateA1002 } from '../../test/review-checks';
import * as mail from '../email';
import * as rawMail from '../payout-emails/send';
import { ClaimReviewService } from '../claim-review';
import { ClientUpdatesService } from '../client-updates';
import { EligibilityDecisionsService } from '../eligibility-decisions';
import { OpsSettingsService } from '../ops-settings';
import { addDaysIso, todayBerlin } from '../payout-flow/deadlines';
import { contractWithdrawals } from '../../drizzle/schema/claims';
import { privacyRequests } from '../../drizzle/schema/privacy';
import { users } from '../../drizzle/schema/shared';
import { ClaimsApplicationService } from '../claims-application';
import { sendIdentityInvitations } from './index';
import { hasUncheckedChange, windowForNewDate } from './state';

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

const orderFlowOf = async (c: TestClaim) =>
  (
    await db
      .select({ orderFlow: claimsTable.orderFlow })
      .from(claimsTable)
      .where(eq(claimsTable.id, c.claimId))
  )[0].orderFlow;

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
    emailed: false,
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
    /^Everything is on track\. From .*, please come back to your account/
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
  expect(mine(c)).toHaveLength(0); // not yet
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
    // All that the release asks for: else this mail waits.
    await db
      .update(claimsTable)
      .set({ vsnr: '65120390S512', currentPostalCode: '411001' })
      .where(eq(claimsTable.id, c.claimId));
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
    await dateA1002(c.claimId, new Date());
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

const CHANGE = { ...NOTHING, work: true };
/** The client reported a change; staff sign in as `staff`. */
async function changeReported() {
  const c = await dayHasCome();
  await client(c)(`/${c.claimId}/identity/changes`, CHANGE);
  const admin = await g.newUser('admin');
  const staff = requestsAs(
    '/api/admin/identity-window',
    identityAdmin,
    admin,
    'admin'
  );
  const check = () =>
    staff(`/claims/${c.claimId}/check`, { note: 'Checked', notify: true });
  return { c, admin, staff, check };
}
const formStatus = async (c: TestClaim) =>
  (await client(c)(`/${c.claimId}/forms/a1002`)).status;

it('a later filing date leaves the reported change to be checked', async () => {
  const { c, admin, staff, check } = await changeReported();
  await EligibilityDecisionsService.decide(
    c.claimId,
    {
      outcome: 'eligible_later',
      reason: 'Started working again',
      earliestFilingDate: inDays(300),
      confirmed: true,
    } as never,
    { id: admin.id, role: 'manager' }
  );
  const state = ((await (await staff(`/claims/${c.claimId}`)).json()) as any)
    .identity;
  expect(state).toMatchObject({ phase: 'review', checkedAt: null });
  expect(await openTask(c.claimId)).toHaveLength(1);
  expect((await check()).status).toBe(200);
  expect(await openTask(c.claimId)).toHaveLength(0);
  expect(await seen(c)).toMatchObject({ identityPhase: 'waiting' });
});

it('the check and a new filing date at the same moment both go through', async () => {
  const { c, check } = await changeReported();
  // The other side stands between its two steps: the claim is changed, the
  // window comes next (ClaimReviewService.setFileFrom).
  let checking: ReturnType<typeof check>;
  await db.transaction(async (tx: any) => {
    await tx
      .update(claimsTable)
      .set({ fileFrom: inDays(300) })
      .where(eq(claimsTable.id, c.claimId));
    checking = check();
    await new Promise((done) => setTimeout(done, 700));
    await windowForNewDate(
      { id: c.claimId, orderFlow: await orderFlowOf(c) },
      inDays(300),
      tx
    );
  });
  expect((await checking!).status).toBe(200);
  expect(await openTask(c.claimId)).toHaveLength(0);
});

it('no filing date opens the form before the change is checked', async () => {
  const { c, admin, check } = await changeReported();
  for (const day of [null, inDays(-1), inDays(5)]) {
    await ClaimReviewService.setFileFrom(c.claimId, admin.id, day);
    expect(await seen(c)).toMatchObject({ identityPhase: 'review' });
    expect(await formStatus(c)).toBe(409);
    await expect(
      g.upload(c.user.id, c.claimId, 'certified_id_form')
    ).rejects.toThrow(/checking your details/);
  }
  expect(await openTask(c.claimId)).toHaveLength(1);
  expect((await check()).status).toBe(200);
  expect(await formStatus(c)).toBe(200);
});

it('more days or an earlier date drop nobody who waits', async () => {
  const order = async () => {
    const c = await g.readyToOrder();
    await g.signUp(c, inDays(58));
    await g.order(c);
    expect(await seen(c)).toMatchObject({ identityPhase: 'waiting' });
    return c;
  };
  const cases = [await order(), await order(), await order()];
  const admin = await g.newUser('admin');
  await ClaimReviewService.setFileFrom(cases[1].claimId, admin.id, inDays(10));
  await ClaimReviewService.setFileFrom(cases[2].claimId, admin.id, null);
  vi.spyOn(OpsSettingsService, 'identityWindow').mockResolvedValue({
    windowDays: 60,
    invitationStartsOn: today,
  });
  for (const c of cases)
    expect(await seen(c)).toMatchObject({ identityPhase: 'questions' });
  await sendIdentityInvitations();
  await sendIdentityInvitations();
  for (const c of cases) expect(mine(c)).toHaveLength(1);
});

it("a late spouse's claim does not wait for the person's own date", async () => {
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(100));
  await db
    .update(claimsTable)
    .set({ claimType: 'surviving_spouse' })
    .where(eq(claimsTable.id, c.claimId));
  vi.spyOn(ClaimsApplicationService, 'validateForSubmission').mockResolvedValue(
    { isValid: true, errors: [] } as never
  );
  await g.order(c);
  expect((await claimRow(c.claimId)).fileFrom).toBeNull();
  expect(await seen(c)).toMatchObject({ identityPhase: 'open' });
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
  expect(await claimRow(c.claimId)).toMatchObject({
    fileFrom: null,
    reviewStatus: 'pending',
  });
});

it('a draft gets neither the form nor the upload', async () => {
  const c = await g.readyToOrder();
  expect(await formStatus(c)).toBe(409);
  expect(
    (await client(c)(`/${c.claimId}/identity-form-downloaded`, {})).status
  ).toBe(409);
  await expect(
    g.upload(c.user.id, c.claimId, 'certified_id_form')
  ).rejects.toThrow(/after you have placed your order/);
  // A draft in the old step order still prepares it before the submission.
  await db
    .update(claimsTable)
    .set({ orderFlow: null })
    .where(eq(claimsTable.id, c.claimId));
  expect(await formStatus(c)).toBe(200);
  await g.upload(c.user.id, c.claimId, 'certified_id_form');
});

it('switched on late, the invitation still reaches everyone once', async () => {
  const admin = await g.newUser('admin');
  const staff = requestsAs(
    '/api/admin/identity-window',
    identityAdmin,
    admin,
    'admin'
  );
  const count = async () =>
    ((await (await staff('/uninvited')).json()) as any).orders;
  const before = await count();
  const open = await dayHasCome(inDays(20));
  const waits = await g.readyToOrder();
  await g.signUp(waits, inDays(100));
  await g.order(waits);
  expect(await count()).toEqual({
    open: before.open + 1,
    waiting: before.waiting + 1,
    sending: false,
  });
  startInvitations(today);
  expect((await seen(waits)).identityWaiting.emailed).toBe(true);
  const account = await ClientUpdatesService.getAccountCase(waits.user.id);
  expect(account!.anythingToDo.text).toMatch(/We'll contact you on/);
  await sendIdentityInvitations();
  await sendIdentityInvitations();
  expect(mine(open)).toHaveLength(1);
  expect(mine(waits)).toHaveLength(0);
  expect(await count()).toMatchObject({ sending: true });
  expect((await count()).open).toBeLessThanOrEqual(before.open);
});

it('no invitation after a privacy request, a withdrawal or a deleted account', async () => {
  startInvitations(today);
  const request = async (over: object) => {
    const c = await dayHasCome();
    await db.insert(privacyRequests).values({
      kind: 'deletion',
      userId: c.user.id,
      receivedOn: today,
      receivedVia: 'email',
      responseDueOn: inDays(30),
      ...over,
    } as never);
    return c;
  };
  const silent = [
    await request({}),
    await request({ status: 'completed', outcome: 'fulfilled' }),
    await request({ kind: 'consent_withdrawal', status: 'completed' }),
    await request({ kind: 'access' }),
  ];
  const byAddress = await dayHasCome();
  await db.insert(privacyRequests).values({
    kind: 'deletion',
    personEmail: byAddress.user.email.toUpperCase(),
    receivedOn: today,
    receivedVia: 'email',
    responseDueOn: inDays(30),
  } as never);
  const deleted = await dayHasCome();
  await db
    .update(users)
    .set({ deletedAt: new Date() })
    .where(eq(users.id, deleted.user.id));
  const withdrawn = await dayHasCome();
  await db.insert(contractWithdrawals).values({
    claimId: withdrawn.claimId,
    userId: withdrawn.user.id,
    policyVersion: 'test',
    declarationText: 'test',
    applicationAlreadySubmitted: true,
  } as never);
  const closed = await dayHasCome();
  await db
    .update(claimsTable)
    .set({ status: 'cancelled' })
    .where(eq(claimsTable.id, closed.claimId));
  const answered = [
    await request({ kind: 'access', status: 'completed' }),
    await request({ status: 'completed', outcome: 'withdrawn' }),
  ];
  await sendIdentityInvitations();
  for (const c of [...silent, byAddress, deleted, withdrawn, closed])
    expect(mine(c)).toHaveLength(0);
  for (const c of answered) expect(mine(c)).toHaveLength(1);
  await db
    .delete(privacyRequests)
    .where(eq(privacyRequests.personEmail, byAddress.user.email.toUpperCase()));
});

it('staff read which e-mail still follows before the filing date', async () => {
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(100));
  await g.order(c);
  const mailOf = async () =>
    (await ClaimReviewService.getState(c.claimId)).fileFromMail;
  expect(await mailOf()).toBe('none');
  startInvitations(today);
  expect(await mailOf()).toBe('invitation');
  await db
    .delete(identityWindows)
    .where(eq(identityWindows.claimId, c.claimId));
  expect(await mailOf()).toBe('confirm');
});

it('a new filing date brings no second invitation; staff can send one', async () => {
  startInvitations(today);
  const c = await dayHasCome();
  await sendIdentityInvitations();
  expect(mine(c)).toHaveLength(1);
  await client(c)(`/${c.claimId}/identity/changes`, NOTHING);
  const admin = await g.newUser('admin');
  const as = (user: typeof admin, role?: 'admin') =>
    requestsAs('/api/admin/identity-window', identityAdmin, user, role);
  const invite = (body: object, who = as(admin, 'admin')) =>
    who(`/claims/${c.claimId}/invite`, body);
  const REASON = { reason: 'New filing date' };
  const move = (day: string) =>
    ClaimReviewService.setFileFrom(c.claimId, admin.id, day);

  // Months later: the waiting screen with the new date, no e-mail promised.
  await move(inDays(100));
  expect(await seen(c)).toMatchObject({
    identityPhase: 'waiting',
    identityWaiting: {
      fileFrom: inDays(100),
      contactOn: inDays(55),
      emailed: false,
    },
  });
  expect((await invite(REASON)).status).toBe(409);

  // A day later than before, inside the 45 days: nothing starts again.
  await move(inDays(41));
  expect(await seen(c)).toMatchObject({ identityPhase: 'open' });
  await sendIdentityInvitations();
  await sendIdentityInvitations(new Date(Date.now() + 5 * 86_400_000));
  expect(mine(c)).toHaveLength(1);

  expect((await invite(REASON)).status).toBe(429); // just sent
  await db
    .update(identityWindows)
    .set({ invitedAt: new Date(Date.now() - 3_600_000) })
    .where(eq(identityWindows.claimId, c.claimId));
  expect((await invite({ reason: ' ' })).status).toBe(400);
  expect((await invite(REASON, as(c.user))).status).toBe(403);
  sending.mockResolvedValueOnce(false as never);
  expect((await invite(REASON)).status).toBe(502);
  const both = await Promise.all([invite(REASON), invite(REASON)]);
  expect(both.filter((r) => r.status === 200)).toHaveLength(1);
  expect(mine(c)).toHaveLength(2);
  const logged = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, c.claimId),
        eq(auditLogs.action, 'claim_identity_invitation_sent_again')
      )
    );
  expect(logged).toHaveLength(1);
  expect(logged[0]).toMatchObject({ userId: admin.id, details: REASON });
});

it('no e-mail is promised or sent by staff after a privacy request', async () => {
  startInvitations(today);
  const c = await g.readyToOrder();
  await g.signUp(c, inDays(100));
  await g.order(c);
  const promised = async () => (await seen(c)).identityWaiting.emailed;
  const mailOf = async () =>
    (await ClaimReviewService.getState(c.claimId)).fileFromMail;
  expect(await promised()).toBe(true);
  const [row] = await db
    .insert(privacyRequests)
    .values({
      kind: 'deletion',
      userId: c.user.id,
      receivedOn: today,
      receivedVia: 'email',
      responseDueOn: inDays(30),
    } as never)
    .returning();
  const set = (values: object) =>
    db
      .update(privacyRequests)
      .set(values as never)
      .where(eq(privacyRequests.id, row.id));
  expect(await promised()).toBe(false);
  expect(await mailOf()).toBe('none');
  const account = await ClientUpdatesService.getAccountCase(c.user.id);
  expect(account!.anythingToDo.text).toMatch(/come back to your account/);
  await set({ status: 'completed', outcome: 'fulfilled' });
  expect(await promised()).toBe(false);

  await db
    .update(identityWindows)
    .set({ invitedAt: new Date(Date.now() - 86_400_000) })
    .where(eq(identityWindows.claimId, c.claimId));
  const admin = await g.newUser('admin');
  await ClaimReviewService.setFileFrom(c.claimId, admin.id, inDays(20));
  const res = await requestsAs(
    '/api/admin/identity-window',
    identityAdmin,
    admin,
    'admin'
  )(`/claims/${c.claimId}/invite`, { reason: 'Asked by phone' });
  expect(res.status).toBe(409);
  expect(((await res.json()) as any).error).toMatch(/privacy request/);
  expect(mine(c)).toHaveLength(0);
});

it('an unchecked change is found, also with the certificate on file', async () => {
  const { c, check } = await changeReported();
  expect(await hasUncheckedChange(c.claimId)).toBe(true);
  const [doc] = await db
    .select()
    .from(claimDocuments)
    .where(eq(claimDocuments.claimId, c.claimId));
  await db.insert(claimDocuments).values({
    claimId: c.claimId,
    documentId: doc.documentId,
    documentRole: 'certified_id_form',
  });
  const inTx = () =>
    db.transaction((tx: any) => hasUncheckedChange(c.claimId, tx));
  expect(await inTx()).toBe(true);
  expect((await check()).status).toBe(200);
  expect(await inTx()).toBe(false);
  // Without an answer, and without a row.
  const other = await dayHasCome();
  expect(await hasUncheckedChange(other.claimId)).toBe(false);
  await db
    .delete(identityWindows)
    .where(eq(identityWindows.claimId, other.claimId));
  expect(await hasUncheckedChange(other.claimId)).toBe(false);
});
