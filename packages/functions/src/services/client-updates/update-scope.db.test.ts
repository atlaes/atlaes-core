import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { ClaimsApplicationService } from '../claims-application';
import { FollowUpsService } from '../follow-ups';
import { claimCase } from './case-columns';
import { addDays, clientDateOnOrBefore, todayIso } from './schedule';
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
    // The routine is over; the date promised to the client is not.
    expect(await followUps(id)).toEqual(['client_promise']);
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
    // Closed before the close hook: no promise item (some of them withdrew).
    expect(await followUps(done)).toEqual([]);
    expect(await followUps(closed)).toEqual([]);
    expect(
      (await ClientUpdatesService.getAdminCase(closed)).case.openPromise
    ).toBeNull();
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

describe('after closing', () => {
  const admin = () => ({ id: adminId, email: 'admin@example.com' });
  const yesterday = addDays(today, -1);
  const kinds = async (id: string) =>
    (await ClientUpdatesService.listWarnings())
      .filter((w) => w.claimId === id)
      .map((w) => w.kind);
  const close = (id: string, status = 'rejected') =>
    ClaimsApplicationService.updateClaimStatus(id, status as never, adminId);

  it('an overdue office action staff set keeps its warning', async () => {
    const id = await makeClaim('overdue', 'drv_refund');
    await patch(id, { submissionDate: posted });
    await ClientUpdatesService.setOfficeAction(
      id,
      {
        type: 'custom',
        label: 'Objection deadline: decide with Anna',
        dueDate: yesterday,
        owner: 'Anna',
      },
      admin()
    );
    await close(id);
    expect(await kinds(id)).toEqual(['office_action_overdue']);
    const daily = await ClientUpdatesService.runDaily();
    expect(
      daily.warnings.filter((w) => w.claimId === id).map((w) => w.kind)
    ).toEqual(['office_action_overdue']);
  });

  it('a promised date stays until staff say the client was informed', async () => {
    const id = await makeClaim('promise', 'drv_refund');
    await legacy(id);
    await patch(id, { nextClientUpdateDue: yesterday });
    await close(id);
    expect(await followUps(id)).toEqual(['client_promise']);
    expect(await kinds(id)).toEqual(['customer_update_overdue']);
    await ClientUpdatesService.settlePromise(id, 'Called them', admin());
    expect(await followUps(id)).toEqual([]);
    expect(await kinds(id)).toEqual([]);
    await expect(
      ClientUpdatesService.settlePromise(id, 'Again', admin())
    ).rejects.toThrow(/no promise/);
  });

  it('the client’s own stop leaves no promise behind', async () => {
    const id = await makeClaim('own-stop', 'drv_refund');
    await legacy(id);
    await patch(id, { status: 'rejected' });
    await ClientUpdatesService.onCaseClosed(id, 'client_stopped');
    expect(await followUps(id)).toEqual([]);
  });

  it('the response task ends with the client’s stop, a staff action does not', async () => {
    const respond = {
      id: 'r',
      type: 'send_response' as const,
      label: 'Send the requested information to the pension office',
      dueDate: yesterday,
      owner: 'Trixie',
      status: 'open' as const,
    };
    const run = async (
      name: string,
      reason: 'rejected' | 'client_stopped' | 'withdrawal',
      label = respond.label
    ) => {
      const id = await makeClaim(name, 'drv_refund', 'rejected');
      await patch(id, {
        submissionDate: posted,
        nextOfficeAction: { ...respond, label },
      });
      await ClientUpdatesService.onCaseClosed(id, reason);
      return [await kinds(id), await followUps(id)];
    };
    const shown = [['office_action_overdue'], ['office_action']];
    expect(await run('resp-1', 'client_stopped')).toEqual([[], []]);
    expect(await run('resp-2', 'withdrawal')).toEqual([[], []]);
    expect(await run('resp-3', 'rejected')).toEqual(shown);
    expect(await run('resp-4', 'withdrawal', 'Ask Anna first')).toEqual(shown);
  });

  it('a reopened claim gets its updates back, other stops stay', async () => {
    const id = await makeClaim('reopened', 'drv_refund');
    await legacy(id);
    await close(id);
    await patch(id, { status: 'processing' });
    await ClientUpdatesService.onStatusChanged(id, 'processing');
    expect(await row(id)).toMatchObject({
      clientUpdateStoppedAt: null,
      clientUpdateStopReason: null,
      nextClientUpdateDue: today,
    });

    for (const reason of ['client_stopped', 'withdrawal'] as const) {
      const other = await makeClaim(`stop-${reason}`, 'drv_refund');
      await legacy(other);
      await ClientUpdatesService.onCaseClosed(other, reason);
      await ClientUpdatesService.onStatusChanged(other, 'processing');
      expect((await row(other)).clientUpdateStopReason).toBe(reason);
    }
  });

  it('every status change passes through the reopen hook', async () => {
    const id = await makeClaim('hook', 'drv_refund', 'submitted');
    await patch(id, {
      clientUpdateStoppedAt: new Date(),
      clientUpdateStopReason: 'rejected',
    });
    await close(id, 'processing');
    expect((await row(id)).clientUpdateStoppedAt).toBeNull();
  });
});

