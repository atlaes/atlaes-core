/**
 * Payout readiness gate against PostgreSQL (refund decision & payout
 * release spec v1.5, 18 Dec 2026, §A): a GPR client hears nothing of the
 * payout until the published decision is matched to the escrow credit;
 * then exactly one combined invitation goes out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { PayoutFlowService } from '.';
import { PayoutEscrowService } from './escrow';
import { PayoutEmailService } from '../payout-emails';
import { ClientUpdatesService } from '../client-updates';
import { claimCase } from '../client-updates/case-columns';
import { clearPayoutAccountCache } from '../payout-accounts';
import { todayBerlin } from './deadlines';

const tag = Math.random().toString(36).slice(2, 8);
let userId = '';
let adminId = '';
let claimId = '';
let releaseId = '';
let decisionId = '';
const admin = () => ({ id: adminId });

const pdf = () =>
  new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
    type: 'application/pdf',
  });

const sentTemplates = async () =>
  (await PayoutEmailService.log(claimId))
    .filter((l) => l.status !== 'failed')
    .map((l) => l.template);

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
  clearPayoutAccountCache();
  const [u] = await db
    .insert(users)
    .values({ email: `rdy-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [a] = await db
    .insert(users)
    .values({
      email: `rdy-admin-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
  adminId = a.id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      status: 'submitted',
      firstName: 'Mei',
      lastName: 'Tanaka',
      currentCountry: 'Japan',
      lawFirmRef: '06301-26',
    })
    .returning();
  claimId = c.id;
});

afterAll(async () => {
  if (claimId) await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
});

describe('payout readiness gate (db)', () => {
  it('funds alone: no release, task, decision request or e-mail', async () => {
    const r = await PayoutFlowService.onFundsRecorded(claimId, {
      amountEur: 5000,
      valueDate: todayBerlin(),
    });
    releaseId = r.id;
    await PayoutFlowService.setInvoiceNumber(releaseId, 'RE-TEST-0001');
    await PayoutEscrowService.setDecisionDirectToClient(claimId, true, admin());
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.release).toBeNull();
    expect(st.tasks).toEqual([]);
    expect(st.decisionRequest.open).toBe(false);
    await PayoutEmailService.run(claimId);
    expect(await sentTemplates()).toEqual([]);
    const view = await PayoutEscrowService.adminView(claimId);
    expect(view.releases[0].readiness).toMatchObject({
      gated: true,
      matchedAt: null,
      gap: 'decision_missing',
    });
  });

  it('a decision with a different amount stays closed, saved links too', async () => {
    const d = await PayoutFlowService.recordDecision(
      claimId,
      {
        file: pdf(),
        receivedAt: todayBerlin(),
        refundAmountEur: 4800,
        runExtraction: false,
        confirmRefundDecision: true,
      },
      admin()
    );
    decisionId = d.id;
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.release).toBeNull();
    expect(st.decision).toBeNull();
    expect(st.tasks).toEqual([]);
    await expect(
      PayoutFlowService.confirmDecision(userId, decisionId)
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      PayoutFlowService.previewZe(userId, releaseId)
    ).rejects.toMatchObject({ status: 404 });
    expect(await sentTemplates()).toEqual([]);
    const view = await PayoutEscrowService.adminView(claimId);
    expect(view.releases[0].readiness).toMatchObject({
      gap: 'amount_mismatch',
      decisionAmountEur: 4800,
    });
    expect(view.decision?.openToClient).toBe(false);
    // The account page shows no decision either.
    const panel = await ClientUpdatesService.getAccountCase(userId);
    if (panel) {
      expect(panel.stage).not.toBe('payout');
      expect(panel.stage).not.toBe('decision');
      expect(
        panel.documents.some((x) => x.role === 'drv_refund_decision')
      ).toBe(false);
      expect(panel.activity.some((x) => x.kind === 'decision')).toBe(false);
    }
  });

  it('staff match needs a reason when the amounts differ', async () => {
    await expect(
      PayoutFlowService.matchRelease(releaseId, {}, admin())
    ).rejects.toMatchObject({ status: 400, code: 'reason_required' });
    await PayoutFlowService.matchRelease(
      releaseId,
      { note: 'Law firm confirmed: interest added by DRV' },
      admin()
    );
    await expect(
      PayoutFlowService.matchRelease(releaseId, { note: 'again' }, admin())
    ).rejects.toMatchObject({ status: 409 });
    const [rel] = await db
      .select()
      .from(payoutReleases)
      .where(eq(payoutReleases.id, releaseId));
    expect(rel.decisionId).toBe(decisionId);
    expect(rel.matchedBy).toBe(adminId);
    const view = await PayoutEscrowService.adminView(claimId);
    expect(view.decision?.openToClient).toBe(true);
    expect(view.releases[0].readiness.approval).toEqual({
      by: expect.stringMatching(/@example\.com$/),
      reason: 'Law firm confirmed: interest added by DRV',
    });
  });

  it('after the match: the review opens, one combined invitation', async () => {
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.decision?.id).toBe(decisionId);
    expect(st.release?.id).toBe(releaseId);
    // The payout task follows once the decision is reviewed (one journey).
    expect(st.tasks.map((t) => t.kind)).toEqual(['review_decision']);
    expect(await sentTemplates()).toEqual(['E1R']);
    await PayoutEmailService.run(claimId);
    expect(await sentTemplates()).toEqual(['E1R']);
    // The CS waiting sequence ran until now and stops with the invitation.
    const [cs] = await db
      .select({ reason: claimCase.clientUpdateStopReason })
      .from(claimCase)
      .where(eq(claimCase.id, claimId));
    expect(cs.reason).toBe('payout_invitation');
    const panel = await ClientUpdatesService.getAccountCase(userId);
    if (panel)
      expect(
        panel.documents.some((x) => x.role === 'drv_refund_decision')
      ).toBe(true);
  });
});

describe('direct route is not gated (db)', () => {
  let directUser = '';
  let directClaim = '';

  beforeAll(async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `rdy-direct-${tag}@example.com`, emailVerified: true })
      .returning();
    directUser = u.id;
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId: directUser,
        status: 'submitted',
        caseType: 'drv_refund',
        handlingRoute: 'direct',
        firstName: 'Jo',
        lastName: 'Example',
      })
      .returning();
    directClaim = c.id;
  });

  afterAll(async () => {
    if (directClaim)
      await db.delete(claimsTable).where(eq(claimsTable.id, directClaim));
  });

  it('the decision alone opens the review and ends the CS updates', async () => {
    const d = await PayoutFlowService.recordDecision(
      directClaim,
      {
        file: pdf(),
        receivedAt: todayBerlin(),
        runExtraction: false,
        confirmRefundDecision: true,
      },
      admin()
    );
    const st = await PayoutFlowService.getClientState(directUser);
    expect(st.payoutRoute).toBe('direct_to_client');
    expect(st.decision?.id).toBe(d.id);
    const [cs] = await db
      .select({ reason: claimCase.clientUpdateStopReason })
      .from(claimCase)
      .where(eq(claimCase.id, directClaim));
    expect(cs.reason).toBe('decision');
    // Was a 404 while the gate covered the direct route too.
    await PayoutFlowService.confirmDecision(directUser, d.id);
    const after = await PayoutFlowService.getClientState(directUser);
    expect(after.decision?.reviewOutcome).toBe('confirmed');
  });
});
