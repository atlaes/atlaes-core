/**
 * What a client is told about a claim that ended or was just submitted:
 * the account, the claim list and the claim page say the same (staging test
 * of 30 Dec 2026, faults 2, 9.3 and 9.6).
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { AuthService } from '../../utils/auth';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { clientLetters } from '../../drizzle/schema/client-updates';
import * as s3 from '../../utils/s3';
import * as email from '../email';
import claimsRouter from '../../routes/claims';
import { ClientUpdatesService } from '.';
import { CLIENT_SUBMISSION_MARK, claimCase } from './case-columns';
import { clientRequests } from '../../drizzle/schema/client-requests';

// A spy, not vi.mock: test files share one module graph (isolate: false).
const upload = vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
const opsMail = vi
  .spyOn(email, 'sendOpsLawFirmActivityEmail')
  .mockResolvedValue(true);

const app = new Hono();
app.route('/api/claims', claimsRouter);

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  upload.mockRestore();
  opsMail.mockRestore();
});

type Task = { id?: string; text: string; dueDate: string | null };
type Fields = Partial<typeof claimCase.$inferInsert> & { task?: Task };

/** The case fields, and a correction the client was asked for. */
async function setUp(claimId: string, { task, ...fields }: Fields) {
  if (Object.keys(fields).length)
    await db.update(claimCase).set(fields).where(eq(claimCase.id, claimId));
  if (task)
    await db
      .insert(clientRequests)
      .values({ ...task, claimId, kind: 'correction', button: 'Upload' });
}

async function newClaim(fields: Fields, caseType = 'drv_refund') {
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
  await setUp(c.id, fields);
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
    return (await res.json()) as any;
  };
  return {
    claimId: c.id,
    userId: u.id,
    panel: () => ClientUpdatesService.getAccountCase(u.id),
    listed: async () => (await get('')).claims[0].accountStatus,
    opened: async () => (await get(`/${c.id}`)).claim.accountStatus,
  };
}

const reviewTask: Task = {
  text: 'Please upload your passport again',
  dueDate: '2026-12-31',
};

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

/** A second claim of the same client. */
async function addClaim(userId: string, fields: Fields) {
  const [c] = await db
    .insert(claimsTable)
    .values({ userId, status: 'submitted', caseType: 'drv_refund' })
    .returning();
  await setUp(c.id, fields);
  return c.id;
}

const rejectedState = (
  claimId: string,
  by: { triggeredBy: string; action: string }
) =>
  db.insert(claimWorkflowStates).values({
    claimId,
    state: 'rejected',
    previousState: 'processing',
    triggeredBy: by.triggeredBy,
    metadata: { action: by.action },
  });

const withdrawalOf = (
  c: { claimId: string; userId: string },
  fields: Partial<typeof contractWithdrawals.$inferInsert> = {}
) =>
  db.insert(contractWithdrawals).values({
    claimId: c.claimId,
    userId: c.userId,
    email: 'client@example.com',
    policyVersion: 'test',
    declarationText: 'I withdraw.',
    receivedAt: new Date(),
    ...fields,
  });

const CLOSED_BY_US = { closed: true, closedByUs: true, stopped: false };
const STOPPED = { closed: false, closedByUs: false, stopped: true };
const NOBODY_BLAMED = { closed: true, closedByUs: false, stopped: false };

describe('a rejected claim', () => {
  it('is closed everywhere, also after it was sent to the office', async () => {
    const c = await newClaim({
      status: 'rejected',
      submissionDate: '2026-12-30',
      clientUpdateStopReason: 'rejected',
    });
    expect(await c.panel()).toMatchObject(CLOSED_BY_US);
    expect(await c.listed()).toBe('closed');
    expect(await c.opened()).toBe('closed');
  });

  it('is not being prepared and asks for no correction any more', async () => {
    const c = await newClaim({
      status: 'rejected',
      reviewStatus: 'changes_requested',
      task: reviewTask,
    });
    expect(await c.panel()).toMatchObject({
      closed: true,
      preparingNote: null,
      anythingToDo: { task: null },
    });
  });
});

