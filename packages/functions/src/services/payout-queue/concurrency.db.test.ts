/**
 * Payout handover v1.6 §5: two Mark paid saves for the same law firm and
 * day cannot both use the same free capacity. Real PostgreSQL, own firm.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { clearPayoutAccountCache } from '../payout-accounts';
import { OpsSettingsService } from '../ops-settings';
import * as deadlines from '../payout-flow/deadlines';
import * as working from './config';
import { PayoutQueueService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const today = '2026-12-21';
let firmId = '';
let userId = '';
let staffId = '';
const claimIds: string[] = [];

async function release(name: string, client: number, signedAt: string) {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId,
      firstName: name,
      lastName: tag,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(claim.id);
  await db.insert(payoutReleases).values({
    claimId: claim.id,
    amountReceivedEur: (client + 2500).toFixed(2),
    valueDate: '2026-12-01',
    feeEur: '2500.00',
    feeCapped: true,
    lawFirmFeeEur: '178.50',
    atlaesShareEur: '2321.50',
    clientAmountEur: client.toFixed(2),
    invoiceNumber: `RE-${name}`,
    status: 'signed',
    signedAt: new Date(signedAt),
    route: 'A',
    account: {
      accountHolder: name,
      bank: 'Test Bank',
      country: 'DE',
      currency: 'EUR',
      iban: 'DE89370400440532013000',
    },
  });
  return claim.id;
}

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  vi.spyOn(deadlines, 'todayBerlin').mockImplementation(() => today);
  vi.spyOn(OpsSettingsService, 'closures').mockResolvedValue(new Set());
  vi.spyOn(working, 'dailyTransferLimitEur').mockReturnValue(50_000);
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, contactEmail: `cf-${tag}@example.com` })
    .returning();
  firmId = firm.id;
  const [client] = await db
    .insert(users)
    .values({ email: `qc-client-${tag}@example.com`, emailVerified: true })
    .returning();
  const [staff] = await db
    .insert(users)
    .values({ email: `qc-staff-${tag}@example.com`, emailVerified: true })
    .returning();
  userId = client.id;
  staffId = staff.id;
  await release('First', 30_000, '2026-12-01T09:00:00Z');
  await release('Second', 30_000, '2026-12-02T09:00:00Z');
});

afterAll(async () => {
  vi.restoreAllMocks();
  if (claimIds.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('Mark paid under concurrency (v1.6 §5)', () => {
  it('two saves at once cannot both pass the daily limit', async () => {
    const v = await PayoutQueueService.listQueue(firmId);
    const clientLines = v.cases.flatMap((c) =>
      c.lines.filter((l) => l.kind === 'client')
    );
    expect(clientLines.map((l) => l.amount)).toEqual([30_000, 30_000]);
    const results = await Promise.allSettled(
      clientLines.map((l) =>
        PayoutQueueService.markLinePaid({
          firmId,
          lineId: l.id,
          paidOn: today,
          seen: { amount: l.amount, part: l.part, parts: l.parts },
          actorId: staffId,
        })
      )
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(String(refused[0].reason?.message)).toMatch(/over the daily limit/);
    const paid = await db
      .select({ id: payoutLines.id })
      .from(payoutLines)
      .where(
        and(
          inArray(payoutLines.claimId, claimIds),
          eq(payoutLines.kind, 'client'),
          eq(payoutLines.status, 'paid')
        )
      );
    expect(paid).toHaveLength(1);
  });

  it('15 saves at once do not use up the database connections', async () => {
    vi.spyOn(working, 'dailyTransferLimitEur').mockReturnValue(5_000_000);
    const own = new Set<string>();
    for (let i = 0; i < 15; i++)
      own.add(await release(`Many${i}`, 1000 + i, '2026-12-03T09:00:00Z'));
    const lines = (await PayoutQueueService.listQueue(firmId)).cases
      .flatMap((c) => c.lines)
      .filter((l) => l.kind === 'client' && l.amount < 2000);
    expect(lines).toHaveLength(15);
    const saves = Promise.all(
      lines.map((l) =>
        PayoutQueueService.markLinePaid({
          firmId,
          lineId: l.id,
          paidOn: today,
          actorId: staffId,
        })
      )
    );
    const frozen = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('frozen')), 20_000)
    );
    await Promise.race([saves, frozen]);
    // The pool still answers something else.
    await Promise.race([db.execute(sql`select 1`), frozen]);
    const audits = await db
      .select({ claimId: auditLogs.resourceId })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'payout_line_paid'),
          inArray(auditLogs.resourceId, [...own])
        )
      );
    expect(audits.map((a) => a.claimId).sort()).toEqual([...own].sort());
  }, 40_000);
});
