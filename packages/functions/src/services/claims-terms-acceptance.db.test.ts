/**
 * Terms & Conditions acceptance on a claim (migration 0047): the claim start
 * records the version the client agreed to, and the submit — "By
 * submitting, you agree" — replaces it with the acceptance that concluded
 * the contract. Validation and dispatch are stubbed; the claim update, the
 * audit rows and the draft guard run against PostgreSQL.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { auditLogs, users } from '../drizzle/schema/shared';
import { ClaimsApplicationService } from './claims-application';
import { ClaimReviewService } from './claim-review';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];

async function newUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `terms-${tag}-${userIds.length}@example.com`,
      emailVerified: true,
      authProvider: 'magic_link',
    })
    .returning();
  userIds.push(u.id);
  return u.id;
}

/** Lets submitClaim through without a complete claim or a real dispatch. */
function stubSubmission() {
  const service = ClaimsApplicationService as any;
  vi.spyOn(service, 'validateForSubmission').mockResolvedValue({
    isValid: true,
    errors: [],
    warnings: [],
  });
  vi.spyOn(service, 'applyProviderAddress').mockResolvedValue(undefined);
  vi.spyOn(service, 'dispatchSubmittedClaim').mockResolvedValue(undefined);
  vi.spyOn(ClaimReviewService, 'startReview').mockResolvedValue(undefined);
}

/** A draft from before "order first" (orders.db.test.ts has the new ones). */
const oldFlow = (claimId: string) =>
  db
    .update(claimsTable)
    .set({ orderFlow: null })
    .where(eq(claimsTable.id, claimId));

async function claimRow(claimId: string) {
  const [r] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return r;
}

async function auditRow(userId: string, action: string) {
  const [r] = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, userId), eq(auditLogs.action, action)));
  return r;
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (userIds.length) {
    await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
    await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }
});

describe('terms acceptance', () => {
  it('records the claim-start acceptance and replaces it on submit', async () => {
    const userId = await newUser();
    const created = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund',
      null,
      {},
      { version: '2026-12-17', ip: '203.0.113.7' }
    );
    expect(created.termsVersion).toBe('2026-12-17');
    const startedAt = created.termsAcceptedAt as Date;
    expect(startedAt).toBeInstanceOf(Date);
    expect((await claimRow(created.id)).termsAcceptedIp).toBe('203.0.113.7');

    stubSubmission();
    const submitted = await ClaimsApplicationService.submitClaim(
      created.id,
      userId,
      { version: '2027-01-15', ip: '198.51.100.4' }
    );

    expect(submitted.status).toBe('submitted');
    expect(submitted.termsVersion).toBe('2027-01-15');
    // The binding acceptance is the submit, at the submission time.
    expect(submitted.termsAcceptedAt?.getTime()).toBe(
      submitted.submittedAt?.getTime()
    );
    expect(submitted.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(
      startedAt.getTime()
    );
    expect((await claimRow(created.id)).termsAcceptedIp).toBe('198.51.100.4');

    // Both acceptances stay in the audit trail.
    const createdLog = await auditRow(userId, 'claim_created');
    expect((createdLog.details as any).termsVersion).toBe('2026-12-17');
    expect(createdLog.ipAddress).toBe('203.0.113.7');
    const submittedLog = await auditRow(userId, 'claim_submitted');
    expect((submittedLog.details as any).termsVersion).toBe('2027-01-15');
    expect(submittedLog.ipAddress).toBe('198.51.100.4');
  });

  it('keeps the claim-start acceptance when the submit sends none', async () => {
    const userId = await newUser();
    const created = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund',
      null,
      {},
      { version: '2026-12-17', ip: null }
    );

    await oldFlow(created.id);
    stubSubmission();
    const submitted = await ClaimsApplicationService.submitClaim(
      created.id,
      userId
    );

    expect(submitted.status).toBe('submitted');
    expect(submitted.termsVersion).toBe('2026-12-17');
    expect(submitted.termsAcceptedAt?.getTime()).toBe(
      created.termsAcceptedAt?.getTime()
    );
  });

  it('records nothing when a repeated submit is refused', async () => {
    const userId = await newUser();
    const created = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund'
    );
    await oldFlow(created.id);
    stubSubmission();
    await ClaimsApplicationService.submitClaim(created.id, userId, {
      version: '2026-12-17',
      ip: '203.0.113.7',
    });

    await expect(
      ClaimsApplicationService.submitClaim(created.id, userId, {
        version: '2027-01-15',
        ip: '198.51.100.4',
      })
    ).rejects.toThrow('already been submitted');

    const row = await claimRow(created.id);
    expect(row.termsVersion).toBe('2026-12-17');
    expect(row.termsAcceptedIp).toBe('203.0.113.7');
  });

  it('shows the address to admins only', async () => {
    const userId = await newUser();
    const created = await ClaimsApplicationService.createClaim(
      userId,
      undefined,
      'drv_refund',
      null,
      {},
      { version: '2026-12-17', ip: '203.0.113.7' }
    );

    const own = await ClaimsApplicationService.getClaim(created.id, userId);
    expect(own).not.toHaveProperty('termsAcceptedIp');
    const admin = await ClaimsApplicationService.getClaimAsAdmin(created.id);
    expect(admin?.termsAcceptedIp).toBe('203.0.113.7');
  });
});
