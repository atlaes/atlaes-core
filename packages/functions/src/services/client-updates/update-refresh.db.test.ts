/**
 * Open drafts follow what is on file, the 7-day updates between money and
 * decision, and the rotation (launch tasks 73 and 74), against PostgreSQL.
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

const mails = vi.hoisted(() => ({ ok: true, sent: 0 }));
vi.mock('./emails/send', async (original) => ({
  ...(await original<typeof import('./emails/send')>()),
  sendClientUpdateEmail: vi.fn(async () => {
    if (mails.ok) mails.sent += 1;
    return mails.ok;
  }),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

import { db } from '../../utils/db';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { sendDraft } from '../../test/send-draft';
import { PayoutFlowService } from '../payout-flow';
import { claimCase } from './case-columns';
import {
  addCalendarMonths,
  addDays,
  formatLongDate,
  todayIso,
} from './schedule';
import { ClientUpdatesService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const today = todayIso();
const later = (days: number) => new Date(Date.now() + days * 86_400_000);
const userIds: string[] = [];
const claimIds: string[] = [];
let actor: { id: string; email: string };

async function user(name: string, role = 'user') {
  const email = `refresh-${name}-${tag}@e2e.test`;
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
      lawFirmRef: `R-${tag}-${claimIds.length}`,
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
const drafts = (id: string) =>
  db
    .select()
    .from(clientUpdateTasks)
    .where(
      and(
        eq(clientUpdateTasks.claimId, id),
        eq(clientUpdateTasks.kind, 'client_update_draft')
      )
    )
    .orderBy(clientUpdateTasks.createdAt);
const open = async (id: string) =>
  (await drafts(id)).filter((t) => t.status === 'open');
/** Updates that went out before, oldest first. */
const history = (id: string, ...keys: string[]) =>
  db.insert(clientUpdateTasks).values(
    keys.map((templateKey, i) => ({
      claimId: id,
      kind: 'client_update_draft',
      trigger: 'scheduled',
      templateKey,
      assignedTo: 'Team',
      dueDate: today,
      status: 'sent',
      sentAt: later(-30 + i),
    }))
  );
const funds = (id: string) =>
  PayoutFlowService.onFundsRecorded(id, { amountEur: 4250, valueDate: today });
const decision = (id: string, refundAmountEur = 4250) =>
  PayoutFlowService.recordDecision(
    id,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'b.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: today,
      refundAmountEur,
      runExtraction: false,
      confirmRefundDecision: true,
    },
    actor
  );
const missed = (id: string) =>
  ClientUpdatesService.logContact(
    id,
    {
      contactDate: today,
      channel: 'phone',
      type: 'unsuccessful_attempt',
      outcome: 'Nobody answered',
    } as Parameters<typeof ClientUpdatesService.logContact>[1],
    actor
  );
const action = (id: string, dueDate = addDays(today, 5)) =>
  ClientUpdatesService.setOfficeAction(
    id,
    { type: 'custom', label: 'Call the office again', dueDate, owner: 'Team' },
    actor
  );
const edit = (taskId: string, draftBody: string) =>
  ClientUpdatesService.updateTaskDraft(taskId, { draftBody }, actor);

