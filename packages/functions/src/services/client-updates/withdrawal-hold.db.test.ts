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
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { sendDraft } from '../../test/send-draft';
import { ContractWithdrawalService } from '../contract-withdrawal';
import { ClientMessagesService } from '../client-messages';
import { claimCase, WITHDRAWAL_HELD } from './case-columns';
import { addDays, todayIso } from './schedule';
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
