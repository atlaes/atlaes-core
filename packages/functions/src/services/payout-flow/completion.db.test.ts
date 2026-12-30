/**
 * Completion of a payout (launch handover ch. 09) and the move to the new
 * signing reminders, against PostgreSQL. Sample IBAN only.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { opsSettings } from '../../drizzle/schema/ops-settings';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { PayoutEmailService } from '../payout-emails';
import { OpsSettingsService, clearOpsSettingsCache } from '../ops-settings';
import { PayoutEscrowService } from './escrow';

const tag = Math.random().toString(36).slice(2, 8);
const claimIds: string[] = [];
let staffId = '';
let n = 0;

// Sent on Wednesday 6 January 2027: working day 10 is 20 January.
const SENT = '2027-01-06';
const DAY_9 = new Date('2027-01-19T10:00:00Z');
const DAY_10 = new Date('2027-01-20T10:00:00Z');

async function sentPayout(paid: ('paid' | 'open')[] = ['paid']) {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `cp-${n}-${tag}@example.com`, emailVerified: true })
    .returning();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'submitted',
      firstName: 'Robin',
      lastName: 'Example',
      currentCountry: 'Germany',
    })
    .returning();
  claimIds.push(c.id);
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId: c.id,
      amountReceivedEur: '30000.00',
      valueDate: '2027-01-04',
      feeEur: '2500.00',
      feeCapped: true,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '2321.50',
      clientAmountEur: '27500.00',
      invoiceNumber: 'RE-1',
      status: 'signed',
      matchedAt: new Date('2027-01-04T09:00:00Z'),
      signedAt: new Date('2027-01-05T09:00:00Z'),
      route: 'A',
      account: {
        accountHolder: 'Robin Example',
        bank: 'Test Bank',
        country: 'DE',
        currency: 'EUR',
        iban: 'DE89370400440532013000',
      },
    })
    .returning();
  await db.insert(payoutLines).values(
    paid.map((status, i) => ({
      claimId: c.id,
      payoutReleaseId: r.id,
      kind: 'client' as const,
      route: 'A',
      recipient: 'Robin Example',
      amount: (27500 / paid.length).toFixed(2),
      account: 'DE89370400440532013000',
      transferMethod: 'SEPA',
      reference: 'Beitragserstattung',
      part: i + 1,
      parts: paid.length,
      status,
      paidOn: status === 'paid' ? SENT : null,
    }))
  );
  return { userId: u.id, claimId: c.id, releaseId: r.id };
}
const row = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const audits = async (claimId: string, action: string) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.resourceId, claimId), eq(auditLogs.action, action))
    );
const startOn = (startsOn: string | null) =>
  vi
    .spyOn(OpsSettingsService, 'payoutCompletion')
    .mockResolvedValue({ startsOn });

beforeAll(async () => {
  const [s] = await db
    .insert(users)
    .values({
      email: `cp-staff-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  staffId = s.id;
  vi.spyOn(OpsSettingsService, 'closures').mockResolvedValue(new Set());
});
afterAll(async () => {
  vi.restoreAllMocks();
  if (claimIds.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
});

describe('completion of a payout', () => {
  it('off by default; from the start date on working day 10, once', async () => {
    const { claimId, releaseId } = await sentPayout();
    await PayoutEmailService.run(claimId, DAY_10);
    expect((await row(releaseId)).completedAt).toBeNull();

    startOn('2027-01-01');
    await PayoutEmailService.run(claimId, DAY_9);
    expect((await row(releaseId)).completedAt).toBeNull();
    await Promise.all([
      PayoutEmailService.run(claimId, DAY_10),
      PayoutEmailService.run(claimId, DAY_10),
    ]);
    const done = await row(releaseId);
    expect(done).toMatchObject({
      completionReason: 'no_issue_reported',
      // Silence is not a confirmation.
      receiptStatus: null,
      completion: { dispatchedOn: SENT, dueOn: '2027-01-20' },
    });
    expect(await audits(claimId, 'payout_completed')).toHaveLength(1);
    // The claim itself stays as it was.
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    expect(claim.status).toBe('submitted');

    // A later confirmation adds evidence, no second completion.
    await PayoutEscrowService.staffReceipt(
      claimId,
      releaseId,
      'confirmed',
      { source: 'email' },
      { id: staffId }
    );
    const later = await row(releaseId);
    expect(later.completionReason).toBe('no_issue_reported');
    expect(later.completedAt).toEqual(done.completedAt);
    expect(later.receiptStatus).toBe('confirmed');
    expect(later.completion?.confirmedLater).toMatchObject({
      by: 'staff',
      source: 'email',
    });
    expect(await audits(claimId, 'payout_completed')).toHaveLength(1);
  });

  it('a confirmation completes at once, with who and how', async () => {
    startOn(null);
    const { userId, claimId, releaseId } = await sentPayout();
    await PayoutEscrowService.clientReceipt(userId, releaseId, 'confirmed');
    await PayoutEscrowService.clientReceipt(userId, releaseId, 'confirmed');
    expect(await row(releaseId)).toMatchObject({
      completionReason: 'receipt_confirmed',
      completion: {
        by: 'client',
        source: 'account',
        actorId: userId,
        dispatchedOn: SENT,
      },
    });
    expect(await audits(claimId, 'payout_completed')).toHaveLength(1);
  });

  it('a reported problem pauses it, or takes it back afterwards', async () => {
    startOn('2027-01-01');
    const a = await sentPayout();
    await PayoutEscrowService.clientReceipt(
      a.userId,
      a.releaseId,
      'not_received'
    );
    await PayoutEmailService.run(a.claimId, DAY_10);
    expect((await row(a.releaseId)).completedAt).toBeNull();

    const b = await sentPayout();
    await PayoutEmailService.run(b.claimId, DAY_10);
    expect((await row(b.releaseId)).completedAt).not.toBeNull();
    await PayoutEscrowService.clientReceipt(
      b.userId,
      b.releaseId,
      'not_received'
    );
    expect(await row(b.releaseId)).toMatchObject({
      completedAt: null,
      completionReason: null,
    });
    expect(
      await audits(b.claimId, 'payout_completion_taken_back')
    ).toHaveLength(1);
  });

  it('a hold or an open second instalment keeps it open', async () => {
    startOn('2027-01-01');
    const part = await sentPayout(['paid', 'open']);
    await PayoutEmailService.run(part.claimId, DAY_10);
    expect((await row(part.releaseId)).completedAt).toBeNull();
    const held = await sentPayout();
    await PayoutEscrowService.setPayoutHold(held.claimId, 'Question', {
      id: staffId,
    });
    await PayoutEmailService.run(held.claimId, DAY_10);
    expect((await row(held.releaseId)).completedAt).toBeNull();
  });
});

describe('migration 0087: saved reminder settings', () => {
  const update = readFileSync(
    join(
      __dirname,
      '../../drizzle/migrations/0087_payout_completion_and_reminders.sql'
    ),
    'utf8'
  )
    .split('--> statement-breakpoint')
    .pop()!;
  const old = { reminderDays: [7, 14], followUpDays: 30, lateReviewDays: 5 };

  it('moves only the untouched GPR defaults', async () => {
    const saved = async (value: unknown) => {
      await db.delete(opsSettings).where(eq(opsSettings.key, 'payout_timers'));
      await db.insert(opsSettings).values({ key: 'payout_timers', value });
      await db.execute(sql.raw(update));
      const [r] = await db
        .select()
        .from(opsSettings)
        .where(eq(opsSettings.key, 'payout_timers'));
      return r.value;
    };
    try {
      expect(await saved({ gpr: old, bav: old })).toEqual({
        gpr: { reminderDays: [3, 7, 14], followUpDays: 21, lateReviewDays: 5 },
        bav: old,
      });
      const chosen = { gpr: { ...old, reminderDays: [5, 10] }, bav: old };
      expect(await saved(chosen)).toEqual(chosen);
    } finally {
      await db.delete(opsSettings).where(eq(opsSettings.key, 'payout_timers'));
      clearOpsSettingsCache();
    }
  });
});
