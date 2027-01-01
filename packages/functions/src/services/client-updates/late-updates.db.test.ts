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
import { NEXT_STEP_MISSING, nextStepProblem } from './scheduled-choice';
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
  const check = (sentence: string, over: object = {}, key = 'M6_ONWARD') =>
    nextStepProblem(
      { templateKey: key, body: `Hi Ana,\n\n${sentence}\n\n${promise}` },
      { today, submissionDate: months(7), interim: null, ...over } as never
    );

  it('needs a sentence that says what we do and when', () => {
    for (const bad of [
      'No news yet.',
      `We'll by ${day(5)}.`,
      `We'll ask the office again.`,
      `We asked the office on ${day(-5)}.`,
    ])
      expect(check(bad), bad).toBe(NEXT_STEP_MISSING);
    for (const good of [
      `We'll call the pension office by ${day(5)}.`,
      `On ${day(5)}, our team reviews whether to send a written reminder.`,
    ])
      expect(check(good), good).toBeNull();
  });

  it('is not asked for before six months, or of other texts', () => {
    expect(check('No news yet.', { submissionDate: months(4) })).toBeNull();
    expect(check('No news yet.', {}, 'M6B')).toBeNull();
  });

  it('is checked by the server when the mail is sent', async () => {
    const id = await claim({
      submissionDate: months(7),
      seniorReviewTaskCreatedAt: new Date(),
    });
    await custom(id, addDays(today, 5));
    const t = await draft(id, 'M6_ONWARD', `Hi Ana,\n\nNo news.\n\n${promise}`);
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { draftBody: `Hi Ana,\n\nNo news at all.\n\n${promise}` },
      manager
    );
    const res = await sendDraft(t.id, manager);
    expect(res.sent).toBe(false);
    expect(res.problems).toContain(NEXT_STEP_MISSING);
    expect(mails.sent).toBe(0);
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
