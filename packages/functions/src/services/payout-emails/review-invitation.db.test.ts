/**
 * The GPR review invitation (launch handover ch. 09) against PostgreSQL: one
 * mail and one Trustpilot copy per claim, whatever happens at the same time,
 * the destination of the first attempt, and who gets none.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { reviewInvitations } from '../../drizzle/schema/after-payout';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import payoutAdmin from '../../routes/payout-admin';
import {
  DEFAULT_PAYOUT_REVIEWS,
  OpsSettingsService,
  reviewInvitationSettingSchema,
} from '../ops-settings';
import { PayoutEmailService } from '.';
import { ReviewInvitationService } from './review-invitation';
import * as send from './send';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin/payout', payoutAdmin);
const GOOGLE = 'https://g.page/r/sample/review';
const PROVEN = 'https://www.provenexpert.com/sample/';
const BCC = `invite-${tag}@example.com`;
const NOW = new Date('2027-01-08T10:00:00Z');
const claimIds: string[] = [];
const userIds: string[] = [];
let mails: send.RawMail[] = [];
let deliver: () => Promise<boolean>;
let setting = {};
let staffId = '';

const user = async (name: string) => {
  const [u] = await db
    .insert(users)
    .values({ email: `rv-${name}-${tag}@example.com`, emailVerified: true })
    .returning();
  userIds.push(u.id);
  return u;
};
async function payout(
  over: Partial<typeof payoutReleases.$inferInsert> = {},
  claim: Partial<typeof claimsTable.$inferInsert> = {}
) {
  const userId = claim.userId ?? (await user(`c${claimIds.length}`)).id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      firstName: 'Asha',
      lastName: 'Example',
      status: 'submitted',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      ...claim,
      userId,
    })
    .returning();
  claimIds.push(c.id);
  const releaseId = await release(c.id, over);
  return { claimId: c.id, releaseId, userId };
}
async function release(
  claimId: string,
  over: Partial<typeof payoutReleases.$inferInsert> = {}
) {
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      amountReceivedEur: '10000.00',
      valueDate: '2026-12-28',
      feeEur: '1178.50',
      feeCapped: false,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '1000.00',
      clientAmountEur: '8821.50',
      status: 'signed',
      signedAt: new Date('2026-12-29T09:00:00Z'),
      matchedAt: new Date('2026-12-28T09:00:00Z'),
      route: 'A',
      receiptStatus: 'confirmed',
      receiptStatusAt: new Date('2027-01-07T09:00:00Z'),
      ...over,
    })
    .returning();
  await db.insert(payoutLines).values({
    claimId,
    payoutReleaseId: r.id,
    kind: 'client',
    route: 'A',
    recipient: 'Asha Example',
    amount: '8821.50',
    account: 'DE89370400440532013000',
    transferMethod: 'SEPA',
    reference: 'Beitragserstattung',
    status: 'paid',
    paidOn: '2027-01-05',
  });
  return r.id;
}
const run = (claimId: string) => ReviewInvitationService.run(claimId, NOW);
const rowOf = async (claimId: string) =>
  (
    await db
      .select()
      .from(reviewInvitations)
      .where(eq(reviewInvitations.claimId, claimId))
  )[0];

beforeAll(async () => {
  vi.spyOn(OpsSettingsService, 'reviewInvitation').mockImplementation(
    async () => reviewInvitationSettingSchema.parse(setting)
  );
  vi.spyOn(OpsSettingsService, 'payoutReviews').mockResolvedValue({
    ...DEFAULT_PAYOUT_REVIEWS,
    gpr: { links: [], trustpilotBcc: BCC },
  });
  vi.spyOn(send, 'sendRawPayoutEmail').mockImplementation(async (m) => {
    const ok = await deliver();
    if (ok) mails.push(m);
    return ok;
  });
  staffId = (await user('staff')).id;
});
beforeEach(() => {
  mails = [];
  deliver = async () => true;
  setting = {
    startsOn: '2027-01-01',
    googleUrl: GOOGLE,
    provenExpertUrl: PROVEN,
  };
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
});

describe('one invitation per claim', () => {
  it('two runs at the same moment send one mail with one copy', async () => {
    const p = await payout();
    deliver = () => new Promise((r) => setTimeout(() => r(true), 50));
    await Promise.all([run(p.claimId), run(p.claimId), run(p.claimId)]);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ bcc: BCC });
    expect(mails[0].text).toContain('has arrived safely. We’re delighted');
    expect(mails[0].html).toContain(GOOGLE);
    expect(mails[0].html).not.toContain(PROVEN);
    expect(await rowOf(p.claimId)).toMatchObject({
      status: 'sent',
      sentAt: NOW,
    });
    expect(await ReviewInvitationService.sentAt(p.claimId)).toEqual(NOW);
    // Another destination, an additional payout, the daily job: no more.
    setting = { ...setting, destination: 'provenexpert' };
    await release(p.claimId);
    await run(p.claimId);
    expect(mails).toHaveLength(1);
  });

  it('a failed send is no invitation; the retry keeps its destination', async () => {
    const p = await payout();
    deliver = async () => false;
    expect(await run(p.claimId)).toBe(false);
    expect(await ReviewInvitationService.sentAt(p.claimId)).toBeNull();
    expect(await ReviewInvitationService.view(p.claimId, NOW)).toMatchObject({
      state: 'failed',
    });
    setting = { ...setting, destination: 'provenexpert' };
    deliver = async () => true;
    expect(await run(p.claimId)).toBe(true);
    expect(mails).toHaveLength(1);
    expect(mails[0].html).toContain(GOOGLE);
    expect(await rowOf(p.claimId)).toMatchObject({
      attempts: 2,
      destination: 'google',
    });
  });

  it('an attempt that never ended is not repeated and not called sent', async () => {
    const p = await payout();
    await db.insert(reviewInvitations).values({
      claimId: p.claimId,
      destination: 'google',
      url: GOOGLE,
      opening: 'confirmed',
      status: 'sending',
    });
    expect(await run(p.claimId)).toBe(false);
    expect(mails).toHaveLength(0);
    expect(await ReviewInvitationService.sentAt(p.claimId)).toBeNull();
  });

  it('the older e-mail counts as the invitation', async () => {
    const p = await payout();
    await db.insert(payoutEmailLog).values({
      claimId: p.claimId,
      template: 'mark',
      eventKey: `REVIEWINV:${p.claimId}`,
      templateVersion: 'v1',
      recipient: 'x@example.com',
      status: 'settled',
      sentAt: new Date('2026-12-01T08:00:00Z'),
    });
    expect(await run(p.claimId)).toBe(false);
    expect((await ReviewInvitationService.view(p.claimId, NOW))?.state).toBe(
      'sent'
    );
  });

  it('a hold that comes in between stops it and leaves nothing behind', async () => {
    const p = await payout();
    const real = OpsSettingsService.payoutReviews;
    vi.mocked(OpsSettingsService.payoutReviews).mockImplementationOnce(
      async () => {
        await db
          .update(claimsTable)
          .set({ payoutHoldAt: NOW, payoutHoldReason: 'Check' })
          .where(eq(claimsTable.id, p.claimId));
        return real();
      }
    );
    expect(await run(p.claimId)).toBe(false);
    expect(mails).toHaveLength(0);
    expect(await rowOf(p.claimId)).toBeUndefined();
    await db
      .update(claimsTable)
      .set({ payoutHoldAt: null, payoutHoldReason: null })
      .where(eq(claimsTable.id, p.claimId));
    expect(await run(p.claimId)).toBe(true);
    expect(mails).toHaveLength(1);
  });
});

describe('nobody is invited', () => {
  it.each([
    ['while it is off', {}, {}, { startsOn: null }],
    [
      'for a payout completed before the start date',
      { completedAt: new Date('2026-12-31T12:00:00Z') },
      {},
      {},
    ],
    ['while the payout is held', { heldAt: NOW }, {}, {}],
    ['on a rejected claim', {}, { status: 'rejected' }, {}],
    ['at CompanyPension', {}, { caseType: 'bav_cashout' }, {}],
  ] as const)('%s', async (_name, over, claim, off) => {
    setting = { ...setting, ...off };
    const p = await payout(over, claim);
    expect(await run(p.claimId)).toBe(false);
    expect(mails).toHaveLength(0);
    expect(await rowOf(p.claimId)).toBeUndefined();
  });

  it('who opted out, on any claim; staff only record it', async () => {
    const p = await payout();
    await db.insert(staffRoles).values({ userId: staffId, role: 'caller' });
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, staffId));
    const token = AuthService.generateTokens({
      userId: staffId,
      email: `rv-staff-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
    const put = (body: unknown) =>
      app.request(`/api/admin/payout/claims/${p.claimId}/review-opt-out`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    const out = { optedOut: true, note: 'E-mail of 7 January' };
    expect((await put(out)).status).toBe(403);
    await db
      .update(staffRoles)
      .set({ role: 'case_manager' })
      .where(eq(staffRoles.userId, staffId));
    expect((await put({ optedOut: true, note: '' })).status).toBe(400);
    expect((await put(out)).status).toBe(200);
    expect((await put(out)).status).toBe(200);
    const other = await payout({}, { userId: p.userId });
    expect(await run(p.claimId)).toBe(false);
    expect(await run(other.claimId)).toBe(false);
    expect(mails).toHaveLength(0);
    const log = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, p.claimId));
    expect(log.filter((l) => l.action === 'review_opt_out')).toHaveLength(1);
  });
});

describe('with the payout e-mails', () => {
  it('off: a thank-you without a review; on: the invitation instead', async () => {
    const recent = new Date();
    const confirmed = { receiptStatus: 'confirmed', receiptStatusAt: recent };
    setting = { startsOn: null };
    const a = await payout(confirmed);
    await PayoutEmailService.run(a.claimId);
    const thanks = mails.filter((m) =>
      /Thank you for trusting/.test(m.subject)
    );
    expect(thanks).toHaveLength(1);
    expect(thanks[0].bcc ?? null).toBeNull();
    expect(await ReviewInvitationService.sentAt(a.claimId)).toBeNull();

    mails = [];
    setting = { startsOn: '2020-01-01', googleUrl: GOOGLE };
    const b = await payout(confirmed);
    await PayoutEmailService.run(b.claimId);
    await PayoutEmailService.run(b.claimId);
    expect(mails.filter((m) => m.bcc === BCC)).toHaveLength(1);
    expect(
      mails.filter((m) => /Thank you for trusting/.test(m.subject))
    ).toHaveLength(0);
  });
});