beforeAll(async () => {
  actor = await user('manager', 'admin');
});
beforeEach(() => {
  mails.ok = true;
  mails.sent = 0;
});
afterAll(async () => {
  if (claimIds.length)
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  if (userIds.length) {
    await db.delete(documents).where(inArray(documents.userId, userIds));
    await db.delete(auditLogs).where(inArray(auditLogs.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }
});

describe('rotation', () => {
  it('moves on only after a message was sent', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await action(id);
    await ClientUpdatesService.runDaily();
    let [t] = await open(id);
    expect(t.templateKey).toBe('R1_ROUTINE');
    expect(t.draftBody).toContain(
      `Our next follow-up is scheduled for ${formatLongDate(addDays(today, 5))}.`
    );

    // Opened, saved, not delivered: still the first text.
    await ClientUpdatesService.getAdminCase(id);
    await edit(t.id, t.draftBody!);
    mails.ok = false;
    expect((await sendDraft(t.id, actor)).sent).toBe(false);
    expect((await row(id)).nextClientUpdateDue).toBe(today);
    await ClientUpdatesService.runDaily();
    expect((await open(id)).map((x) => x.templateKey)).toEqual(['R1_ROUTINE']);

    mails.ok = true;
    const sent = await sendDraft(t.id, actor);
    expect(sent.problems).toEqual([]);
    expect(sent.nextClientUpdateDue).toBe(addDays(today, 28));
    await db
      .update(claimCase)
      .set({ nextClientUpdateDue: today })
      .where(eq(claimCase.id, id));
    await ClientUpdatesService.runDaily();
    [t] = await open(id);
    expect(t.templateKey).toBe('R2_PROCESSING');
  });

  it('a repeated daily run changes nothing', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await action(id);
    await ClientUpdatesService.runDaily();
    const before = await drafts(id);
    await ClientUpdatesService.runDaily();
    await ClientUpdatesService.getAdminCase(id);
    expect(await drafts(id)).toEqual(before);
    expect(mails.sent).toBe(0);
  });

  it('names no follow-up once it has passed', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await action(id, addDays(today, 1));
    await ClientUpdatesService.runDaily();
    await ClientUpdatesService.runDaily(later(2));
    const [t] = await open(id);
    expect(t.templateKey).toBe('R1_ROUTINE');
    expect(t.draftBody).not.toContain('follow-up');
  });

  it('after six months waits for a next step, and asks staff for it', async () => {
    const id = await claim({
      submissionDate: addDays(addCalendarMonths(today, -6), -10),
      nextOfficeAction: null,
    });
    await db
      .update(claimCase)
      .set({ nextOfficeAction: null, seniorReviewTaskCreatedAt: new Date() })
      .where(eq(claimCase.id, id));
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    expect((await sendDraft(t.id, actor)).sent).toBe(false);
    const { warnings } = await ClientUpdatesService.getAdminCase(id);
    expect(warnings.map((w) => w.kind)).toContain('next_action_missing');

    await action(id);
    const [now] = await open(id);
    expect(now.draftBody).toContain(
      `We'll call the office again by ${formatLongDate(addDays(today, 5))}.`
    );
    expect((await sendDraft(now.id, actor)).problems).toEqual([]);
  });
});

describe('a call nobody answered', () => {
  it('replaces the waiting text; a newer answer replaces it again', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    await missed(id);
    const [t] = await open(id);
    expect(t.templateKey).toBe('CALL_MISSED');
    expect(t.draftBody).toContain("We've tried to reach them by phone");

    await ClientUpdatesService.logContact(
      id,
      {
        contactDate: today,
        channel: 'phone',
        type: 'status_enquiry',
        outcome: 'Still being processed',
        summaryEn: 'where the application stands',
      } as Parameters<typeof ClientUpdatesService.logContact>[1],
      actor
    );
    await ClientUpdatesService.getAdminCase(id);
    expect((await open(id)).map((x) => x.templateKey)).not.toContain(
      'CALL_MISSED'
    );
    expect(mails.sent).toBe(0);
  });
});