describe('who ended it', () => {
  it('staff did, also without a stop reason', async () => {
    const c = await newClaim({ status: 'rejected' });
    await rejectedState(c.claimId, {
      triggeredBy: 'admin',
      action: 'status_update',
    });
    expect(await c.panel()).toMatchObject(CLOSED_BY_US);
    expect(await c.listed()).toBe('closed');
  });

  it('the client did, by the stop reason', async () => {
    for (const reason of ['client_stopped', 'withdrawal']) {
      const c = await newClaim({
        status: 'rejected',
        clientUpdateStopReason: reason,
      });
      expect(await c.panel()).toMatchObject(STOPPED);
      expect(await c.listed()).toBe('stopped');
    }
  });

  it('the client did, by a withdrawal on file', async () => {
    const c = await newClaim({ status: 'rejected' });
    await withdrawalOf(c);
    // Staff closed the claim because of it.
    await rejectedState(c.claimId, {
      triggeredBy: 'admin',
      action: 'status_update',
    });
    expect(await c.panel()).toMatchObject(STOPPED);
    expect(await c.listed()).toBe('stopped');
  });

  it('a withdrawal that had no effect does not count', async () => {
    const c = await newClaim({
      status: 'rejected',
      clientUpdateStopReason: 'rejected',
    });
    await withdrawalOf(c, {
      applicationAlreadySubmitted: true,
      notEffectiveAt: new Date(),
    });
    expect(await c.panel()).toMatchObject(CLOSED_BY_US);
  });

  it('the client did, by the workflow marker alone', async () => {
    const c = await newClaim({ status: 'rejected' });
    await rejectedState(c.claimId, {
      triggeredBy: 'user',
      action: 'confirm_stop',
    });
    expect(await c.panel()).toMatchObject(STOPPED);
    expect(await c.opened()).toBe('stopped');
  });

  it('nothing on file: closed, and nobody is named', async () => {
    const c = await newClaim({ status: 'rejected' });
    expect(await c.panel()).toMatchObject(NOBODY_BLAMED);
    expect(await c.listed()).toBe('ended');
    expect(await c.opened()).toBe('ended');
  });
});

describe('a decision of the pension office on a rejected claim', () => {
  const decided = {
    status: 'rejected',
    clientUpdateStopReason: 'rejected',
    submissionDate: '2026-12-01',
    decisionReceivedAt: new Date('2026-12-20T10:00:00Z'),
  };

  it('is shown instead of the closed state (direct route)', async () => {
    const c = await newClaim({ ...decided, handlingRoute: 'direct' });
    expect(await c.panel()).toMatchObject({
      stage: 'decision',
      closed: false,
      stopped: false,
      updatesEnded: true,
    });
    expect(await c.listed()).toBe('decision');
    expect(await c.opened()).toBe('decision');
  });

  it('is shown on the escrow route once it is matched', async () => {
    const c = await newClaim(decided);
    await db.insert(payoutReleases).values({
      claimId: c.claimId,
      valueDate: '2026-12-21',
      amountReceivedEur: '100.00',
      feeEur: '0',
      lawFirmFeeEur: '0',
      atlaesShareEur: '0',
      clientAmountEur: '100.00',
      matchedAt: new Date(),
    });
    expect(await c.panel()).toMatchObject({ stage: 'decision', closed: false });
    expect(await c.listed()).toBe('decision');
  });

  it('while internal: closed, without saying that we ended it', async () => {
    const c = await newClaim(decided);
    const panel = await c.panel();
    expect(panel).toMatchObject({ stage: 'submitted', ...NOBODY_BLAMED });
    expect(panel!.activity.some((a) => a.kind === 'decision')).toBe(false);
    expect(await c.listed()).toBe('ended');
  });
});

