import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { ClaimsApplicationService } from '../claims-application';
import { FollowUpsService } from '../follow-ups';
import { claimCase } from './case-columns';
import { addDays, todayIso } from './schedule';
import { ClientUpdatesService } from '.';

// Routine client updates: GPR claims only, and never on a closed claim.
//   pnpm vitest run src/services/client-updates/update-scope.db.test.ts
const stamp = Date.now();
const today = todayIso();
const posted = addDays(today, -28);
const userIds: string[] = [];
const claimIds: string[] = [];
let adminId: string;

async function makeUser(name: string, role: string) {
  const [u] = await db
    .insert(users)
    .values({
      email: `scope-${name}-${stamp}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  userIds.push(u.id);
  return u.id as string;
}

async function makeClaim(
  name: string,
  caseType: 'drv_refund' | 'vbl_refund' | 'bav_cashout',
  status = 'processing'
) {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: await makeUser(name, 'user'),
      status,
      workflowState: status,
      caseType,
      handlingRoute: 'law_firm',
      firstName: 'Test',
      lastName: name,
    })
    .returning();
  claimIds.push(c.id);
  return c.id as string;
}

const patch = (id: string, set: Partial<typeof claimCase.$inferInsert>) =>
  db.update(claimCase).set(set).where(eq(claimCase.id, id));
const row = async (id: string) => (await ClientUpdatesService.getCase(id))!;
const tasks = (id: string) =>
  db.select().from(clientUpdateTasks).where(eq(clientUpdateTasks.claimId, id));
const openTask = (
  claimId: string,
  trigger: string,
  kind = 'client_update_draft'
) =>
  db.insert(clientUpdateTasks).values({
    claimId,
    kind,
    trigger,
    templateKey: kind === 'client_update_draft' ? 'M1' : null,
    assignedTo: 'Trixie',
    dueDate: today,
    draftSubject: 'Hello',
    draftBody: 'Still waiting',
    status: 'open',
  });
/** Rows as the old code left them: schedule running, update due today. */
const legacy = (id: string) =>
  patch(id, {
    submissionDate: posted,
    nextClientUpdateDue: today,
    nextOfficeAction: {
      id: 'x',
      type: 'status_enquiry',
      label: 'Contact the pension office to check where the application stands',
      dueDate: today,
      owner: 'Trixie',
      status: 'open',
    },
  });
const followUps = async (id: string) => {
  const lists = await Promise.all([
    FollowUpsService.list('client', 'all'),
    FollowUpsService.list('office', 'all'),
  ]);
  return lists
    .flatMap((l) => l.items)
    .filter((i) => i.claimId === id)
    .map((i) => i.kind);
};

beforeAll(async () => {
  adminId = await makeUser('admin', 'admin');
});

afterAll(async () => {
  await db
    .delete(clientUpdateTasks)
    .where(inArray(clientUpdateTasks.claimId, claimIds));
  await db
    .delete(claimWorkflowStates)
    .where(inArray(claimWorkflowStates.claimId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('closed claims', () => {
  it('rejecting a claim stops its updates and closes the routine drafts', async () => {
    const id = await makeClaim('rejected', 'drv_refund');
    await legacy(id);
    await openTask(id, 'scheduled');
    await openTask(id, 'milestone', 'senior_review');
    await openTask(id, 'contact');
    expect(await followUps(id)).toEqual(['client_update', 'office_action']);

    await ClaimsApplicationService.updateClaimStatus(id, 'rejected', adminId);
    expect((await row(id)).clientUpdateStopReason).toBe('rejected');
    expect((await row(id)).clientUpdateStoppedAt).toBeTruthy();
    const status = Object.fromEntries(
      (await tasks(id)).map((t) => [t.trigger, t.status])
    );
    expect(status).toEqual({
      scheduled: 'cancelled',
      milestone: 'cancelled',
      contact: 'open', // prepared by staff: theirs to send or drop
    });
    expect(await followUps(id)).toEqual([]);
  });

  it('the daily run skips claims closed before this rule; open ones go on', async () => {
    const closed = await makeClaim('old-rejected', 'drv_refund', 'rejected');
    const done = await makeClaim('old-completed', 'drv_refund', 'completed');
    const running = await makeClaim('running', 'drv_refund');
    for (const id of [closed, done, running]) await legacy(id);
    // Past six months: the senior review would be created too.
    await patch(closed, { submissionDate: addDays(today, -200) });

    const result = await ClientUpdatesService.runDaily();
    expect(await tasks(closed)).toHaveLength(0);
    expect(await tasks(done)).toHaveLength(0);
    expect(await tasks(running)).toHaveLength(1);
    expect(
      result.warnings.filter((w) => [closed, done].includes(w.claimId))
    ).toEqual([]);
    expect(await followUps(done)).toEqual([]);
  });

  it('an office action staff set stays visible after the rejection', async () => {
    const id = await makeClaim('explicit', 'drv_refund');
    await ClientUpdatesService.setOfficeAction(
      id,
      {
        type: 'custom',
        label: 'Objection deadline: decide with Anna',
        dueDate: today,
        owner: 'Anna',
      },
      { id: adminId, email: 'admin@example.com' }
    );
    await ClaimsApplicationService.updateClaimStatus(id, 'rejected', adminId);
    expect(await followUps(id)).toEqual(['office_action']);
  });

  it('a stale routine draft of a closed claim is not listed and not sent', async () => {
    const id = await makeClaim('stale', 'drv_refund', 'rejected');
    await openTask(id, 'scheduled');
    expect(await ClientUpdatesService.listTasks({ claimId: id })).toEqual([]);
    const [t] = await tasks(id);
    const res = await ClientUpdatesService.sendTask(t.id, {
      id: adminId,
      email: 'admin@example.com',
    });
    expect(res.sent).toBe(false);
    expect(res.problems[0]).toMatch(/closed/);
  });
});

describe('other services', () => {
  it.each(['vbl_refund', 'bav_cashout'] as const)(
    '%s: a posting date is kept but starts no schedule',
    async (caseType) => {
      const id = await makeClaim(`post-${caseType}`, caseType);
      expect(await ClientUpdatesService.onHandedToLawFirm(id)).toBeNull();
      await ClientUpdatesService.onSubmitted(id, posted);
      await ClientUpdatesService.runDaily();
      const r = await row(id);
      expect(r.submissionDate).toBe(posted);
      expect(r.nextClientUpdateDue).toBeNull();
      expect(r.nextOfficeAction).toBeNull();
      expect(await tasks(id)).toHaveLength(0);
    }
  );

  it('rows an earlier version scheduled disappear, nothing is deleted', async () => {
    const id = await makeClaim('legacy-vbl', 'vbl_refund');
    await legacy(id);
    await openTask(id, 'scheduled');
    expect(await followUps(id)).toEqual([]);
    await ClientUpdatesService.runDaily();
    expect(await ClientUpdatesService.listTasks({ claimId: id })).toEqual([]);
    const admin = await ClientUpdatesService.getAdminCase(id);
    expect(admin.case.nextClientUpdateDue).toBeNull();
    expect(admin.warnings).toEqual([]);
    expect((await row(id)).nextClientUpdateDue).toBe(today);
    const kept = await db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, id),
          eq(clientUpdateTasks.status, 'open')
        )
      );
    expect(kept).toHaveLength(1);
  });

  it('a GPR claim still gets its schedule and first draft', async () => {
    const id = await makeClaim('gpr', 'drv_refund');
    await ClientUpdatesService.onSubmitted(id, today);
    expect((await row(id)).nextClientUpdateDue).toBe(addDays(today, 28));
    expect((await tasks(id)).map((t) => t.templateKey)).toEqual(['M0']);
  });
});