describe('money and decision', () => {
  it('money first: the waiting draft becomes the update about the decision', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    const [before] = await open(id);
    await funds(id);
    const [t] = await open(id);
    expect(t).toMatchObject({ id: before.id, templateKey: 'F1_FUNDS' });
    expect(t.draftBody).toContain(
      `or by ${formatLongDate(addDays(today, 7))} at the latest`
    );
    // The promise the client has stays.
    expect((await row(id)).nextClientUpdateDue).toBe(today);
    expect((await row(id)).nextOfficeAction?.type).not.toBe('status_enquiry');

    mails.ok = false;
    expect((await sendDraft(t.id, actor)).sent).toBe(false);
    expect((await row(id)).nextClientUpdateDue).toBe(today);
    mails.ok = true;
    expect(await sendDraft(t.id, actor)).toMatchObject({
      sent: true,
      nextClientUpdateDue: addDays(today, 7),
    });

    // The next one does not announce it again and waits for staff's words.
    await ClientUpdatesService.runDaily(later(7));
    const [next] = await open(id);
    expect(next.templateKey).toBe('F1_FUNDS_NEXT');
    expect(next.draftBody).not.toContain('Good news');
    expect((await sendDraft(next.id, actor)).sent).toBe(false);

    // The decision reconciles: the draft is no longer needed.
    await decision(id);
    expect((await open(id)).map((x) => x.templateKey)).not.toContain(
      'F1_FUNDS_NEXT'
    );
    const after = (await drafts(id)).find((x) => x.id === next.id)!;
    expect(['superseded', 'cancelled']).toContain(after.status);
  });

  it('decision first: the update about the money', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    await decision(id);
    const [t] = await open(id);
    expect(t.templateKey).toBe('F2_DECISION');
    expect(await sendDraft(t.id, actor)).toMatchObject({
      sent: true,
      nextClientUpdateDue: addDays(today, 7),
    });
    await funds(id);
    await ClientUpdatesService.runDaily(later(7));
    expect(
      (await open(id)).filter((x) => x.templateKey?.startsWith('F2'))
    ).toEqual([]);
  });

  it('an earlier promise is honoured, a later one is not moved', async () => {
    const id = await claim({ nextClientUpdateDue: addDays(today, 3) });
    await funds(id);
    await ClientUpdatesService.runDaily();
    expect((await row(id)).nextClientUpdateDue).toBe(addDays(today, 3));
    await ClientUpdatesService.runDaily(later(3));
    expect((await open(id)).map((x) => x.templateKey)).toEqual(['F1_FUNDS']);
  });

  it('different amounts: no standard text, staff are asked', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    await funds(id);
    await decision(id, 4300);
    await ClientUpdatesService.runDaily();
    expect(await open(id)).toEqual([]);
    const view = await ClientUpdatesService.getAdminCase(id);
    expect(view.warnings.map((w) => w.kind)).toContain('update_text_missing');
    expect(view.templatesHeldReason).toBeTruthy();
    expect((await row(id)).nextClientUpdateDue).toBe(today);
  });
});

describe('a draft staff edited', () => {
  it('keeps its text, is marked and waits for a person', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    const mine = `${t.draftBody}\n\nPS: Greetings.`;
    await edit(t.id, mine);
    await funds(id);
    const [marked] = await open(id);
    expect(marked).toMatchObject({
      draftBody: mine,
      templateKey: 'R1_ROUTINE',
    });
    expect(marked.variables!.__outdated).toContain('arrived at the law firm');
    expect((await sendDraft(t.id, actor)).problems.join()).toContain(
      'This draft is outdated'
    );
    expect(mails.sent).toBe(0);

    const next = formatLongDate(addDays(today, 7));
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      {
        draftBody: `Hi Ana,\n\nThe refund has arrived; the letter has not. You'll hear from us again by ${next}.`,
        evidenceChecked: true,
      },
      actor
    );
    await ClientUpdatesService.runDaily();
    const [ok] = await open(id);
    expect(ok.variables!.__outdated).toBeUndefined();
    expect((await sendDraft(t.id, actor)).sent).toBe(true);
  });

  it('a text written again meanwhile is not saved over', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    await funds(id);
    await expect(
      ClientUpdatesService.updateTaskDraft(
        t.id,
        { draftBody: 'typed before', seenTemplate: t.templateKey },
        actor
      )
    ).rejects.toThrow('changed in the meantime');
  });

  it('sending refreshes first and never sends a text nobody read', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    await funds(id);
    // As if the hook had failed: the old text is back.
    await db
      .update(clientUpdateTasks)
      .set({
        templateKey: t.templateKey,
        draftBody: t.draftBody,
        draftSubject: t.draftSubject,
        variables: t.variables,
      })
      .where(eq(clientUpdateTasks.id, t.id));
    const res = await sendDraft(t.id, actor);
    expect(res.sent).toBe(false);
    expect(res.problems.join()).toContain('written again');
    expect(mails.sent).toBe(0);
    expect((await sendDraft(t.id, actor)).sent).toBe(true);
  });
});
