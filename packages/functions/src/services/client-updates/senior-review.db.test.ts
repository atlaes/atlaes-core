/**
 * Six-month review with a named reviewer, switching templates, the checks
 * before sending and the timeline entry (launch tasks 68 and 72).
 *   pnpm vitest run src/services/client-updates/senior-review.db.test.ts
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';

const mails = vi.hoisted(() => ({ ok: true, notices: [] as string[] }));
vi.mock('./emails/send', async (original) => {
  const real = await original<typeof import('./emails/send')>();
  return {
    ...real,
    sendClientUpdateEmail: vi.fn(async () => mails.ok),
    sendTaskNoticeEmail: vi.fn(async (m: { subject: string }) => {
      mails.notices.push(m.subject);
      return true;
    }),
  };
});

import { db } from '../../utils/db';
import {
  auditLogs,
  documents,
  profiles,
  users,
} from '../../drizzle/schema/shared';
import { officeComplaints } from '../../drizzle/schema/complaints';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import {
  clientContactLog,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { claimCase } from './case-columns';
import { claimEndings } from './ended-by';
import {
  addCalendarMonths,
  addDays,
  clientDateOnOrBefore,
  formatLongDate,
  todayIso,
} from './schedule';
import { sendClientUpdateEmail } from './emails/send';
import { ClientUpdatesService } from '.';
import { sendDraft } from '../../test/send-draft';

const tag = Math.random().toString(36).slice(2, 8);
const today = todayIso();
const old = addDays(addCalendarMonths(today, -6), -3);
const userIds: string[] = [];
const claimIds: string[] = [];
let manager: { id: string; email: string };
let nameless: { id: string; email: string };
let caseManager: { id: string; email: string };

async function user(name: string, role: string, first?: string) {
  const email = `review-${name}-${tag}@e2e.test`;
  const [u] = await db
    .insert(users)
    .values({ email, emailVerified: true, role })
    .returning();
  userIds.push(u.id);
  if (first)
    await db
      .insert(profiles)
      .values({ userId: u.id, firstName: first, lastName: 'Example' });
  return { id: u.id as string, email };
}

async function claim(submissionDate = old, set: object = {}) {
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: (await user(`c${claimIds.length}`, 'user')).id,
      status: 'processing',
      workflowState: 'processing',
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      firstName: 'Ana',
      lastName: 'Silva',
    })
    .returning();
  claimIds.push(c.id);
  await db
    .update(claimCase)
    .set({
      submissionDate,
      pensionOffice: 'DRV Test',
      nextClientUpdateDue: addDays(today, 30),
      ...set,
    })
    .where(eq(claimCase.id, c.id));
  return c.id as string;
}
const row = async (id: string) => (await ClientUpdatesService.getCase(id))!;
const updates = (id: string) =>
  db.select().from(clientUpdateTasks).where(eq(clientUpdateTasks.claimId, id));
const reviewOf = async (id: string) =>
  (await updates(id)).find((t) => t.kind === 'senior_review')!;
const staffTask = async (claimId: string) =>
  (
    await db
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, claimId),
          eq(staffTasks.type, 'senior_review')
        )
      )
  )[0];
const timeline = async (claimId: string) =>
  (
    await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, claimId))
  ).filter((w) => (w.metadata as any)?.type === 'client_update');
const draft = async (
  claimId: string,
  templateKey = 'M3_ONWARD',
  set: object = {}
) => {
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
      draftBody: `Hi Ana,\n\nNo news yet. You'll hear from me again by ${formatLongDate(addDays(today, 12))}.`,
      status: 'open',
      ...set,
    })
    .returning();
  return t;
};
const contact = (claimId: string, over: object) =>
  ClientUpdatesService.logContact(
    claimId,
    {
      contactDate: addDays(today, -1),
      channel: 'phone',
      type: 'status_enquiry',
      outcome: 'Spoke to the office',
      summaryEn: 'The office has everything it needs.',
      updateWarranted: false,
      ...over,
    } as any,
    manager
  );
const outcome = (over: object = {}) => ({
  complaintFiled: false,
  reviewerId: manager.id,
  reviewerRole: 'managing director' as const,
  reason: 'The office waits for a file from another office.',
  clientText: null as string | null,
  ...over,
});

beforeAll(async () => {
  manager = await user('manager', 'admin', 'Rita');
  nameless = await user('nameless', 'admin');
  caseManager = await user('cm', 'admin', 'Carl');
  await db.insert(staffRoles).values([
    { userId: manager.id, role: 'manager' },
    { userId: nameless.id, role: 'manager' },
    { userId: caseManager.id, role: 'case_manager' },
  ]);
});
afterEach(() => {
  mails.ok = true;
  mails.notices = [];
  vi.mocked(sendClientUpdateEmail).mockClear();
});
afterAll(async () => {
  await db.delete(staffTasks).where(inArray(staffTasks.claimId, claimIds));
  await db
    .delete(clientUpdateTasks)
    .where(inArray(clientUpdateTasks.claimId, claimIds));
  await db
    .delete(clientContactLog)
    .where(inArray(clientContactLog.claimId, claimIds));
  await db
    .delete(claimWorkflowStates)
    .where(inArray(claimWorkflowStates.claimId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, claimIds));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(documents).where(inArray(documents.userId, userIds));
  await db.delete(staffRoles).where(inArray(staffRoles.userId, userIds));
  await db.delete(profiles).where(inArray(profiles.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('six-month review', () => {
  it('opens one staff task, without an alert mail, and only without a decision', async () => {
    const due = await claim();
    const decided = await claim(old, { decisionReceivedAt: new Date() });
    const young = await claim(addDays(today, -40));
    await ClientUpdatesService.runDaily();
    await ClientUpdatesService.runDaily();

    expect(
      (await updates(due)).filter((t) => t.kind === 'senior_review')
    ).toHaveLength(1);
    expect(await staffTask(due)).toMatchObject({
      status: 'open',
      title: 'Six-month review',
    });
    expect(mails.notices.filter((s) => /review/i.test(s))).toEqual([]);
    expect(await reviewOf(decided)).toBeUndefined();
    expect(await reviewOf(young)).toBeUndefined();
  });

  it('needs a manager with a name, a role and a reason', async () => {
    const id = await claim();
    await ClientUpdatesService.runDaily();
    const review = await reviewOf(id);
    const finish = (over: object) =>
      ClientUpdatesService.completeTask(review.id, manager, outcome(over));
    await expect(finish({ reason: ' ' })).rejects.toThrow('needs a reason');
    await expect(finish({ reviewerId: caseManager.id })).rejects.toThrow(
      'Invalid reviewer'
    );
    await expect(finish({ reviewerId: nameless.id })).rejects.toThrow(
      'needs a name'
    );
    expect((await reviewOf(id)).status).toBe('open');
  });

  it('without a complaint: records who and why, and drafts M6B naming them', async () => {
    const id = await claim();
    await ClientUpdatesService.runDaily();
    const review = await reviewOf(id);
    const res = await ClientUpdatesService.completeTask(
      review.id,
      manager,
      outcome()
    );
    expect(res.template).toBe('M6B');
    expect(await reviewOf(id)).toMatchObject({
      status: 'done',
      sentBy: manager.id,
      sentBody: 'The office waits for a file from another office.',
      variables: {
        reviewerId: manager.id,
        reviewerName: 'Rita Example',
        reviewerRole: 'managing director',
        complaintFiled: 'false',
      },
    });
    expect(await staffTask(id)).toMatchObject({
      status: 'done',
      closedBy: manager.id,
    });
    const m6b = (await ClientUpdatesService.getTask(res.taskId!))!;
    expect(m6b.draftBody).toContain(
      'Rita Example, our managing director, has reviewed your application'
    );
    // The internal reason is not in the text; the outcome is still to write.
    expect(m6b.draftBody).not.toContain('file from another office');
    expect(m6b.unresolvedPlaceholders).toEqual(['reviewOutcome']);
    const early = await sendDraft(m6b.id, manager);
    expect(early.problems).toContain('Unresolved placeholder in the draft');

    // A second click changes nothing.
    await expect(
      ClientUpdatesService.completeTask(review.id, manager, outcome())
    ).rejects.toThrow('not open');
    expect(
      (await updates(id)).filter((t) => t.templateKey === 'M6B')
    ).toHaveLength(1);

    await ClientUpdatesService.updateTaskDraft(
      m6b.id,
      { variables: { reviewOutcome: 'The file moves between two offices.' } },
      manager
    );
    const sent = await sendDraft(m6b.id, manager);
    expect(sent).toMatchObject({ sent: true, problems: [] });
  });

  it('with a complaint: only when one is logged', async () => {
    const id = await claim();
    await ClientUpdatesService.runDaily();
    const review = await reviewOf(id);
    const finish = (complaintFiled: boolean) =>
      ClientUpdatesService.completeTask(
        review.id,
        manager,
        outcome({ complaintFiled })
      );
    await expect(finish(true)).rejects.toThrow('contact log');
    const sent = { type: 'complaint', channel: 'portal' };
    // Task 69: the decision and the proof first.
    await expect(contact(id, sent)).rejects.toThrow('manager has to decide');
    const [proof] = await db
      .insert(documents)
      .values({
        userId: manager.id,
        fileName: 'confirmation.pdf',
        fileType: 'application/pdf',
        fileSize: 1,
        s3Key: `test/${id}.pdf`,
        documentType: 'complaint_proof',
      })
      .returning();
    const [complaint] = await db
      .insert(officeComplaints)
      .values({
        claimId: id,
        decision: 'file',
        status: 'decided',
        reason: 'No progress',
        decidedBy: manager.id,
      })
      .returning();
    await expect(contact(id, sent)).rejects.toThrow('Upload the proof');
    await db
      .update(officeComplaints)
      .set({ proofKind: 'portal_confirmation', proofDocumentId: proof.id })
      .where(eq(officeComplaints.id, complaint.id));
    const { taskId } = await contact(id, sent);
    await expect(finish(false)).rejects.toThrow('a complaint is');
    const res = await finish(true);
    // Its text was drafted when the complaint was recorded, once.
    expect(res).toEqual({ template: 'M6A', taskId: null });
    const m6a = (await ClientUpdatesService.getTask(taskId!))!;
    expect(m6a.status).toBe('open');
    expect(m6a.draftBody).toContain(
      `On ${formatLongDate(addDays(today, -1))}, we raised the delay`
    );
  });

  it('a decision ends the open review; reopening a closed case brings it back', async () => {
    const id = await claim();
    await ClientUpdatesService.runDaily();
    await ClientUpdatesService.onDecision(id, new Date(), manager, {
      keepSequence: true,
    });
    expect((await reviewOf(id)).status).toBe('cancelled');
    expect((await staffTask(id)).status).toBe('cancelled');

    const back = await claim();
    await ClientUpdatesService.runDaily();
    await ClientUpdatesService.onStatusChanged(back, 'rejected', manager);
    expect((await staffTask(back)).status).toBe('cancelled');
    await ClientUpdatesService.onStatusChanged(back, 'processing', manager);
    expect((await row(back)).seniorReviewTaskCreatedAt).toBeNull();
  });

  it('a reviewer chosen for the case goes into the open M5, edits stay', async () => {
    const id = await claim(addDays(today, -150));
    const { taskId } = await contact(id, {
      type: 'written_reminder',
      channel: 'letter',
      updateWarranted: true,
    });
    const before = (await ClientUpdatesService.getTask(taskId!))!;
    expect(before.draftBody).toContain('[reviewer name]');
    await ClientUpdatesService.updateTaskDraft(
      taskId!,
      { draftBody: `${before.draftBody}\n\nPS: all the best` },
      manager
    );
    await ClientUpdatesService.updateCaseFields(
      id,
      {
        reviewer: {
          reviewerId: manager.id,
          reviewerRole: 'head of customer service',
        },
      },
      manager
    );
    const after = (await ClientUpdatesService.getTask(taskId!))!;
    expect(after.draftBody).toContain(
      'Rita Example, our head of customer service, will review'
    );
    expect(after.draftBody).toContain('PS: all the best');
  });
});

describe('switching the template', () => {
  it('takes what the log supports and keeps the promised date', async () => {
    const id = await claim(addDays(today, -60));
    const promise = formatLongDate(addDays(today, 20));
    const t = await draft(id, 'M1', { variables: { date: promise } });
    await expect(
      ClientUpdatesService.updateTaskDraft(
        t.id,
        { templateKey: 'M3A', replaceEdits: true },
        manager
      )
    ).rejects.toThrow('Invalid template');

    const call = await contact(id, {});
    // The text is not the template's: staff wrote it.
    await expect(
      ClientUpdatesService.updateTaskDraft(
        t.id,
        { templateKey: 'M3A' },
        manager
      )
    ).rejects.toThrow('needs your confirmation');
    expect((await ClientUpdatesService.getTask(t.id))!.draftBody).toBe(
      t.draftBody
    );
    const next = await ClientUpdatesService.updateTaskDraft(
      t.id,
      { templateKey: 'M3A', replaceEdits: true },
      manager
    );
    expect(next).toMatchObject({
      templateKey: 'M3A',
      contactLogId: call.contactId,
    });
    expect(next.draftBody).toContain('The office has everything it needs.');
    expect(next.draftBody).toContain(`again by ${promise}`);
    const [log] = (
      await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id))
    ).filter((a) => (a.details as any)?.previousTemplate === 'M1');
    expect((log.details as any).previousBody).toBe(t.draftBody);

    // Not edited since: the next change needs no confirmation.
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { templateKey: 'M2' },
      manager
    );
    const view = await ClientUpdatesService.getAdminCase(id);
    expect(view.applicableTemplates).toEqual(
      expect.arrayContaining(['M1', 'M2', 'M3A', 'M4'])
    );
    expect(view.applicableTemplates).not.toContain('M6A');
    expect(view.tasks.find((x) => x.id === t.id)?.edited).toBe(false);
  });
});

describe('sending', () => {
  it('writes one timeline entry linked to the sent text', async () => {
    const id = await claim(addDays(today, -60));
    const promised = addDays(today, 20);
    const t = await draft(id, 'M3_ONWARD', {
      draftBody: `Hi Ana,\n\nNo news yet. You'll hear from me again by ${formatLongDate(promised)}.`,
    });
    const res = await sendDraft(t.id, manager);
    expect(res).toMatchObject({ sent: true, nextClientUpdateDue: promised });
    const entries = await timeline(id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      state: 'processing',
      previousState: 'processing',
      metadata: {
        taskId: t.id,
        subject: 'Your update',
        adminEmail: manager.email,
        promisedUpdateDate: promised,
      },
    });
    expect((await ClientUpdatesService.getTask(t.id))!.sentBody).toBe(
      t.draftBody
    );
    await expect(sendDraft(t.id, manager)).rejects.toThrow('not open');
    expect(await timeline(id)).toHaveLength(1);
  });

  it('a failed delivery keeps draft and promise, and records nothing', async () => {
    const id = await claim(addDays(today, -60));
    const t = await draft(id);
    const due = (await row(id)).nextClientUpdateDue;
    mails.ok = false;
    const res = await sendDraft(t.id, manager);
    expect(res.sent).toBe(false);
    expect((await ClientUpdatesService.getTask(t.id))!.status).toBe('open');
    expect((await row(id)).nextClientUpdateDue).toBe(due);
    expect(await timeline(id)).toEqual([]);
    mails.ok = true;
    expect((await sendDraft(t.id, manager)).sent).toBe(true);
    expect(await timeline(id)).toHaveLength(1);
  });

  it('stops for a contact logged later until staff checked the text', async () => {
    const id = await claim(addDays(today, -60));
    // Written a minute ago: both rows can share a millisecond otherwise.
    const t = await draft(id, 'M3_ONWARD', {
      createdAt: new Date(Date.now() - 60_000),
    });
    await contact(id, { type: 'office_reply' });
    const res = await sendDraft(t.id, manager);
    expect(res.problems.join()).toContain('logged after this draft');
    // Saving other changes is not that check.
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      {
        draftBody: `Hi Ana,\n\nStill nothing. You'll hear from me again by ${formatLongDate(addDays(today, 12))}.`,
      },
      manager
    );
    expect((await sendDraft(t.id, manager)).sent).toBe(false);
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
    const { newestContact } = await ClientUpdatesService.getAdminCase(id);
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { evidenceChecked: true, seenContact: newestContact },
      manager
    );
    expect((await sendDraft(t.id, manager)).sent).toBe(true);
  });

  it('two drafts at once: one has to be discarded first', async () => {
    const id = await claim(addDays(today, -60));
    const a = await draft(id);
    const b = await draft(id, 'M1');
    expect((await sendDraft(a.id, manager)).problems.join()).toContain(
      'Another update is waiting'
    );
    await ClientUpdatesService.discardDraft(b.id, 'Written twice', manager);
    expect((await ClientUpdatesService.getTask(b.id))!.status).toBe(
      'cancelled'
    );
    await expect(
      ClientUpdatesService.discardDraft(b.id, 'Again', manager)
    ).rejects.toThrow('not open');
    expect((await sendDraft(a.id, manager)).sent).toBe(true);
  });

  it('refuses a recipient other than the one staff saw', async () => {
    const id = await claim(addDays(today, -60));
    const t = await draft(id);
    const res = await sendDraft(t.id, manager, {
      expectedTo: 'someone-else@e2e.test',
    });
    expect(res.problems.join()).toContain('has changed');
  });
});

describe('after a decision, before the payout invitation', () => {
  const TRUE_TEXT =
    'Hi Ana,\n\nThe pension office has decided on your refund. We are waiting for the payment.';

  for (const months of [4, 7])
    it(`the promised update goes out with a corrected text (${months} months)`, async () => {
      const id = await claim(addCalendarMonths(today, -months), {
        nextClientUpdateDue: today,
        seniorReviewTaskCreatedAt: new Date(),
      });
      await ClientUpdatesService.onDecision(id, new Date(), manager, {
        keepSequence: true,
      });
      // Only a date is noted, no checked decision: no standard text may be
      // written (handover v1.2 ch. 07, "suppress the standard drafts for
      // unclear decisions"). Staff correct the draft they had.
      await ClientUpdatesService.runDaily();
      expect(await updates(id)).toEqual([]);
      const t = await draft(id);

      const first = await sendDraft(t.id, manager);
      expect(first.sent).toBe(false);
      expect(first.problems.join()).toContain('This draft is outdated');
      await ClientUpdatesService.updateTaskDraft(
        t.id,
        {
          draftBody: `${t.draftBody} We are waiting for the decision.`,
          evidenceChecked: true,
          seenOutdated: 'unclear',
        },
        manager
      );
      const untrue = await sendDraft(t.id, manager);
      expect(untrue.problems.join()).toContain('correct the text');

      await ClientUpdatesService.updateTaskDraft(
        t.id,
        { draftBody: TRUE_TEXT },
        manager
      );
      // The date the client has is today: the text has to name the next one.
      const dateless = await sendDraft(t.id, manager);
      expect(dateless.problems.join()).toContain('when the next one comes');
      const next = addDays(today, 10);
      await ClientUpdatesService.updateTaskDraft(
        t.id,
        {
          draftBody: `${TRUE_TEXT} I'll update you again by ${formatLongDate(next)}.`,
        },
        manager
      );
      const res = await sendDraft(t.id, manager);
      expect(res).toMatchObject({ sent: true, problems: [] });
      expect(res.nextClientUpdateDue).toBe(next);
    });

  it('a discarded update does not come back before the next round', async () => {
    const id = await claim(addDays(today, -60), { nextClientUpdateDue: today });
    await ClientUpdatesService.runDaily();
    const [t] = await updates(id);
    await ClientUpdatesService.discardDraft(t.id, 'Phoned them', manager);
    await ClientUpdatesService.runDaily();
    await ClientUpdatesService.runDaily(new Date(Date.now() + 5 * 86_400_000));
    expect(await updates(id)).toHaveLength(1);
    // The promise to the client is not settled by it.
    expect((await row(id)).nextClientUpdateDue).toBe(today);

    await ClientUpdatesService.runDaily(new Date(Date.now() + 28 * 86_400_000));
    const all = await updates(id);
    expect(all.map((x) => x.status).sort()).toEqual(['cancelled', 'open']);
    expect(all.find((x) => x.status === 'open')!.dueDate).toBe(
      clientDateOnOrBefore(addDays(today, 28))
    );
  });

  it('a new promise starts a new period', async () => {
    const id = await claim(addDays(today, -60), { nextClientUpdateDue: today });
    await ClientUpdatesService.runDaily();
    const [t] = await updates(id);
    await ClientUpdatesService.discardDraft(t.id, 'Phoned them', manager);
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: addDays(today, 1) })
      .where(eq(claimCase.id, id));
    await ClientUpdatesService.runDaily();
    expect((await updates(id)).filter((x) => x.status === 'open')).toHaveLength(
      1
    );
  });

  it('a decision nobody checked holds the update until it is settled', async () => {
    const id = await claim(addDays(today, -60));
    const t = await draft(id);
    const [d] = await db
      .insert(payoutDecisions)
      .values({
        claimId: id,
        source: 'admin',
        receivedAt: today,
        objectionDeadline: addDays(today, 30),
        clientReviewBy: addDays(today, 7),
      } as typeof payoutDecisions.$inferInsert)
      .returning();
    const held = await sendDraft(t.id, manager);
    expect(held.problems.join()).toContain('has not been checked yet');
    expect((await ClientUpdatesService.getTask(t.id))!.status).toBe('open');
    expect(sendClientUpdateEmail).not.toHaveBeenCalled();
    await db
      .update(payoutDecisions)
      .set({ source: 'upload_rejected' })
      .where(eq(payoutDecisions.id, d.id));
    expect((await sendDraft(t.id, manager)).sent).toBe(true);
  });

  it('the account shows no promised date once it has passed', async () => {
    const due = async (nextClientUpdateDue: string) => {
      await db
        .update(claimCase)
        .set({ nextClientUpdateDue })
        .where(eq(claimCase.id, id));
      return (await ClientUpdatesService.getAccountCase(
        (await row(id)).userId
      ))!.nextUpdate;
    };
    const id = await claim(addDays(today, -60), { nextClientUpdateDue: today });
    await ClientUpdatesService.runDaily();
    const [t] = await updates(id);
    await ClientUpdatesService.discardDraft(t.id, 'Phoned them', manager);

    const past = addDays(today, -1);
    expect(await due(past)).toMatchObject({ date: null, text: null });
    // Staff still see it as overdue.
    const admin = await ClientUpdatesService.getAdminCase(id);
    expect(admin.case.nextClientUpdateDue).toBe(past);
    expect(admin.warnings.map((w) => w.detail).join()).toContain(past);
    // A date nobody told the client is not shown; the sent one is.
    const next = addDays(today, 5);
    expect((await due(next)).date).toBeNull();
    await draft(id, 'M1', { status: 'sent', promisedUpdateDate: next });
    expect((await due(next)).date).toBe(next);
  });

  it('while a decision waits, staff are not offered "still waiting" texts', async () => {
    const id = await claim(addDays(today, -60));
    const t = await draft(id, 'M1');
    const before = await ClientUpdatesService.getAdminCase(id);
    expect(before.applicableTemplates).toContain('M2');
    expect(before.templatesHeldReason).toBeNull();
    await db.insert(payoutDecisions).values({
      claimId: id,
      source: 'admin',
      receivedAt: today,
      objectionDeadline: addDays(today, 30),
      clientReviewBy: addDays(today, 7),
    } as typeof payoutDecisions.$inferInsert);
    const held = await ClientUpdatesService.getAdminCase(id);
    expect(held.applicableTemplates).not.toContain('M2');
    expect(held.templatesHeldReason).toContain('waits to be checked');
    await expect(
      ClientUpdatesService.updateTaskDraft(t.id, { templateKey: 'M2' }, manager)
    ).rejects.toThrow('waits to be checked');
  });

  it('an old six-month review can be finished or closed', async () => {
    const decidedLater = async () => {
      const id = await claim();
      await ClientUpdatesService.runDaily();
      const review = await reviewOf(id);
      await expect(
        ClientUpdatesService.discardDraft(review.id, 'Too early', manager)
      ).rejects.toThrow('needs to be finished');
      // As decisions were recorded before the rule: the review stayed open.
      await db
        .update(claimCase)
        .set({ decisionReceivedAt: new Date() })
        .where(eq(claimCase.id, id));
      return { id, review };
    };
    const a = await decidedLater();
    const res = await ClientUpdatesService.completeTask(
      a.review.id,
      manager,
      outcome()
    );
    expect(res.taskId).toBeNull();
    expect((await reviewOf(a.id)).status).toBe('done');
    expect((await staffTask(a.id)).status).toBe('done');
    expect(
      (await updates(a.id)).filter((t) => /^M6[AB]$/.test(t.templateKey ?? ''))
    ).toEqual([]);

    const b = await decidedLater();
    await ClientUpdatesService.discardDraft(b.review.id, 'Decided', manager);
    expect((await reviewOf(b.id)).status).toBe('cancelled');
    expect((await staffTask(b.id)).status).toBe('cancelled');
    await ClientUpdatesService.runDaily();
    expect(
      (await updates(b.id)).filter((t) => t.kind === 'senior_review')
    ).toHaveLength(1);
  });
});

it('an update sent later does not change who ended an older claim', async () => {
  const id = await claim(addDays(today, -60));
  await db.insert(claimWorkflowStates).values({
    claimId: id,
    state: 'rejected',
    triggeredBy: 'user',
    metadata: { action: 'confirm_stop' },
    createdAt: new Date(Date.now() - 60_000),
  });
  await db
    .update(claimsTable)
    .set({ status: 'rejected', workflowState: 'rejected' })
    .where(eq(claimsTable.id, id));
  const ending = async () => (await claimEndings([await row(id)])).get(id);
  expect(await ending()).toBe('stopped');
  await contact(id, {});
  const t = await draft(id, 'M3A', { trigger: 'contact' });
  await ClientUpdatesService.updateTaskDraft(
    t.id,
    { evidenceChecked: true },
    manager
  );
  // Nothing new can be promised on a closed case.
  const promised = await sendDraft(t.id, manager);
  expect(promised.sent).toBe(false);
  expect(promised.problems.join()).toContain('has no next update');
  await ClientUpdatesService.updateTaskDraft(
    t.id,
    { draftBody: 'Hi Ana,\n\nThe office sent your papers back.' },
    manager
  );
  expect(await sendDraft(t.id, manager)).toMatchObject({
    sent: true,
  });
  expect(await timeline(id)).toHaveLength(1);
  expect(await ending()).toBe('stopped');
});
