/**
 * The staff note about the 14-day window of a withdrawal: for a client from
 * before the platform, nothing is counted from the day the case was created
 * here. Against PostgreSQL.
 */
import { afterAll, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

vi.mock('./email', async (original) => ({
  ...(await original<object>()),
  sendOpsClaimAttentionEmail: vi.fn(async () => true),
}));

import { withdrawalWindowText } from '../../../../apps/admin/lib/withdrawal-window';
import { db } from '../utils/db';
import { auditLogs, users } from '../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';
import * as mail from './email';
import { ContractWithdrawalService } from './contract-withdrawal';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];
const claimIds: string[] = [];
const opsMail = vi.mocked(mail.sendOpsClaimAttentionEmail);

async function withdrawn(payoutOnly: boolean) {
  const [u] = await db
    .insert(users)
    .values({
      email: `old-mandate-${payoutOnly}-${tag}@example.com`,
      emailVerified: true,
    })
    .returning();
  userIds.push(u.id);
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'processing',
      workflowState: 'processing',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      firstName: 'Ana',
      lastName: 'Specimen',
      payoutOnly,
      createdAt: new Date(Date.now() - 3 * 86_400_000),
    })
    .returning();
  claimIds.push(c.id);
  opsMail.mockClear();
  const result = await ContractWithdrawalService.confirm({
    claimId: c.id,
    actorUserId: u.id,
  });
  expect(opsMail).toHaveBeenCalledTimes(1);
  const [stored] = await db
    .select()
    .from(contractWithdrawals)
    .where(eq(contractWithdrawals.claimId, c.id));
  return {
    result,
    stored,
    view: (await ContractWithdrawalService.view(c.id))!,
    note: opsMail.mock.calls[0][0].detailLines!.join('\n'),
  };
}

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

it('an old mandate is checked by hand, and the withdrawal counts as before', async () => {
  const w = await withdrawn(true);
  expect(w.note).toContain('Contract date unknown');
  expect(w.note).toContain('mandate from before the platform');
  expect(w.note).not.toMatch(/Within|Outside/);
  expect(w.view).toMatchObject({
    oldMandate: true,
    contractDate: null,
    days: null,
    withinWindow: null,
  });
  expect(withdrawalWindowText(w.view)).toMatch(/Check its date .* by hand/);
  expect(w.stored.receivedAt).toBeInstanceOf(Date);
  expect(w.result.revocationRequired).toBe(true);
});

it('a claim made here keeps its count', async () => {
  const w = await withdrawn(false);
  expect(w.note).toContain('Within the 14-day window (3 days)');
  expect(w.view).toMatchObject({
    oldMandate: false,
    days: 3,
    withinWindow: true,
  });
  expect(withdrawalWindowText(w.view)).toBe(
    '3 days after the contract, within the 14-day window.'
  );
});
