/**
 * Updates and steps from the fifth month on (final check S2, S3, S5),
 * against PostgreSQL.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { eq, inArray } from 'drizzle-orm';

const mails = vi.hoisted(() => ({ sent: 0 }));
vi.mock('../email', async (original) => ({
  ...(await original<object>()),
  sendClientMessageEmail: vi.fn(async () => true),
}));
vi.mock('./emails/send', async (original) => ({
  ...(await original<typeof import('./emails/send')>()),
  sendClientUpdateEmail: vi.fn(async () => {
    mails.sent += 1;
    return true;
  }),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

import { db } from '../../utils/db';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { sendDraft } from '../../test/send-draft';
import { claimCase } from './case-columns';
import { nextStepProblem } from './next-step';
import { waitProblem } from './complaint-draft';
import {
  addCalendarMonths,
  addDays,
  formatLongDate,
  milestones,
  todayIso,
} from './schedule';
import { renderTemplate } from './templates';
import { ClientUpdatesService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const today = todayIso();
const userIds: string[] = [];
const claimIds: string[] = [];
let manager: { id: string; email: string };

async function user(name: string, role = 'user') {
  const email = `late-${name}-${tag}@e2e.test`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, role })
    .returning();
  userIds.push(u.id);
  return { id: u.id as string, email };
}
async function claim(set: object = {}) {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: (await user(`c${claimIds.length}`)).id,
      status: 'processing',
      workflowState: 'processing',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      firstName: 'Ana',
      lastName: 'Specimen',
      lawFirmRef: `P3-${tag}-${claimIds.length}`,
    })
    .returning();
  claimIds.push(c.id);
  await db
    .update(claimCase)
    .set({
      submissionDate: addDays(today, -100),
      pensionOffice: 'DRV Test',
      nextClientUpdateDue: today,
      ...set,
    })
    .where(eq(claimCase.id, c.id));
  return c.id as string;
}
const row = async (id: string) => (await ClientUpdatesService.getCase(id))!;
const tasks = (id: string) =>
  db
    .select()
    .from(clientUpdateTasks)
    .where(eq(clientUpdateTasks.claimId, id))
    .orderBy(clientUpdateTasks.createdAt);
const months = (n: number, days = -3) =>
  addDays(addCalendarMonths(today, -n), days);
const day = (n: number) => formatLongDate(addDays(today, n));
const done = (type: string) => ({
  id: crypto.randomUUID(),
  type,
  label: 'Call the office again',
  dueDate: today,
  owner: 'Team',
  status: 'done',
});
const draft = async (claimId: string, templateKey: string, body: string) => {
  const [t] = await db
    .insert(clientUpdateTasks)
    .values({
      claimId,
      kind: 'client_update_draft',
      trigger: 'scheduled',
      templateKey,
      assignedTo: 'Team',
      dueDate: today,
      draftSubject: 'Your update',
      draftBody: body,
      status: 'open',
    })
    .returning();
  return t;
};
const custom = (id: string, dueDate: string) =>
  ClientUpdatesService.setOfficeAction(
    id,
    { type: 'custom', label: 'Call the office again', dueDate, owner: 'Team' },
    manager
  );

beforeAll(async () => {
  manager = await user('manager', 'admin');
  await db.insert(staffRoles).values({ userId: manager.id, role: 'manager' });
});
beforeEach(() => {
  mails.sent = 0;
});
afterAll(async () => {
  if (claimIds.length) {
    await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(profiles).where(inArray(profiles.userId, userIds));
  await db.delete(staffRoles).where(inArray(staffRoles.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('the next step from six months on', () => {
  const promise = `You'll hear from me again by ${day(10)}.`;
  const step = {
    specificNextAction: 'call the pension office again',
    actionDate: day(5),
  };
  const said = `We'll call the pension office again by ${day(5)}.`;
  const check = (
    sentence: string,
    variables: object | null,
    over: object = {},
    key = 'M6_ONWARD'
  ) =>
    nextStepProblem(
      {
        templateKey: key,
        body: `Hi Ana,\n\n${sentence}\n\n${promise}`,
        variables,
      } as never,
      { today, submissionDate: months(7), interim: null, ...over } as never
    );

  it('takes no sentence of the text for the step', () => {
    for (const bad of [
      `Nothing is needed from you before ${day(5)}.`,
      `Expect news by ${day(5)}.`,
      said,
    ])
      expect(check(bad, null), bad).toMatch(
        /Missing: what happens next and the date/
      );
  });

  it('needs both fields, a day that is ahead, and the two in the text', () => {
    expect(check(said, step)).toBeNull();
    expect(check(said.replace("'", '’'), step)).toBeNull();
    expect(check(said, { ...step, actionDate: null })).toMatch(
      /Missing: the date of that step\. Fill in/
    );
    expect(check(said, { ...step, specificNextAction: ' ' })).toMatch(
      /Missing: what happens next\. Fill in/
    );
    expect(check(said, { ...step, actionDate: day(-2) })).toMatch(/has passed/);
    expect(check(`Nothing is needed before ${day(5)}.`, step)).toMatch(
      /does not say the step/
    );
  });

  it('is not asked for before six months, or of other texts', () => {
    expect(check('No news.', null, { submissionDate: months(4) })).toBeNull();
    expect(check('No news.', null, {}, 'M6B')).toBeNull();
  });

  it('is filled in by staff, in the fields and in the text', async () => {
    const id = await claim({
      submissionDate: months(7),
      seniorReviewTaskCreatedAt: new Date(),
    });
    await custom(id, addDays(today, 5));
    const own = `Hi Ana,\n\nNothing is needed from you before ${day(5)}.\n\n${promise}`;
    const t = await draft(id, 'M6_ONWARD', own);
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { draftBody: `${own}\n\nRegards` },
      manager
    );
    const shown = async () =>
      (await ClientUpdatesService.getAdminCase(id))!.tasks.find(
        (x) => x.id === t.id
      )!;
    expect((await shown()).nextStep).toEqual({
      what: null,
      date: null,
      planned: addDays(today, 5),
    });
    const refused = await sendDraft(t.id, manager);
    expect(refused.sent).toBe(false);
    expect(refused.problems.join()).toMatch(
      /Missing: what happens next and the date/
    );
    expect(mails.sent).toBe(0);

    await expect(
      ClientUpdatesService.updateTaskDraft(
        t.id,
        { nextStep: { what: 'call the office', date: addDays(today, -1) } },
        manager
      )
    ).rejects.toThrow(/Invalid next step/);
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      {
        nextStep: {
          what: 'call the pension office again',
          date: addDays(today, 5),
        },
      },
      manager
    );
    const filled = await shown();
    // What staff typed stays; the sentence stands before our next update.
    expect(filled.draftBody).toBe(
      `${own.replace(promise, `${said}\n\n${promise}`)}\n\nRegards`
    );
    expect(filled.nextStep).toEqual({
      what: 'call the pension office again',
      date: addDays(today, 5),
      planned: addDays(today, 5),
    });
    expect(await sendDraft(t.id, manager)).toMatchObject({
      sent: true,
      problems: [],
    });
  });

  it('another day than the planned one: every message names both and the way out', async () => {
    const id = await claim({
      submissionDate: months(7),
      seniorReviewTaskCreatedAt: new Date(),
    });
    await custom(id, addDays(today, 9));
    const t = await draft(id, 'M6_ONWARD', `Hi Ana,\n\n${promise}`);
    const shown = async () =>
      (await ClientUpdatesService.getAdminCase(id)).tasks.find(
        (x) => x.id === t.id
      )!;
    const put = async (n: number) =>
      ClientUpdatesService.updateTaskDraft(
        t.id,
        {
          seenVersion: (await shown()).version,
          nextStep: {
            what: 'call the pension office again',
            date: addDays(today, n),
          },
        },
        manager
      );
    const first = await sendDraft(t.id, manager);
    expect(first.problems.join()).toContain(
      `"By" has to be the day of the planned step with the pension office: ${day(9)}`
    );
    expect((await shown()).nextStep!.planned).toBe(addDays(today, 9));

    await put(5);
    const refused = await sendDraft(t.id, manager);
    expect(refused.sent).toBe(false);
    // The yellow box stands there when "Send" is greyed out.
    const box = (await shown()).variables!.__outdated!;
    for (const text of [refused.problems.join(), box]) {
      expect(text).toContain(`planned for ${day(9)}, not ${day(5)}`);
      expect(text).toContain(`put ${day(9)} in the text`);
      expect(text).toContain('DRV calls');
    }

    await put(9);
    expect(await sendDraft(t.id, manager)).toMatchObject({
      sent: true,
      problems: [],
    });
  });

  it('no open step planned: says so, and that it has to be planned first', async () => {
    const id = await claim({
      submissionDate: months(7),
      seniorReviewTaskCreatedAt: new Date(),
      nextOfficeAction: { ...done('custom'), status: 'done' },
    });
    const t = await draft(id, 'M6_ONWARD', `Hi Ana,\n\n${said}\n\n${promise}`);
    await db
      .update(clientUpdateTasks)
      .set({ variables: step })
      .where(eq(clientUpdateTasks.id, t.id));
    const refused = await sendDraft(t.id, manager);
    expect(refused.sent).toBe(false);
    expect(refused.problems.join()).toContain(
      `names a step on ${day(5)}, but no open step with the pension office is planned`
    );
    expect(refused.problems.join()).toContain(
      'Plan the step with the pension office first'
    );
  });

  it('a draft the platform writes has both', async () => {
    const id = await claim({
      submissionDate: months(7),
      seniorReviewTaskCreatedAt: new Date(),
    });
    await custom(id, addDays(today, 5));
    await ClientUpdatesService.runDaily();
    const t = (await tasks(id)).find((x) => x.status === 'open')!;
    expect(
      nextStepProblem(
        { ...t, body: t.draftBody! },
        {
          today,
          submissionDate: months(7),
          interim: null,
        }
      )
    ).toBeNull();
  });
});

describe('the five-month step', () => {
  const stepOf = async (id: string) =>
    (await row(id)).nextOfficeAction as { type: string; dueDate: string };

  it('comes back when another call stood in its place', async () => {
    const id = await claim({
      submissionDate: months(5, -10),
      nextClientUpdateDue: addDays(today, 20),
      nextOfficeAction: done('custom'),
    });
    await ClientUpdatesService.runDaily();
    expect(await stepOf(id)).toMatchObject({
      type: 'written_reminder_review',
      dueDate: today,
      status: 'open',
    });
    // Finished: the six-month review is next, not the same step again.
    await ClientUpdatesService.setOfficeAction(
      id,
      { ...(await stepOf(id)), status: 'done' } as never,
      manager
    );
    await ClientUpdatesService.runDaily();
    expect((await stepOf(id)).type).toBe('senior_review');
    await custom(id, addDays(today, 1));
    await ClientUpdatesService.setOfficeAction(
      id,
      { ...(await stepOf(id)), status: 'done' } as never,
      manager
    );
    await ClientUpdatesService.runDaily();
    expect((await stepOf(id)).type).toBe('senior_review');
  });

  it('leaves an open step alone, and does not come after six months', async () => {
    const open = { ...done('custom'), status: 'open' };
    const busy = await claim({
      submissionDate: months(5, -10),
      nextClientUpdateDue: addDays(today, 20),
      nextOfficeAction: open,
    });
    const old = await claim({
      submissionDate: months(6),
      nextClientUpdateDue: addDays(today, 20),
      nextOfficeAction: done('custom'),
    });
    await ClientUpdatesService.runDaily();
    expect(await stepOf(busy)).toEqual(open);
    expect((await stepOf(old)).type).toBe('custom');
  });
});

describe('the six-month review', () => {
  it('is not opened when the money is there', async () => {
    const id = await claim({
      submissionDate: months(6),
      fundsReceivedAt: new Date(),
    });
    await ClientUpdatesService.runDaily();
    expect((await tasks(id)).filter((t) => t.kind === 'senior_review')).toEqual(
      []
    );
  });

  it('counts the months that have really passed', async () => {
    const posted = months(8);
    expect(today > milestones(posted).seniorReviewDue).toBe(true);
    const id = await claim({ submissionDate: posted });
    await ClientUpdatesService.runDaily();
    const review = (await tasks(id)).find((t) => t.kind === 'senior_review')!;
    await db
      .insert(profiles)
      .values({ userId: manager.id, firstName: 'Rita', lastName: 'Example' });
    const { taskId } = await ClientUpdatesService.completeTask(
      review.id,
      manager,
      {
        complaintFiled: false,
        reviewerId: manager.id,
        reviewerRole: 'managing director',
        reason: 'The office waits for a file.',
        clientText: 'The office waits for a file.',
      }
    );
    const m6b = (await ClientUpdatesService.getTask(taskId!))!;
    expect(m6b.draftBody).toContain("You've been waiting eight months, so");
  });

  it('a draft from before reads as it did, and the check sees the months', () => {
    const { paragraphs } = renderTemplate({
      template: 'M6B',
      accountUrl: 'https://example.com',
      variables: { firstName: 'Ana' },
    } as never);
    const body = paragraphs.join('\n\n');
    expect(body).toContain("You've been waiting six months, so");
    expect(waitProblem(body, 'six months')).toBeNull();
    expect(waitProblem(body, 'eight months')).toContain('eight months');
    expect(waitProblem('No count here.', 'eight months')).toBeNull();
  });
});
