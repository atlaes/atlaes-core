/**
 * The daily run of the claim check while a contract withdrawal is undecided:
 * no "your application is ready" e-mail and no release, against PostgreSQL.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';

vi.mock('./email', async (original) => ({
  ...(await original<object>()),
  sendFileFromConfirmEmail: vi.fn(async () => true),
  sendOpsClaimAttentionEmail: vi.fn(async () => true),
  sendOpsLawFirmActivityEmail: vi.fn(async () => true),
}));

import { db } from '../utils/db';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import {
  CLAIM_SUBMISSION_HOLDS,
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
} from '../drizzle/schema/claims';
import { correctionHolds } from '../drizzle/schema/correction-holds';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import * as mail from './email';
import { ClaimHoldService } from './claim-holds';
import { ClaimReviewService } from './claim-review';
import { ContractWithdrawalService } from './contract-withdrawal';
import { releaseByPerson } from './firm-release';
import { LawFirmService } from './law-firm';
import { identityWindows } from '../drizzle/schema/identity-windows';
import { addClaimFile, dateA1002 } from '../test/review-checks';
import { addDaysIso, todayBerlin } from './payout-flow/deadlines';

const tag = Math.random().toString(36).slice(2, 8);
const inDays = (n: number) => addDaysIso(todayBerlin(), n);
const userIds: string[] = [];
const claimIds: string[] = [];
const filingMail = vi.mocked(mail.sendFileFromConfirmEmail);

async function user(name: string) {
  const email = `review-hold-${name}-${tag}@e2e.test`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, role: 'user' })
    .returning();
  userIds.push(u.id);
  return { id: u.id as string, email };
}
/**
 * Approved and not released, without the newer order flow. A GPR claim has
 * all that the release asks for, except what the arguments take away.
 */
async function claim(
  set: Partial<typeof claimsTable.$inferInsert> = {},
  a1002: { certifiedOn: string | null } = { certifiedOn: todayBerlin() }
) {
  const owner = await user(`c${claimIds.length}`);
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: owner.id,
      status: 'submitted',
      workflowState: 'submitted',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      firstName: 'Ana',
      lastName: 'Specimen',
      dateOfBirth: '1990-03-12',
      nationality: 'IN',
      passportNumber: 'X0000000',
      placeOfBirth: 'Pune',
      currentAddressLine1: '1 Example Road',
      currentCity: 'Pune',
      currentPostalCode: '411001',
      currentCountry: 'IN',
      germanStreet: 'Musterstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2023-01-31',
      vsnr: '65120390S512',
      sex: 'female',
      germanContributionMonths: 38,
      reviewStatus: 'approved',
      submittedAt: new Date(Date.now() - 90 * 86_400_000),
      fileFrom: inDays(30),
      ...set,
    })
    .returning();
  claimIds.push(c.id);
  if (c.caseType === 'drv_refund') {
    await addClaimFile(c.id, 'passport');
    await addClaimFile(c.id, 'certified_id_form');
    if (a1002.certifiedOn)
      await dateA1002(c.id, new Date(`${a1002.certifiedOn}T12:00:00Z`));
  }
  return { id: c.id as string, owner };
}
const row = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0];
/** As staff record it: only the date, nothing from the firm. */
const recordPosting = (id: string) =>
  db.execute(
    sql`update claims.claims set submission_date = ${inDays(-1)} where id = ${id}`
  );
const withdraw = (c: { id: string; owner: { id: string } }) =>
  ContractWithdrawalService.confirm({
    claimId: c.id,
    actorUserId: c.owner.id,
  });
const notEffective = async (id: string) =>
  ContractWithdrawalService.markNotEffective(
    id,
    { id: (await user(`m${userIds.length}`)).id },
    'Outside the 14 days'
  );
const liftHold = (claimId: string) =>
  ClaimHoldService.clearHold(claimId, { triggeredBy: 'admin' });
const mailsTo = (email: string) =>
  filingMail.mock.calls.filter(([to]) => to === email).map(([, m]) => m);