describe('drafts written before the deadline fix', () => {
  const admin = () => ({ id: adminId, email: 'admin@example.com' });
  const oldDraft = async (name: string, templateKey: string) => {
    const id = await makeClaim(name, 'drv_refund');
    const [t] = await db
      .insert(clientUpdateTasks)
      .values({
        claimId: id,
        kind: 'client_update_draft',
        trigger: 'contact',
        templateKey,
        assignedTo: 'Trixie',
        dueDate: today,
        draftSubject: 'Please answer',
        draftBody: 'Please answer by 1 December 2026.',
        variables: { date: '1 December 2026', office: 'DRV Bund' },
        status: 'open',
      })
      .returning();
    return t;
  };
  const problems = async (id: string) =>
    (await ClientUpdatesService.sendTask(id, admin())).problems.join(' ');

  it.each(['E2A', 'OB_ORIGINALS'])(
    '%s: not sent until it is saved again',
    async (template) => {
      const t = await oldDraft(`old-${template}`, template);
      expect(await problems(t.id)).toMatch(/Check the deadline/);
      expect(await problems(t.id)).not.toMatch(/deadline fix/);
      await ClientUpdatesService.updateTaskDraft(
        t.id,
        { draftSubject: t.draftSubject!, draftBody: t.draftBody! },
        admin()
      );
      const saved = (await ClientUpdatesService.getTask(t.id))!;
      expect(saved.draftBody).not.toContain('answer by 1 December 2026');
      expect(await problems(t.id)).not.toMatch(/Check the deadline/);
    }
  );

  it('a deadline entered by staff is written into the draft', async () => {
    const t = await oldDraft('old-due', 'E2A');
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { customerActionDue: '2027-02-15' },
      admin()
    );
    const saved = (await ClientUpdatesService.getTask(t.id))!;
    expect(saved.draftBody).toContain('15 February 2027');
  });

  it('own text counts once the old date is gone', async () => {
    const t = await oldDraft('old-text', 'E2A');
    const save = (draftBody: string) =>
      ClientUpdatesService.updateTaskDraft(t.id, { draftBody }, admin());
    await save('Hello, please answer by 1 December 2026.');
    expect(await problems(t.id)).toMatch(/Check the deadline/);
    for (const same of ['01.12.2026', '1. Dezember 2026', 'December 1, 2026'])
      await save(`Hello, please answer by ${same}.`).then(async () =>
        expect(await problems(t.id)).toMatch(/Check the deadline/)
      );
    await save('Hello, please answer by 15 February 2027.');
    expect(await problems(t.id)).not.toMatch(/Check the deadline/);
  });

  it('other templates are not affected', async () => {
    const t = await oldDraft('old-m4', 'M4');
    expect(await problems(t.id)).not.toMatch(/Check the deadline/);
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
    expect((await row(id)).nextClientUpdateDue).toBe(
      clientDateOnOrBefore(addDays(today, 28))
    );
    expect((await tasks(id)).map((t) => t.templateKey)).toEqual(['M0']);
  });
});
