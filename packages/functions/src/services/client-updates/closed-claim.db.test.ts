/**
 * What a client is told about a claim that ended or was just submitted:
 * the account, the claim list and the claim page say the same (staging test
 * of 30 Dec 2026, faults 2, 9.3 and 9.6).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { users } from '../../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import claimsRouter from '../../routes/claims';
import { ClientUpdatesService } from '.';
import { CLIENT_SUBMISSION_MARK, claimCase } from './case-columns';

const app = new Hono();
app.route('/api/claims', claimsRouter);

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

async function newClaim(
  fields: Partial<typeof claimCase.$inferInsert>,
  caseType = 'drv_refund'
) {
  const email = `closed-${tag}-${userIds.length}@example.com`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true })
    .returning();
  userIds.push(u.id);
  const [c] = await db
    .insert(claimsTable)
    .values({ userId: u.id, status: 'submitted', caseType })
    .returning();
  await db.update(claimCase).set(fields).where(eq(claimCase.id, c.id));
  const { accessToken } = AuthService.generateTokens({
    userId: u.id,
    email,
    emailVerified: true,
    role: 'user',
  });
  const get = async (path: string) => {
    const res = await app.request(`/api/claims${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(200);
    return res.json();
  };
  return {
    claimId: c.id,
    panel: () => ClientUpdatesService.getAccountCase(u.id),
    listed: async () => (await get('')).claims[0].accountStatus,
    opened: async () => (await get(`/${c.id}`)).claim.accountStatus,
  };
}

const reviewTask = {
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Please upload your passport again',
  dueDate: '2026-12-31',
  button: 'upload_documents',
  source: 'review' as const,
};

describe('a rejected claim', () => {
  it('is closed everywhere, also after it was sent to the office', async () => {
    const c = await newClaim({
      status: 'rejected',
      submissionDate: '2026-12-30',
      clientUpdateStopReason: 'rejected',
    });
    expect(await c.panel()).toMatchObject({ closed: true, stopped: false });
    expect(await c.listed()).toBe('closed');
    expect(await c.opened()).toBe('closed');
  });

  it('is not being prepared and asks for no correction any more', async () => {
    const c = await newClaim({
      status: 'rejected',
      reviewStatus: 'changes_requested',
      openCustomerTask: reviewTask as never,
    });
    expect(await c.panel()).toMatchObject({
      closed: true,
      preparingNote: null,
      anythingToDo: { task: null },
    });
  });

  it('the client’s own stop or withdrawal is "stopped", not "closed"', async () => {
    for (const reason of ['client_stopped', 'withdrawal']) {
      const c = await newClaim({
        status: 'rejected',
        clientUpdateStopReason: reason,
      });
      expect(await c.panel()).toMatchObject({ closed: false, stopped: true });
      expect(await c.listed()).toBe('stopped');
    }
  });
});

describe('an open claim', () => {
  it.each([
    [{ status: 'submitted' }, 'preparing'],
    [{ status: 'processing' }, 'preparing'],
    [{ status: 'submitted', submissionDate: '2026-12-01' }, 'submitted'],
    [{ status: 'processing', submissionDate: '2026-12-01' }, 'submitted'],
    // Direct route: the decision is shown as soon as it is recorded.
    [
      {
        status: 'processing',
        handlingRoute: 'direct',
        submissionDate: '2026-12-01',
        decisionReceivedAt: new Date('2026-12-20T10:00:00Z'),
      },
      'decision',
    ],
  ])('%o: list, page and account all say %s', async (fields, stage) => {
    const c = await newClaim(fields);
    expect((await c.panel())?.stage).toBe(stage);
    expect(await c.listed()).toBe(stage);
    expect(await c.opened()).toBe(stage);
  });

  it('a decision that is still internal does not show in the list', async () => {
    const c = await newClaim({
      status: 'processing',
      submissionDate: '2026-12-01',
      decisionReceivedAt: new Date('2026-12-20T10:00:00Z'),
    });
    expect(await c.listed()).toBe((await c.panel())?.stage);
    expect(await c.listed()).toBe('submitted');
  });

  it('other services and drafts carry no account state', async () => {
    expect(
      await (await newClaim({ status: 'submitted' }, 'vbl_refund')).listed()
    ).toBeUndefined();
    expect(await (await newClaim({ status: 'draft' })).listed()).toBe(
      undefined
    );
  });
});

describe('"You submitted your application"', () => {
  const submissions = async (c: Awaited<ReturnType<typeof newClaim>>) =>
    (await c.panel())!.activity.filter((a) => a.kind === 'client_submitted');

  it('is listed for a marked submission only, below later news', async () => {
    const c = await newClaim({ submissionDate: '2026-12-30' });
    const at = new Date('2026-12-30T10:00:00Z');
    const state = {
      claimId: c.claimId,
      state: 'submitted',
      triggeredBy: 'user',
      createdAt: at,
    };
    // As written before this entry existed.
    await db
      .insert(claimWorkflowStates)
      .values({ ...state, metadata: { action: 'user_submission' } });
    expect(await submissions(c)).toEqual([]);

    await db.insert(claimWorkflowStates).values({
      ...state,
      metadata: { clientActivity: CLIENT_SUBMISSION_MARK },
    });
    expect((await c.panel())!.activity.map((a) => a.text)).toEqual([
      'Your application was sent to the pension office.',
      'You submitted your application.',
    ]);
  });
});
