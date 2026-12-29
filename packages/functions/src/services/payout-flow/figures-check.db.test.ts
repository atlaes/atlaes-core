/**
 * Figures held for staff against PostgreSQL (spec v1.5, screen 2): an
 * invoice that differs from the release keeps the invitation, the amounts
 * and the signature back until it is corrected.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { invoices } from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { PayoutFlowService } from '.';
import { PayoutEmailService } from '../payout-emails';
import { clearPayoutAccountCache } from '../payout-accounts';
import { todayBerlin } from './deadlines';

const tag = Math.random().toString(36).slice(2, 8);
let userId = '';
let adminId = '';
let claimId = '';
let releaseId = '';
let decisionId = '';
let invoiceId = '';
const number = `RE-${tag}`;

const invited = async () =>
  (await PayoutEmailService.log(claimId)).filter((l) => l.status !== 'failed')
    .length;
const openTasks = () =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, claimId),
        eq(payoutTasks.kind, 'figures_check'),
        eq(payoutTasks.status, 'open')
      )
    );

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02 1001 0010 0006 8201 01';
  clearPayoutAccountCache();
  const [u] = await db
    .insert(users)
    .values({ email: `fig-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [a] = await db
    .insert(users)
    .values({
      email: `fig-admin-${tag}@example.com`,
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
      lawFirmRef: '06302-26',
    })
    .returning();
  claimId = c.id;
  const d = await PayoutFlowService.recordDecision(
    claimId,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'bescheid.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: todayBerlin(),
      refundAmountEur: 4250,
      runExtraction: false,
      confirmRefundDecision: true,
    },
    { id: adminId }
  );
  decisionId = d.id;
  const r = await PayoutFlowService.onFundsRecorded(claimId, {
    amountEur: 4250,
    valueDate: todayBerlin(),
  });
  releaseId = r.id;
});

afterAll(async () => {
  if (!claimId) return;
  await db.delete(invoices).where(eq(invoices.claimId, claimId));
  await db.delete(claimsTable).where(eq(claimsTable.id, claimId));
});

describe('payout figures check (db)', () => {
  it('holds the release when the invoice differs', async () => {
    const [row] = await db
      .insert(invoices)
      .values({
        claimId,
        provider: 'none',
        status: 'issued',
        invoiceNumber: number,
        grossAmount: '285.88',
        taxRatePercent: '19',
        voucherDate: todayBerlin(),
      })
      .returning();
    invoiceId = row.id;
    await PayoutFlowService.setInvoiceNumber(releaseId, number);

    const tasks = await openTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].detail).toContain(
      'The invoice is for €285.88, the release has €235.88.'
    );
    expect(await invited()).toBe(0);
    // A repeated run does not add a second task.
    await PayoutEmailService.run(claimId);
    expect(await openTasks()).toHaveLength(1);
  });

  it('shows the client no amounts and refuses the signature', async () => {
    await PayoutFlowService.confirmDecision(userId, decisionId);
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.release?.breakdown).toBeNull();
    expect(st.release?.blockers).toContain('figures_check');
    await expect(
      PayoutFlowService.sign(userId, releaseId, {
        signatureDataUrl: '',
        ip: null,
        version: '',
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  it('opens the payout once the invoice matches', async () => {
    await db
      .update(invoices)
      .set({ grossAmount: '235.88' })
      .where(eq(invoices.id, invoiceId));
    await PayoutEmailService.run(claimId);
    expect(await openTasks()).toHaveLength(0);
    expect(await invited()).toBeGreaterThan(0);
    const st = await PayoutFlowService.getClientState(userId);
    expect(st.release?.blockers).not.toContain('figures_check');
    expect(st.release?.breakdown?.rows.map((r) => r.value)).toEqual([
      4250, 414.38, 3835.62,
    ]);
    // No account on file: the client chooses how to be paid.
    expect(st.release?.sepaReady).toBe(false);
  });
});
