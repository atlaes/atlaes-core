/**
 * The backfills of migrations 0049 and 0057 on cases from before spec v1.5,
 * run from the migration files against PostgreSQL.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';

const tag = Math.random().toString(36).slice(2, 8);
const claimIds: string[] = [];
let userId = '';

const updates = (file: string) =>
  fs
    .readFileSync(
      path.join(__dirname, '../../drizzle/migrations', file),
      'utf8'
    )
    .split('--> statement-breakpoint')
    .filter((s) => /^UPDATE/m.test(s));

async function kase(caseType: 'drv_refund' | 'bav_cashout' = 'drv_refund') {
  const [c] = await db
    .insert(claimsTable)
    .values({ userId, caseType, status: 'submitted' })
    .returning();
  claimIds.push(c.id);
  return c.id;
}
const decision = async (claimId: string, day: string) =>
  (
    await db
      .insert(payoutDecisions)
      .values({
        claimId,
        receivedAt: day,
        clientReviewBy: day,
        refundAmountEur: '4250.00',
        publishedAt: new Date(`${day}T10:00:00Z`),
        createdAt: new Date(`${day}T10:00:00Z`),
      } as typeof payoutDecisions.$inferInsert)
      .returning()
  )[0].id;
const release = async (
  claimId: string,
  over: Partial<typeof payoutReleases.$inferInsert>
) =>
  (
    await db
      .insert(payoutReleases)
      .values({
        claimId,
        amountReceivedEur: '4250.00',
        valueDate: '2026-11-03',
        feeEur: '414.38',
        lawFirmFeeEur: '178.50',
        atlaesShareEur: '235.88',
        clientAmountEur: '3835.62',
        ...over,
      } as typeof payoutReleases.$inferInsert)
      .returning()
  )[0].id;
const linked = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `backfill-${tag}@example.com`, emailVerified: true })
    .returning();
  userId = u.id;
});
afterAll(async () => {
  if (claimIds.length)
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
});

describe('backfill of payouts from before v1.5', () => {
  it('links a payout to the decision of its time and keeps tasks single', async () => {
    const at = (s: string) => new Date(s);
    const paid = await kase();
    const d1 = await decision(paid, '2026-11-01');
    await decision(paid, '2026-12-10');
    const signed = await release(paid, {
      status: 'signed',
      signedAt: at('2026-11-10T09:00:00Z'),
      receiptStatus: 'not_received',
      receiptStatusAt: at('2026-11-20T23:30:00Z'),
    });
    const early = await kase();
    await decision(early, '2026-12-10');
    const before = await release(early, {
      status: 'signed',
      signedAt: at('2026-11-10T09:00:00Z'),
    });
    const waiting = await kase();
    const d3 = await decision(waiting, '2026-11-01');
    const open = await release(waiting, {});
    const bav = await kase('bav_cashout');
    const bavRelease = await release(bav, {
      status: 'signed',
      signedAt: at('2026-11-10T09:00:00Z'),
      receiptStatus: 'not_received',
      receiptStatusAt: at('2026-11-20T10:00:00Z'),
    });
    const task = (claimId: string, dedupeKey: string, over = {}) => ({
      claimId,
      kind: 'payment_not_received',
      dedupeKey,
      detail: 'x',
      ...over,
    });
    await db.insert(payoutTasks).values([
      task(paid, `not_received:${signed}`),
      task(bav, `not_received:${bavRelease}`),
      task(early, `missing_funds:${tag}`, {
        kind: 'missing_funds',
        status: 'done',
        resolvedAt: at('2026-12-01T10:00:00Z'),
      }),
      task(early, `missing_funds:${tag}:open`, { kind: 'missing_funds' }),
    ] as (typeof payoutTasks.$inferInsert)[]);

    for (const s of [
      ...updates('0049_payout_readiness.sql'),
      ...updates('0057_payout_backfill_fixes.sql'),
      ...updates('0057_payout_backfill_fixes.sql'),
    ])
      await db.execute(sql.raw(s));

    expect(await linked(signed)).toMatchObject({
      decisionId: d1,
      matchedBy: 'backfill',
    });
    const none = await linked(before);
    expect(none.decisionId).toBeNull();
    expect(none.matchedAt).not.toBeNull();
    expect((await linked(open)).decisionId).toBe(d3);

    const rows = await db
      .select()
      .from(payoutTasks)
      .where(inArray(payoutTasks.claimId, claimIds));
    const keys = rows.map((r) => r.dedupeKey);
    expect(keys).toContain(`not_received:${signed}:2026-11-21`);
    expect(keys).toContain(`not_received:${bavRelease}`);
    const esc = (k: string) => rows.find((r) => r.dedupeKey === k)!.escalatedAt;
    expect(esc(`missing_funds:${tag}`)).not.toBeNull();
    expect(esc(`missing_funds:${tag}:open`)).toBeNull();
  });
});
