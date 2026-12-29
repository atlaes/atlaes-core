/**
 * Formal objection deadline against PostgreSQL (refund decision & payout
 * release spec v1.5): verified dates only, immediate internal alerts, no
 * client contact, CS updates keep running.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

import { db } from '../../utils/db';
import { logger } from '../../utils/logger';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { claimCase } from '../client-updates/case-columns';
import { addDaysIso, todayBerlin } from './deadlines';
import { PayoutFlowService } from '.';
import { PayoutEscrowService } from './escrow';
import { PayoutEmailService } from '../payout-emails';

const tag = Math.random().toString(36).slice(2, 8);
const today = todayBerlin();
let userId = '';
let adminId = '';
let firmId = '';
let claimId = '';
let decisionId = '';
const admin = () => ({ id: adminId });
// Without SES the mailer logs the recipient instead of sending. The firm
// has an address on file and must still get nothing: only an admin
// contacts it.
const info = vi.spyOn(logger, 'info');
const firmMails = () =>
  info.mock.calls.filter(([m]) =>
    String(m).includes(`dl-firm-${tag}@example.com`)
  );
const pdf = () =>
  new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
    type: 'application/pdf',
  });
const alerts = async () =>
  (await db.select().from(payoutTasks).where(eq(payoutTasks.claimId, claimId)))
    .filter((t) => t.kind.startsWith('deadline_') && t.status === 'open')
    .map((t) => t.kind);

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `dl-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [a] = await db
    .insert(users)
    .values({
      email: `dl-admin-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
  adminId = a.id;
  const [f] = await db
    .insert(lawFirms)
    .values({
      name: `Firm ${tag}`,
      contactEmail: `dl-firm-${tag}@example.com`,
    })
    .returning();
  firmId = f.id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      status: 'submitted',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      lawFirmId: firmId,
      firstName: 'Mei',
      lastName: 'Example',
    })
    .returning();
  claimId = c.id;
});

afterAll(async () => {
  info.mockRestore();
  if (claimId) await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
  if (firmId) await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('formal objection deadline (db)', () => {
  it('decision first, no funds: alerts admin at once, not the firm or the client', async () => {
    const d = await PayoutFlowService.recordDecision(
      claimId,
      {
        file: pdf(),
        receivedAt: addDaysIso(today, -60),
        refundAmountEur: 5000,
        runExtraction: false,
        confirmRefundDecision: true,
      },
      admin()
    );
    decisionId = d.id;
    expect(d.formalDeadline).toEqual({ status: 'unverified', date: null });
    expect(await alerts()).toEqual(['deadline_unverified']);
    expect(firmMails()).toEqual([]);
    expect(await PayoutEmailService.log(claimId)).toEqual([]);
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.tasks).toEqual([]);
    // The regular CS updates keep running.
    const [cs] = await db
      .select({ stopped: claimCase.clientUpdateStoppedAt })
      .from(claimCase)
      .where(eq(claimCase.id, claimId));
    expect(cs.stopped).toBeNull();
    // Daily runs open no second alert and still leave the firm alone.
    await PayoutEmailService.run(claimId);
    expect(await alerts()).toEqual(['deadline_unverified']);
    expect(firmMails()).toEqual([]);
  });

  it('rejects half or impossible dates', async () => {
    await expect(
      PayoutFlowService.updateDecision(
        claimId,
        decisionId,
        { objectionDeadline: addDaysIso(today, 20) },
        admin()
      )
    ).rejects.toMatchObject({ status: 400 });
  });

  it('a verified short deadline replaces the alert', async () => {
    const deadline = addDaysIso(today, 5);
    const d = await PayoutFlowService.updateDecision(
      claimId,
      decisionId,
      { notificationDate: addDaysIso(today, -25), objectionDeadline: deadline },
      admin()
    );
    expect(d.formalDeadline).toEqual({ status: 'verified', date: deadline });
    expect(await alerts()).toEqual(['deadline_short']);
    expect(firmMails()).toEqual([]);
    const view = await PayoutEscrowService.adminView(claimId);
    expect(view.decision).toMatchObject({
      decisionId,
      notificationDate: addDaysIso(today, -25),
      formalDeadline: { status: 'verified', date: deadline },
    });
  });

  it('the receipt date no longer moves the deadline', async () => {
    const d = await PayoutFlowService.updateDecision(
      claimId,
      decisionId,
      { receivedAt: addDaysIso(today, -50) },
      admin()
    );
    expect(d.formalDeadline?.date).toBe(addDaysIso(today, 5));
  });

  it('withdrawing the dates alerts again', async () => {
    await PayoutFlowService.updateDecision(
      claimId,
      decisionId,
      { notificationDate: null, objectionDeadline: null },
      admin()
    );
    expect(await alerts()).toEqual(['deadline_unverified']);
    expect(firmMails()).toEqual([]);
  });

  it('funds much later: the client gets a current review date', async () => {
    const long = addDaysIso(today, 60);
    await PayoutFlowService.updateDecision(
      claimId,
      decisionId,
      { notificationDate: addDaysIso(today, -5), objectionDeadline: long },
      admin()
    );
    expect(await alerts()).toEqual([]);
    const [before] = await db
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.id, decisionId));
    expect(before.clientReviewBy < today).toBe(true);
    await PayoutFlowService.onFundsRecorded(claimId, {
      amountEur: 5000,
      valueDate: today,
    });
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.decision?.clientReviewBy).toBe(addDaysIso(today, 14));
    expect(st.decision?.formalDeadline).toEqual({
      status: 'verified',
      date: long,
    });
  });

  it('legacy calculated dates are never shown as verified', async () => {
    await db
      .update(payoutDecisions)
      .set({ deadlineVerifiedAt: null })
      .where(eq(payoutDecisions.id, decisionId));
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.decision?.formalDeadline).toEqual({
      status: 'unverified',
      date: null,
    });
  });
});