beforeEach(() => filingMail.mockClear());
afterAll(async () => {
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
  await db
    .delete(contractWithdrawals)
    .where(inArray(contractWithdrawals.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

it('the filing-date e-mail waits for the decision and the hold, then goes out once', async () => {
  const c = await claim();
  await withdraw(c);
  // The claim itself stays open: nothing but the hold stops the e-mail.
  expect((await row(c.id)).status).toBe('submitted');
  await ClaimReviewService.runDaily();
  expect(mailsTo(c.owner.email)).toEqual([]);
  expect((await row(c.id)).fileFromConfirmSentAt).toBeNull();

  // The submission hold stays until staff lift it: nothing can be filed.
  await notEffective(c.id);
  await ClaimReviewService.runDaily();
  expect((await row(c.id)).submissionHold).toBe('withdrawal_received');
  expect(mailsTo(c.owner.email)).toEqual([]);
  expect((await row(c.id)).fileFromConfirmSentAt).toBeNull();

  await liftHold(c.id);
  await ClaimReviewService.runDaily();
  await ClaimReviewService.runDaily();
  const sent = mailsTo(c.owner.email);
  expect(sent).toHaveLength(1);
  expect(sent[0].fileFrom).toBe(inDays(30));
});

it('never names a date that came during the hold', async () => {
  for (const day of [-1, 0]) {
    const c = await claim();
    await withdraw(c);
    await db
      .update(claimsTable)
      .set({ fileFrom: inDays(day) })
      .where(eq(claimsTable.id, c.id));
    await notEffective(c.id);
    await liftHold(c.id);
    await ClaimReviewService.runDaily();
    expect(mailsTo(c.owner.email), String(day)).toEqual([]);
  }
});

it('waits for every kind of hold that blocks the filing', async () => {
  const held = [];
  for (const submissionHold of CLAIM_SUBMISSION_HOLDS)
    held.push(await claim({ submissionHold }));
  const correction = await claim();
  await db.insert(correctionHolds).values({
    claimId: correction.id,
    reason: 'test',
    filingState: 'released',
  });
  await ClaimReviewService.runDaily();
  for (const c of [...held, correction])
    expect(mailsTo(c.owner.email)).toEqual([]);

  for (const c of held) await liftHold(c.id);
  await db
    .update(correctionHolds)
    .set({ endedAt: new Date(), endKind: 'resumed' })
    .where(eq(correctionHolds.claimId, correction.id));
  await ClaimReviewService.runDaily();
  for (const c of [...held, correction])
    expect(mailsTo(c.owner.email)).toHaveLength(1);
});

it('waits for everything else that would stop the release on the date', async () => {
  const noPackData = await claim({ vsnr: null, sex: null });
  const noDate = await claim({}, { certifiedOn: null });
  // Still good today, too old on the filing date.
  const tooOldThen = await claim(
    {},
    { certifiedOn: addDaysIso(todayBerlin(), -75) }
  );
  const reported = await claim();
  await db.insert(identityWindows).values({
    claimId: reported.id,
    waited: false,
    answeredAt: new Date(),
    changes: { residence: true, citizenship: false, work: false, note: null },
  });
  const all = [noPackData, noDate, tooOldThen, reported];
  await ClaimReviewService.runDaily();
  for (const c of all) {
    expect(mailsTo(c.owner.email)).toEqual([]);
    expect((await row(c.id)).fileFromConfirmSentAt).toBeNull();
  }

  await dateA1002(noDate.id, new Date());
  await ClaimReviewService.runDaily();
  expect(mailsTo(noDate.owner.email)).toHaveLength(1);
  // CompanyPension is not asked any of it.
  const bav = await claim({ caseType: 'bav_cashout', vsnr: null, sex: null });
  await ClaimReviewService.runDaily();
  expect(mailsTo(bav.owner.email)).toHaveLength(1);
});

it('is not sent once staff recorded the posting', async () => {
  const posted = await claim();
  const bav = await claim({ caseType: 'bav_cashout' });
  for (const c of [posted, bav]) await recordPosting(c.id);
  await ClaimReviewService.runDaily();
  expect(mailsTo(posted.owner.email)).toEqual([]);
  expect((await row(posted.id)).fileFromConfirmSentAt).toBeNull();
  // CompanyPension as before.
  expect(mailsTo(bav.owner.email)).toHaveLength(1);
});

it('the history says once that a held client was never told the date', async () => {
  const notes = async (claimId: string) =>
    (
      await db
        .select({ metadata: claimWorkflowStates.metadata })
        .from(claimWorkflowStates)
        .where(eq(claimWorkflowStates.claimId, claimId))
    )
      .map((n) => n.metadata as Record<string, unknown>)
      .filter((m) => m?.action === 'review_file_from_confirm_missed');
  const submissionHold = 'awaiting_provider_data' as const;
  const last = await claim({ submissionHold, fileFrom: inDays(1) });
  const early = await claim({ submissionHold, fileFrom: inDays(2) });
  const posted = await claim({ submissionHold, fileFrom: inDays(1) });
  await recordPosting(posted.id);
  await ClaimReviewService.runDaily();
  await ClaimReviewService.runDaily();
  expect(await notes(last.id)).toEqual([
    { action: 'review_file_from_confirm_missed', fileFrom: inDays(1) },
  ]);
  // Still time to send it, or nothing to tell.
  expect(await notes(early.id)).toEqual([]);
  expect(await notes(posted.id)).toEqual([]);
  expect(mailsTo(last.owner.email)).toEqual([]);
});

it('is never sent when staff close the claim after the withdrawal', async () => {
  const c = await claim();
  await withdraw(c);
  await ClaimReviewService.runDaily();
  await db
    .update(claimsTable)
    .set({ status: 'rejected' })
    .where(eq(claimsTable.id, c.id));
  await ClaimReviewService.runDaily();
  expect(mailsTo(c.owner.email)).toEqual([]);
});

it('a CompanyPension claim is treated as before', async () => {
  const c = await claim({ caseType: 'bav_cashout' });
  await withdraw(c);
  await ClaimReviewService.runDaily();
  expect(mailsTo(c.owner.email)).toHaveLength(1);
});

it('nothing is released during the hold, by the job or by a person', async () => {
  const c = await claim({ fileFrom: inDays(-1) });
  const open = () =>
    db
      .select({ id: staffTasks.id })
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, c.id),
          eq(staffTasks.type, 'firm_release'),
          eq(staffTasks.status, 'open')
        )
      );
  await ClaimReviewService.runDaily();
  expect(await open()).toHaveLength(1);

  await withdraw(c);
  await ClaimReviewService.runDaily();
  expect(await open()).toEqual([]);
  const staff = (await user('releaser')).id;
  const tried = async (block: string) => {
    const no = { released: false, block };
    expect(await LawFirmService.releaseIfReady(c.id, null)).toMatchObject(no);
    expect(await releaseByPerson(c.id, staff)).toMatchObject(no);
  };
  // The withdrawal holds the submission, and blocks it by itself as well.
  await tried('hold');
  await liftHold(c.id);
  await tried('ended');
  await ClaimReviewService.runDaily();
  expect(await open()).toEqual([]);
  expect((await row(c.id)).lawFirmReleasedAt).toBeNull();

  await notEffective(c.id);
  await ClaimReviewService.runDaily();
  // Ready again, and still released by a person only.
  expect(await open()).toHaveLength(1);
  expect((await row(c.id)).lawFirmReleasedAt).toBeNull();
});