describe('a client with several claims sees', () => {
  const rejected = { status: 'rejected' };
  const task = reviewTask;
  const both = async (a: Fields, b: Fields) => {
    const first = await newClaim(a);
    const second = await addClaim(first.userId, b);
    return { a: first.claimId, b: second, panel: (await first.panel())! };
  };

  it('the open one, although the other was rejected later', async () => {
    const r = await both(
      { ...rejected, updatedAt: daysAgo(0) },
      { updatedAt: daysAgo(5) }
    );
    expect(r.panel).toMatchObject({ claimId: r.b, closed: false });
  });

  it('the open one, although the rejected one has a leftover task', async () => {
    const r = await both(
      { ...rejected, task, updatedAt: daysAgo(5) },
      { updatedAt: daysAgo(0) }
    );
    expect(r.panel.claimId).toBe(r.b);
  });

  it('the task of the open one, if both have a task', async () => {
    const r = await both(
      { ...rejected, task, updatedAt: daysAgo(0) },
      {
        task: { ...reviewTask, id: '22222222-2222-4222-8222-222222222222' },
        reviewStatus: 'changes_requested',
        updatedAt: daysAgo(5),
      }
    );
    expect(r.panel.claimId).toBe(r.b);
    expect(r.panel.anythingToDo.task?.id).toBe(
      '22222222-2222-4222-8222-222222222222'
    );
  });

  it('the newest closed one, if all are closed', async () => {
    const r = await both(
      { ...rejected, task, updatedAt: daysAgo(5) },
      { ...rejected, updatedAt: daysAgo(0) }
    );
    expect(r.panel).toMatchObject({ claimId: r.b, closed: true });
  });

  const completed = { status: 'completed' };
  const vbl = { caseType: 'vbl_refund' };

  it.each([
    ['a newer completed one', { ...completed, updatedAt: daysAgo(0) }],
    [
      'an older completed one with a leftover task',
      { ...completed, task, updatedAt: daysAgo(9) },
    ],
    ['a newer VBL one', { ...vbl, updatedAt: daysAgo(0) }],
  ])('the open DRV claim, not %s', async (_name, other) => {
    const r = await both(other, { updatedAt: daysAgo(5) });
    expect(r.panel).toMatchObject({ claimId: r.b, updatesEnded: false });
  });

  it('the newly rejected one, not an old completed one', async () => {
    const r = await both(
      { ...completed, task, updatedAt: daysAgo(5) },
      { ...rejected, updatedAt: daysAgo(0) }
    );
    expect(r.panel.claimId).toBe(r.b);
  });

  it('the rejected DRV claim, not an older open VBL one', async () => {
    const r = await both(
      { ...vbl, task, updatedAt: daysAgo(5) },
      { ...rejected, updatedAt: daysAgo(0) }
    );
    expect(r.panel.claimId).toBe(r.b);
  });

  it('their only claim, whatever it is', async () => {
    for (const fields of [vbl, { ...vbl, ...rejected }, completed, rejected]) {
      const c = await newClaim(fields);
      expect((await c.panel())?.claimId).toBe(c.claimId);
    }
  });

  it('of two open ones, the one with a task, as before', async () => {
    const r = await both(
      { task, updatedAt: daysAgo(5) },
      { updatedAt: daysAgo(0) }
    );
    expect(r.panel.claimId).toBe(r.a);
  });
});

it('a letter for a closed claim is accepted', async () => {
  const c = await newClaim({
    status: 'rejected',
    clientUpdateStopReason: 'rejected',
  });
  await ClientUpdatesService.uploadLetter(
    c.userId,
    new File(['letter'], 'refusal.pdf', { type: 'application/pdf' }),
    {}
  );
  const letters = await db
    .select()
    .from(clientLetters)
    .where(eq(clientLetters.claimId, c.claimId));
  expect(letters).toHaveLength(1);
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
