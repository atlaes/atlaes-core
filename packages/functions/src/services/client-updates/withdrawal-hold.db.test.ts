/**
 * A contract withdrawal after the posting holds the client updates until a
 * manager decided it (final check S1), against PostgreSQL.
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
import { and, eq, inArray } from 'drizzle-orm';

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
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import {
  CLIENT_UPDATE_TEMPLATES,
  clientUpdateTasks,
  M4_STATUS_PARAGRAPHS,
  type ClientUpdateTemplate,
} from '../../drizzle/schema/client-updates';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { sendDraft } from '../../test/send-draft';
import { ContractWithdrawalService } from '../contract-withdrawal';
import { ClientMessagesService } from '../client-messages';
import { claimCase, WITHDRAWAL_HELD } from './case-columns';
import { addDays, formatLongDate, todayIso } from './schedule';
import { mailClientUpdate } from './withdrawal-hold';
import { ClientUpdatesService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const today = todayIso();
const userIds: string[] = [];
const claimIds: string[] = [];
let manager: { id: string; email: string };

async function user(name: string, role = 'user') {
  const email = `hold-${name}-${tag}@e2e.test`;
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
const withdraw = async (claimId: string) => {
  const c = await row(claimId);
  await db.insert(contractWithdrawals).values({
    claimId,
    userId: c.userId!,
    policyVersion: 'test',
    declarationText: 'I withdraw from the contract.',
    applicationAlreadySubmitted: !!c.submissionDate,
  });
};
const notEffective = (claimId: string) =>
  ContractWithdrawalService.markNotEffective(
    claimId,
    manager,
    'Outside the 14 days'
  );
const account = async (claimId: string) =>
  (await ClientUpdatesService.getAccountCase((await row(claimId)).userId!))!;
const missed = (id: string) =>
  ClientUpdatesService.logContact(
    id,
    {
      contactDate: today,
      channel: 'phone',
      type: 'unsuccessful_attempt',
      outcome: 'Nobody answered',
      updateWarranted: true,
    } as Parameters<typeof ClientUpdatesService.logContact>[1],
    manager
  );

const long = (n: number) => formatLongDate(addDays(today, n));
const reply = (id: string, outcome: string) =>
  ClientUpdatesService.logContact(
    id,
    {
      contactDate: today,
      channel: 'written',
      type: 'office_reply',
      outcome,
      summaryEn: 'They are working on it.',
      statusParagraph: M4_STATUS_PARAGRAPHS[0],
      updateWarranted: true,
    } as Parameters<typeof ClientUpdatesService.logContact>[1],
    manager
  );
const staff = (claimId: string) =>
  db
    .select()
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.dedupeKey, `after_withdrawal:${claimId}`)
      )
    );
const draft = async (
  claimId: string,
  set: Partial<typeof clientUpdateTasks.$inferInsert>
) => {
  const [t] = await db
    .insert(clientUpdateTasks)
    .values({
      claimId,
      kind: 'client_update_draft',
      trigger: 'scheduled',
      assignedTo: 'Team',
      dueDate: today,
      draftSubject: 'Your update',
      draftBody: 'Hi Ana,',
      status: 'open',
      ...set,
    })
    .returning();
  return t;
};
/** The text and the values as the platform writes them. */
const rendered = async (
  claimId: string,
  template: ClientUpdateTemplate,
  variables: object
) => {
  const {
    draftSubject,
    draftBody,
    variables: stored,
  } = await (
    ClientUpdatesService as unknown as {
      renderDraft(
        input: object
      ): Promise<typeof clientUpdateTasks.$inferInsert>;
    }
  ).renderDraft({
    row: await row(claimId),
    template,
    trigger: 'handoff',
    dueDate: today,
    variables,
  });
  return { draftSubject, draftBody, variables: stored };
};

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
  await db.delete(staffRoles).where(inArray(staffRoles.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('a withdrawal that is not decided yet', () => {
  it('holds the open draft as it is and refuses to send it', async () => {
    const id = await claim();
    await ClientUpdatesService.runDaily();
    const [before] = await tasks(id);
    expect(before.status).toBe('open');
    await withdraw(id);
    await ClientUpdatesService.runDaily();

    const res = await sendDraft(before.id, manager);
    expect(res).toMatchObject({ sent: false, problems: [WITHDRAWAL_HELD] });
    expect(mails.sent).toBe(0);
    expect(await tasks(id)).toEqual([before]);
    expect((await row(id)).nextClientUpdateDue).toBe(today);
  });

  it('prepares nothing new, neither by day nor after a call', async () => {
    const id = await claim({ submissionDate: addDays(today, -200) });
    await withdraw(id);
    await ClientUpdatesService.runDaily();
    await missed(id);
    expect(await tasks(id)).toEqual([]);
    expect((await row(id)).seniorReviewTaskCreatedAt).toBeNull();
    const { cases } = await ClientUpdatesService.listWarnings().then((w) => ({
      cases: JSON.stringify(w),
    }));
    expect(cases).not.toContain(id);
  });

  it('shows no promised date to the client or to staff', async () => {
    const due = addDays(today, 9);
    const id = await claim({
      nextClientUpdateDue: due,
      nextOfficeAction: {
        id: crypto.randomUUID(),
        type: 'status_enquiry',
        label: 'Status enquiry',
        dueDate: addDays(today, 5),
        owner: 'Team',
        status: 'open',
      },
    });
    await db.insert(clientUpdateTasks).values({
      claimId: id,
      kind: 'client_update_draft',
      trigger: 'scheduled',
      templateKey: 'M1',
      assignedTo: 'Team',
      dueDate: today,
      status: 'sent',
      sentAt: new Date(),
      sentSubject: 'Your update',
      sentBody: 'Hi',
      promisedUpdateDate: due,
    } as typeof clientUpdateTasks.$inferInsert);
    const open = await account(id);
    expect(open.nextUpdate.date).toBe(due);
    await withdraw(id);

    expect((await account(id)).nextUpdate.date).toBeNull();
    expect(JSON.stringify(await account(id))).not.toContain(addDays(today, 5));
    const admin = await ClientUpdatesService.getAdminCase(id);
    expect(admin!.case).toMatchObject({
      nextClientUpdateDue: null,
      withdrawalHeld: true,
    });
    const context = await ClientMessagesService.getContext(id);
    expect(JSON.stringify(context)).not.toContain(due);
  });

  it('a posting in the meantime sets the date; the first mail follows', async () => {
    const id = await claim({ submissionDate: null, nextClientUpdateDue: null });
    await withdraw(id);
    await ClientUpdatesService.onSubmitted(id, addDays(today, -1));
    expect((await row(id)).submissionDate).toBe(addDays(today, -1));
    expect(await tasks(id)).toEqual([]);

    await notEffective(id);
    expect((await tasks(id)).map((t) => [t.templateKey, t.status])).toEqual([
      ['M0', 'open'],
    ]);
  });
});

describe('recorded as not effective', () => {
  it('the schedule goes on from where it was, with the same draft', async () => {
    const id = await claim();
    await ClientUpdatesService.runDaily();
    await withdraw(id);
    await ClientUpdatesService.runDaily();
    await notEffective(id);
    const open = (await tasks(id)).filter((t) => t.status === 'open');
    expect(open).toHaveLength(1);
    const res = await sendDraft(open[0].id, manager);
    expect(res).toMatchObject({ sent: true, problems: [] });
    expect((await row(id)).nextClientUpdateDue! > today).toBe(true);
  });
});

describe('every template', () => {
  it('is held while it is prepared and while it is sent', async () => {
    const id = await claim();
    await withdraw(id);
    const held = await row(id);
    const service = ClientUpdatesService as unknown as {
      createDraftTask(input: object): Promise<unknown>;
    };
    for (const template of CLIENT_UPDATE_TEMPLATES) {
      await expect(
        service.createDraftTask({
          row: held,
          template,
          trigger: 'contact',
          dueDate: today,
          variables: {},
        }),
        template
      ).rejects.toThrow(WITHDRAWAL_HELD);
      const t = await draft(id, { templateKey: template });
      const res = await sendDraft(t.id, manager);
      expect(res, template).toMatchObject({
        sent: false,
        problems: [WITHDRAWAL_HELD],
      });
      await expect(
        ClientUpdatesService.updateTaskDraft(
          t.id,
          { templateKey: template === 'M1' ? 'M2' : 'M1' },
          manager
        ),
        template
      ).rejects.toThrow(WITHDRAWAL_HELD);
      expect((await tasks(id)).find((x) => x.id === t.id)).toEqual(t);
      await db.delete(clientUpdateTasks).where(eq(clientUpdateTasks.id, t.id));
    }
    expect(mails.sent).toBe(0);
  });

  it('nothing goes out by the one way every update is mailed', async () => {
    const id = await claim();
    const mail = { to: 'a@example.com', subject: 'S', paragraphs: ['P'] };
    await withdraw(id);
    expect(await mailClientUpdate(id, mail as never)).toEqual({
      sent: false,
      held: true,
    });
    expect(mails.sent).toBe(0);
    await notEffective(id);
    expect(await mailClientUpdate(id, mail as never)).toEqual({
      sent: true,
      held: false,
    });
  });
});

describe('a claim of the other service', () => {
  for (const caseType of ['bav_cashout', 'vbl_refund'])
    it(`${caseType}: nothing changes with a withdrawal`, async () => {
      const id = await claim();
      await db
        .update(claimsTable)
        .set({ caseType })
        .where(eq(claimsTable.id, id));
      await withdraw(id);
      const { taskId } = await reply(id, 'The office is working on it');
      expect(taskId).not.toBeNull();
      const res = await sendDraft(taskId!, manager);
      expect(res.problems).not.toContain(WITHDRAWAL_HELD);
      const admin = (await ClientUpdatesService.getAdminCase(id))!.case;
      expect(admin).toMatchObject({ withdrawalHeld: false, newsWaiting: [] });
      await notEffective(id);
      expect(await staff(id)).toEqual([]);
    });
});

describe('not effective, and the day has moved on', () => {
  const open = async (id: string) =>
    (await tasks(id)).filter((t) => t.status === 'open');

  it('an old first mail makes way for the update due today, once', async () => {
    const id = await claim({ submissionDate: null, nextClientUpdateDue: null });
    const t1 = await draft(id, {
      templateKey: 'T1',
      trigger: 'handoff',
      ...(await rendered(id, 'T1', { date: long(-20) })),
    });
    await withdraw(id);
    await ClientUpdatesService.onSubmitted(id, addDays(today, -40));
    await ClientUpdatesService.runDaily();
    expect(await tasks(id)).toEqual([t1]);

    await notEffective(id);
    const after = await tasks(id);
    expect(after.find((t) => t.id === t1.id)!.status).toBe('superseded');
    expect((await open(id)).map((t) => t.trigger)).toEqual(['scheduled']);
    expect(await staff(id)).toEqual([]);
    await ClientUpdatesService.runDaily();
    expect(await open(id)).toHaveLength(1);
    expect(mails.sent).toBe(0);
  });

  it('a draft staff edited stays, and a task says it is out of date', async () => {
    const id = await claim({ submissionDate: null, nextClientUpdateDue: null });
    const t1 = await draft(id, {
      templateKey: 'T1',
      trigger: 'handoff',
      draftBody: 'Hi Ana,\n\nMy own words.',
    });
    await withdraw(id);
    await ClientUpdatesService.onSubmitted(id, addDays(today, -40));
    await notEffective(id);
    expect(await open(id)).toEqual([t1]);
    const [task] = await staff(id);
    expect(task).toMatchObject({
      type: 'customer_update',
      title: 'Check the client updates after the withdrawal',
    });
    expect(task.detail).toContain('out of date');
    expect(task.detail).toContain(t1.draftSubject);
  });

  it('an edited draft that still fits is left alone, without a task', async () => {
    const id = await claim();
    const t = await draft(id, {
      templateKey: 'M1',
      draftBody: `Hi Ana,\n\nMy own words. I'll write again by ${long(9)}.`,
    });
    await withdraw(id);
    await ClientUpdatesService.runDaily();
    await notEffective(id);
    expect(await open(id)).toEqual([t]);
    expect(await staff(id)).toEqual([]);
  });
});

describe('news from the office during the hold', () => {
  it('is shown to staff, and gets its draft when the hold ends', async () => {
    const id = await claim();
    await withdraw(id);
    const old = await reply(id, 'First answer');
    const logged = await reply(id, 'The file is complete');
    expect(logged).toMatchObject({ template: null, taskId: null });
    const shown = (await ClientUpdatesService.getAdminCase(id))!.case;
    expect(shown.newsWaiting).toEqual([
      { date: today, outcome: 'First answer' },
      { date: today, outcome: 'The file is complete' },
    ]);

    await notEffective(id);
    const open = (await tasks(id)).filter((t) => t.status === 'open');
    expect(open.map((t) => [t.templateKey, t.contactLogId])).toEqual([
      ['M4', logged.contactId],
    ]);
    expect(
      (await ClientUpdatesService.getContact(logged.contactId))!.draftTaskId
    ).toBe(open[0].id);
    // One update, no burst: the older news is named to staff.
    const [task] = await staff(id);
    expect(task.detail).toContain('First answer');
    expect(task.detail).not.toContain('The file is complete');
    expect(old.contactId).not.toBe(logged.contactId);
    expect(
      (await ClientUpdatesService.getAdminCase(id))!.case.newsWaiting
    ).toEqual([]);
  });

  it('what the office asks the client for comes first', async () => {
    const id = await claim();
    await withdraw(id);
    const asked = await ClientUpdatesService.logContact(
      id,
      {
        contactDate: today,
        channel: 'written',
        type: 'info_request',
        outcome: 'Asks for the passport',
        updateWarranted: true,
        infoRequestSource: 'customer',
        customerAction: 'a copy of your passport',
        customerActionDue: addDays(today, 20),
      } as Parameters<typeof ClientUpdatesService.logContact>[1],
      manager
    );
    await reply(id, 'Working on it');
    await notEffective(id);
    const open = (await tasks(id)).filter((t) => t.status === 'open');
    expect(open.map((t) => [t.templateKey, t.contactLogId])).toEqual([
      ['E2A', asked.contactId],
    ]);
  });
});

it('closing the claim ends the hold: the rules of a closed claim apply', async () => {
  const id = await claim();
  await withdraw(id);
  await db
    .update(claimsTable)
    .set({ status: 'rejected' })
    .where(eq(claimsTable.id, id));
  const admin = await ClientUpdatesService.getAdminCase(id);
  expect(admin!.case.withdrawalHeld).toBe(false);
});
