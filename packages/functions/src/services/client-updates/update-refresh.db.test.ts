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
import { Hono } from 'hono';

const mails = vi.hoisted(() => ({
  ok: true,
  sent: 0,
  bodies: [] as string[],
}));
/** Runs once while `sendTask` works, after its own checks have begun. */
const during = vi.hoisted(() => ({
  run: null as null | (() => Promise<unknown>),
}));
vi.mock('./takeover', async (original) => {
  const real = await original<typeof import('./takeover')>();
  return {
    ...real,
    takeoverProblem: async (
      ...args: Parameters<typeof real.takeoverProblem>
    ) => {
      const run = during.run;
      during.run = null;
      await run?.();
      return real.takeoverProblem(...args);
    },
  };
});
vi.mock('../email', async (original) => ({
  ...(await original<object>()),
  sendClientMessageEmail: vi.fn(async () => true),
}));
vi.mock('./emails/send', async (original) => ({
  ...(await original<typeof import('./emails/send')>()),
  sendClientUpdateEmail: vi.fn(async (m: { paragraphs: string[] }) => {
    if (mails.ok) {
      mails.sent += 1;
      mails.bodies.push(m.paragraphs.join('\n\n'));
    }
    return mails.ok;
  }),
  sendTaskNoticeEmail: vi.fn(async () => true),
}));

import { db } from '../../utils/db';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import {
  clientLetters,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import { sendDraft } from '../../test/send-draft';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { AuthService } from '../../utils/auth';
import clientUpdatesAdmin from '../../routes/client-updates-admin';
import { PayoutFlowService } from '../payout-flow';
import { ClientMessagesService } from '../client-messages';
import { claimCase } from './case-columns';
import {
  addCalendarMonths,
  addDays,
  clientDateOnOrBefore,
  formatLongDate,
  nextScheduledOfficeAction,
  todayIso,
} from './schedule';
import { draftVersion, historyOf } from './draft-version';
import { updateLimit } from './interim';
import { untoldNews } from './told';
import { ClientUpdatesService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const today = todayIso();
/** A date suggested to the client is never on a weekend or holiday. */
const workday = (days: number) => clientDateOnOrBefore(addDays(today, days));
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
  mails.bodies = [];
  during.run = null;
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
    expect(sent.nextClientUpdateDue).toBe(workday(28));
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
      `or by ${formatLongDate(workday(7))} at the latest`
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
      nextClientUpdateDue: workday(7),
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
      nextClientUpdateDue: workday(7),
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

    const next = formatLongDate(workday(7));
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      {
        draftBody: `Hi Ana,\n\nThe refund has arrived; the letter has not. You'll hear from us again by ${next}.`,
        evidenceChecked: true,
        seenOutdated: 'funds',
      },
      actor
    );
    await ClientUpdatesService.runDaily();
    const [ok] = await open(id);
    expect(ok.variables!.__outdated).toBeUndefined();
    expect(
      (
        await sendDraft(t.id, actor, {
          tellsNews: { news: 'funds', told: true },
        })
      ).sent
    ).toBe(true);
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
        { draftBody: 'typed before', seenVersion: draftVersion(t) },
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

const audits = (id: string, action: string) =>
  db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.resourceId, id), eq(auditLogs.action, action)))
    .orderBy(auditLogs.createdAt);
/** A case whose third update is drafted, and edited by hand. */
async function edited(over: object = {}) {
  const id = await claim(over);
  await history(id, 'M1', 'M2');
  await ClientUpdatesService.runDaily();
  const [t] = await open(id);
  await edit(
    t.id,
    t.draftBody!.replace('Hi Ana,', 'Hi Ana,\n\nHappy new year!')
  );
  return { id, t: (await open(id))[0] };
}

describe('news while a draft is being sent (review, must 1)', () => {
  for (const [what, record] of [
    ['the decision', decision],
    ['the money', funds],
  ] as const) {
    it(`${what}: an edited draft that was just marked does not go out`, async () => {
      const { id, t } = await edited();
      during.run = () => record(id);
      const res = await sendDraft(t.id, actor);
      expect(res.sent).toBe(false);
      expect(res.problems.join()).toContain('This draft is outdated');
      expect(mails.sent).toBe(0);
      const [still] = await open(id);
      expect(still.draftBody).toBe(t.draftBody);
      expect(still.variables!.__outdated).toBeTruthy();
    });
  }

  it('the refresh failed: what is on file is read again', async () => {
    const { id, t } = await edited();
    during.run = async () => {
      const spy = vi
        .spyOn(ClientUpdatesService, 'refreshOpenDrafts')
        .mockRejectedValue(new Error('no connection'));
      await decision(id);
      spy.mockRestore();
      expect((await open(id))[0].variables!.__outdated).toBeUndefined();
    };
    const res = await sendDraft(t.id, actor);
    expect(res.sent).toBe(false);
    expect(res.problems.join()).toContain('Only the money is still missing');
    expect(mails.sent).toBe(0);
    const [now] = await open(id);
    expect(now.status).toBe('open');
    expect(now.variables!.__outdated).toBeTruthy();
  });
});

describe('two tabs (review, must 2)', () => {
  it('an old text is not saved over a renewed draft of the same template', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await action(id, addDays(today, 5));
    await ClientUpdatesService.runDaily();
    const [first] = await open(id);
    await action(id, addDays(today, 12));
    const [renewed] = await open(id);
    expect(renewed.templateKey).toBe(first.templateKey);
    expect(renewed.draftBody).toContain(formatLongDate(addDays(today, 12)));

    const mine = `${first.draftBody}\n\nPS: Greetings.`;
    await expect(
      ClientUpdatesService.updateTaskDraft(
        first.id,
        { draftBody: mine, seenVersion: draftVersion(first) },
        actor
      )
    ).rejects.toThrow('changed in the meantime');
    expect((await open(id))[0].draftBody).toBe(renewed.draftBody);
    // Nor sent from the old page.
    const res = await sendDraft(first.id, actor, {
      seenVersion: draftVersion(first),
    });
    expect(res).toMatchObject({ sent: false });
    expect(res.problems.join()).toContain('changed in the meantime');

    // Saved all the same (no version): the old date still does not go out,
    // not even when somebody confirms the text.
    await edit(first.id, mine);
    expect((await sendDraft(first.id, actor)).sent).toBe(false);
    const [marked] = await open(id);
    expect(marked.variables!.__outdated).toContain(
      formatLongDate(addDays(today, 12))
    );
    await ClientUpdatesService.updateTaskDraft(
      first.id,
      { evidenceChecked: true, seenOutdated: marked.variables!.__outdatedKey },
      actor
    );
    const confirmed = await sendDraft(first.id, actor);
    expect(confirmed.sent).toBe(false);
    expect(confirmed.problems.join()).toContain(
      `put ${formatLongDate(addDays(today, 12))} in the text`
    );
    expect(mails.sent).toBe(0);

    await edit(
      first.id,
      mine.replace(
        formatLongDate(addDays(today, 5)),
        formatLongDate(addDays(today, 12))
      )
    );
    expect((await sendDraft(first.id, actor)).problems).toEqual([]);
    expect(mails.bodies[0]).toContain(formatLongDate(addDays(today, 12)));
  });

  it('a mark set while a save runs is not lost', async () => {
    const { id, t } = await edited();
    const spy = vi
      .spyOn(ClientUpdatesService, 'getCase')
      .mockImplementationOnce(async (claimId) => {
        spy.mockRestore();
        await funds(id);
        return ClientUpdatesService.getCase(claimId);
      });
    await expect(edit(t.id, `${t.draftBody}\n\nPS`)).rejects.toThrow('reload');
    expect((await open(id))[0].variables!.__outdated).toBeTruthy();
  });
});

it('the admin page is told why a save was refused (review, must 2)', async () => {
  const { t } = await edited();
  const token = AuthService.generateTokens({
    userId: actor.id,
    email: actor.email,
    emailVerified: true,
    role: 'admin',
  }).accessToken;
  const app = new Hono().route('/', clientUpdatesAdmin);
  const patch = async (body: object) => {
    const res = await app.request(`/tasks/${t.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, ...((await res.json()) as any) };
  };
  const draftBody = `${t.draftBody}\n\nPS`;
  expect(await patch({ draftBody, seenVersion: 'old' })).toMatchObject({
    status: 409,
    error: expect.stringContaining('changed in the meantime'),
  });
  const saved = await patch({ draftBody, seenVersion: draftVersion(t) });
  expect(saved.status).toBe(200);
  expect(saved.task.version).toBe(draftVersion(saved.task));

  // A page from before this release names no version: refused once the
  // engine has written the draft again.
  const other = await claim();
  await history(other, 'M1', 'M2');
  await ClientUpdatesService.runDaily();
  const [fresh] = await open(other);
  await funds(other);
  const old = await app.request(`/tasks/${fresh.id}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ draftBody: fresh.draftBody }),
  });
  expect(old.status).toBe(409);
  expect((await open(other))[0].templateKey).toBe('F1_FUNDS');
});

describe('the further interim update (review, must 3)', () => {
  it('goes out only with a real paragraph about the delay', async () => {
    const id = await claim();
    await funds(id);
    await history(id, 'M1', 'F1_FUNDS');
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    expect(t.templateKey).toBe('F1_FUNDS_NEXT');
    const parts = t.draftBody!.split('\n\n');
    const withText = (text: string | null) =>
      [parts[0], ...(text === null ? [] : [text]), ...parts.slice(2)].join(
        '\n\n'
      );
    for (const text of ['TODO', '...', '', null, 'tbd', 'Sorry.', '…']) {
      await edit(t.id, withText(text));
      const res = await sendDraft(t.id, actor);
      expect(res.sent, String(text)).toBe(false);
      expect(res.problems.join(), String(text)).toContain(
        'The paragraph about the delay is missing'
      );
    }
    expect(mails.sent).toBe(0);
    await edit(
      t.id,
      withText(
        'This is taking longer than we hoped. We asked the office for the letter today.'
      )
    );
    expect((await sendDraft(t.id, actor)).problems).toEqual([]);
    expect(mails.sent).toBe(1);
  });

  it('no draft goes out with a placeholder', async () => {
    const { id, t } = await edited();
    for (const text of ['TODO: add the news', '...']) {
      await edit(t.id, t.draftBody!.replace('Happy new year!', text));
      const res = await sendDraft(t.id, actor);
      expect(res.problems.join(), text).toContain('still has a placeholder');
    }
    await edit(t.id, t.draftBody!);
    expect((await sendDraft((await open(id))[0].id, actor)).sent).toBe(true);
  });
});

describe('a confirmation (review, should 1)', () => {
  it('stands for the reason that was on screen', async () => {
    const { id, t } = await edited();
    // Clicked for a contact, while the money arrived.
    await funds(id);
    await expect(
      ClientUpdatesService.updateTaskDraft(
        t.id,
        { evidenceChecked: true },
        actor
      )
    ).rejects.toThrow('arrived at the law firm');
    // Clicked for the money, while different amounts made it unclear.
    await decision(id, 4300);
    await expect(
      ClientUpdatesService.updateTaskDraft(
        t.id,
        { evidenceChecked: true, seenOutdated: 'funds' },
        actor
      )
    ).rejects.toThrow('changed in the meantime');
    expect((await open(id))[0].variables).toMatchObject({
      __outdatedKey: 'unclear',
    });
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { evidenceChecked: true, seenOutdated: 'unclear' },
      actor
    );
    expect((await open(id))[0].variables!.__outdated).toBeUndefined();
    const [last] = (await audits(id, 'client_updates_draft_edited')).slice(-1);
    expect(last.details).toMatchObject({ evidenceChecked: true });
    expect((last.details as { confirmed: string }).confirmed).toContain(
      'not settled'
    );
  });
});

describe('good news is told once: the sender says so (recheck, should 1)', () => {
  /** An edited update on a case with the money, with this sentence in it. */
  async function own(sentence: string) {
    const { id, t } = await edited();
    await funds(id);
    const next = formatLongDate(workday(7));
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      {
        draftBody: `Hi Ana,\n\n${sentence} You'll hear from us again by ${next}.`,
        evidenceChecked: true,
        seenOutdated: 'funds',
      },
      actor
    );
    return { id, t };
  }
  const following = async (id: string) => {
    await ClientUpdatesService.runDaily(later(7));
    return (await open(id)).map((x) => x.templateKey);
  };

  it('asks with the wording as a hint, and the answer decides', async () => {
    const { id, t } = await own('The refund of €4,250 has arrived.');
    const asked = await sendDraft(t.id, actor);
    expect(asked).toMatchObject({
      sent: false,
      question: { news: 'funds', suggested: true },
    });
    // An answer about the other news is none.
    expect(
      await sendDraft(t.id, actor, {
        tellsNews: { news: 'decision', told: true },
      })
    ).toMatchObject({ sent: false, question: { news: 'funds' } });
    expect(mails.sent).toBe(0);
    expect(
      await sendDraft(t.id, actor, { tellsNews: { news: 'funds', told: true } })
    ).toMatchObject({ sent: true });
    expect(await following(id)).toEqual(['F1_FUNDS_NEXT']);
  });

  it('not told, whatever the words look like: it is still announced', async () => {
    const { id, t } = await own('The refund has arrived in the system.');
    await sendDraft(t.id, actor, { tellsNews: { news: 'funds', told: false } });
    expect(mails.sent).toBe(1);
    expect(await following(id)).toEqual(['F1_FUNDS']);
  });

  it('"received your refund application" is not suggested as money', async () => {
    const { t } = await own(
      'The pension office has received your refund application.'
    );
    expect(await sendDraft(t.id, actor)).toMatchObject({
      sent: false,
      question: { news: 'funds', suggested: false },
    });
  });

  it('a free message is asked about too, and unchanged templates are not', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    await decision(id);
    const message = {
      subject: 'News',
      body: 'Hi Ana,\n\nYour application was successful.',
    };
    expect(await ClientMessagesService.send(id, actor, message)).toMatchObject({
      sent: false,
      question: { news: 'decision', suggested: true },
    });
    expect((await open(id))[0].templateKey).toBe('F2_DECISION');
    const sent = await ClientMessagesService.send(id, actor, {
      ...message,
      tellsNews: { news: 'decision', told: true },
    });
    expect(sent.sent).toBe(true);
    await ClientUpdatesService.getAdminCase(id);
    const [t] = await open(id);
    expect(t.templateKey).toBe('F2_DECISION_NEXT');
    // Once told, nobody is asked again.
    expect(
      (
        await ClientMessagesService.send(id, actor, {
          ...message,
          subject: 'B',
        })
      ).sent
    ).toBe(true);

    const other = await claim();
    await funds(other);
    await ClientUpdatesService.runDaily();
    const [plain] = await open(other);
    expect((await sendDraft(plain.id, actor)).problems).toEqual([]);
  });
});

it('a confirmation covers only the contacts on the page (recheck, should 3)', async () => {
  const { id, t } = await edited();
  const call = (outcome: string) =>
    ClientUpdatesService.logContact(
      id,
      {
        contactDate: today,
        channel: 'phone',
        type: 'status_enquiry',
        outcome,
      } as Parameters<typeof ClientUpdatesService.logContact>[1],
      actor
    );
  const confirm = (seenContact?: string | null) =>
    ClientUpdatesService.updateTaskDraft(
      t.id,
      { evidenceChecked: true, seenContact },
      actor
    );
  await call('Still being processed');
  const page = await ClientUpdatesService.getAdminCase(id);
  expect(page.newestContact).toBeTruthy();
  await call('They need another paper');
  // The page still has the first one; an old page names none.
  await expect(confirm(page.newestContact)).rejects.toThrow('not on your page');
  await expect(confirm()).rejects.toThrow('changed in the meantime');
  expect((await sendDraft(t.id, actor)).problems.join()).toContain(
    'was logged after this draft'
  );
  await confirm((await ClientUpdatesService.getAdminCase(id)).newestContact);
  expect((await sendDraft(t.id, actor)).problems.join()).not.toContain(
    'was logged after this draft'
  );
});

describe('a true date that is not the plan (recheck, should 4)', () => {
  it('a manager sends it with a reason; nobody else does', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await action(id);
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    const day = formatLongDate(addDays(today, 8));
    await edit(
      t.id,
      t.draftBody!.replace(
        'Hi Ana,',
        `Hi Ana,\n\nWe will phone the office on ${day} about your address.`
      )
    );
    const other = { otherDates: [addDays(today, 5), addDays(today, 8)] };
    expect((await sendDraft(t.id, actor, other)).sent).toBe(false);
    const [marked] = await open(id);
    await ClientUpdatesService.updateTaskDraft(
      t.id,
      { evidenceChecked: true, seenOutdated: marked.variables!.__outdatedKey },
      actor
    );
    const refused = await sendDraft(t.id, actor, other);
    expect(refused.followUp?.reason).toContain(day);
    const { key } = refused.followUp!;
    const reason = 'The call is about the address';

    const colleague = await user(`cm-${claimIds.length}`, 'admin');
    await db
      .insert(staffRoles)
      .values({ userId: colleague.id, role: 'case_manager' });
    const send = (
      who: typeof actor,
      followUpOverride: { key: string; reason: string }
    ) => sendDraft(t.id, who, { ...other, followUpOverride });
    expect((await send(colleague, { key, reason })).problems.join()).toContain(
      'Only a manager'
    );
    expect((await send(actor, { key, reason: ' ' })).problems.join()).toContain(
      'needs a reason'
    );
    // For the difference that was shown, no other.
    expect((await send(actor, { key: 'action:x', reason })).sent).toBe(false);
    expect(mails.sent).toBe(0);
    expect(await audits(id, 'client_updates_follow_up_override')).toEqual([]);

    expect((await send(actor, { key, reason })).problems).toEqual([]);
    expect(mails.sent).toBe(1);
    const log = await audits(id, 'client_updates_follow_up_override');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      userId: actor.id,
      details: { taskId: t.id, reason, difference: refused.followUp!.reason },
    });
  });

  it('an override covers the dates it named, not a second wrong one', async () => {
    const id = await claim();
    await history(id, 'M1', 'M2');
    await action(id);
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    const [a, b] = [8, 11].map((n) => formatLongDate(addDays(today, n)));
    const first = `Hi Ana,\n\nWe will phone the office on ${a} about your address.`;
    const other = { otherDates: [5, 8, 11].map((n) => addDays(today, n)) };
    /** Saves the text, says it was checked, and tries to send it. */
    const refusedWith = async (text: string) => {
      await edit(t.id, t.draftBody!.replace('Hi Ana,', text));
      await sendDraft(t.id, actor, other);
      const [marked] = await open(id);
      await ClientUpdatesService.updateTaskDraft(
        t.id,
        {
          evidenceChecked: true,
          seenOutdated: marked.variables!.__outdatedKey,
        },
        actor
      );
      return (await sendDraft(t.id, actor, other)).followUp!;
    };
    const one = await refusedWith(first);
    expect(one.reason).not.toContain(b);
    const both = await refusedWith(
      `${first}\n\nOur next follow-up is scheduled for ${b}.`
    );
    expect(both.reason).toContain(`${a} and ${b}`);

    const reason = 'Both calls are agreed';
    const send = (key: string) =>
      sendDraft(t.id, actor, { ...other, followUpOverride: { key, reason } });
    const refused = await send(one.key);
    expect(refused.sent).toBe(false);
    expect(refused.problems.join()).toContain(b);
    expect(mails.sent).toBe(0);
    expect(await audits(id, 'client_updates_follow_up_override')).toEqual([]);

    expect((await send(both.key)).problems).toEqual([]);
    expect(mails.sent).toBe(1);
    const log = await audits(id, 'client_updates_follow_up_override');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      details: { reason, difference: both.reason },
    });
  });
});

it('the client account ends the office step once the client knows (review, should 3)', async () => {
  const id = await claim({
    nextOfficeAction: {
      type: 'status_enquiry',
      // The step the engine plans by itself.
      label: nextScheduledOfficeAction(today, today)!.label,
      dueDate: addDays(today, 9),
      owner: 'Team',
      status: 'open',
    },
  });
  const { userId } = await row(id);
  const step = async () =>
    JSON.stringify(await ClientUpdatesService.getAccountCase(userId)).includes(
      formatLongDate(addDays(today, 9))
    );
  await funds(id);
  // Not told yet: nothing in the account hints at the money.
  expect(await step()).toBe(true);
  await ClientUpdatesService.runDaily();
  const [t] = await open(id);
  expect((await sendDraft(t.id, actor)).problems).toEqual([]);
  expect(await step()).toBe(false);
});

describe('drafts from before this release', () => {
  /** As the old engine stored them: without the kind of the last contact. */
  async function old(text: (body: string) => string = (b) => b) {
    const id = await claim();
    await ClientUpdatesService.logContact(
      id,
      {
        contactDate: addDays(today, -3),
        channel: 'phone',
        type: 'status_enquiry',
        outcome: 'Still being processed',
        summaryEn: 'where the application stands',
      } as Parameters<typeof ClientUpdatesService.logContact>[1],
      actor
    );
    await db.delete(clientUpdateTasks).where(eq(clientUpdateTasks.claimId, id));
    await history(id, 'M1', 'M2');
    await ClientUpdatesService.runDaily();
    const [t] = await open(id);
    expect(t.templateKey).toBe('M3_ONWARD');
    const { __lastContactKind: kind, ...variables } = t.variables!;
    expect(kind).toBe('asked');
    const [saved] = await db
      .update(clientUpdateTasks)
      .set({ variables, draftBody: text(t.draftBody!) })
      .where(eq(clientUpdateTasks.id, t.id))
      .returning();
    return { id, t: saved };
  }
  const twice = async () => {
    await ClientUpdatesService.runDaily();
    const after = await db
      .select()
      .from(clientUpdateTasks)
      .where(inArray(clientUpdateTasks.claimId, claimIds))
      .orderBy(clientUpdateTasks.id);
    await ClientUpdatesService.runDaily();
    expect(
      await db
        .select()
        .from(clientUpdateTasks)
        .where(inArray(clientUpdateTasks.claimId, claimIds))
        .orderBy(clientUpdateTasks.id)
    ).toEqual(after);
  };
  const noRefresh = async (run: () => Promise<unknown>) => {
    const spy = vi
      .spyOn(ClientUpdatesService, 'refreshOpenDrafts')
      .mockResolvedValue(0);
    await run();
    spy.mockRestore();
  };

  it('untouched and still true: nothing changes (should 6)', async () => {
    const { id, t } = await old();
    const view = await ClientUpdatesService.getAdminCase(id);
    expect(view.tasks.find((x) => x.id === t.id)!.edited).toBe(false);
    await twice();
    expect(await open(id)).toEqual([t]);
    expect(await audits(id, 'client_updates_draft_refreshed')).toEqual([]);
  });

  it('untouched and no longer true: written again, the old text stays readable', async () => {
    const { id, t } = await old();
    await noRefresh(() => funds(id));
    const due = (await row(id)).nextClientUpdateDue;
    await twice();
    const [now] = await open(id);
    expect(now).toMatchObject({ id: t.id, templateKey: 'F1_FUNDS' });
    expect(historyOf(now.variables)).toEqual([
      expect.objectContaining({
        body: t.draftBody,
        subject: t.draftSubject,
        templateKey: 'M3_ONWARD',
        because: expect.stringContaining('arrived at the law firm'),
      }),
    ]);
    const log = await audits(id, 'client_updates_draft_refreshed');
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({
      what: 'written again',
      because: expect.stringContaining('arrived at the law firm'),
      previousBody: t.draftBody,
    });
    expect((await row(id)).nextClientUpdateDue).toBe(due);
    expect(mails.sent).toBe(0);
  });

  it('untouched, and no text fits: set aside with its text and the reason', async () => {
    const { id, t } = await old();
    await noRefresh(async () => {
      await funds(id);
      await decision(id, 4300);
    });
    await twice();
    expect(await open(id)).toEqual([]);
    const aside = (await drafts(id)).find((x) => x.id === t.id)!;
    expect(aside).toMatchObject({
      status: 'superseded',
      draftBody: t.draftBody,
      draftSubject: t.draftSubject,
    });
    expect(aside.variables!.__supersededBecause).toContain('not settled');
    const log = await audits(id, 'client_updates_draft_refreshed');
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({
      what: 'set aside',
      because: expect.stringContaining('not settled'),
      previousBody: t.draftBody,
    });
  });

  it('a person changed the text: only marked', async () => {
    const { id, t } = await old((b) => `${b}\n\nPS: Greetings.`);
    await noRefresh(() => funds(id));
    await twice();
    const [now] = await open(id);
    expect(now).toMatchObject({ draftBody: t.draftBody });
    expect(now.variables!.__outdated).toBeTruthy();
    const log = await audits(id, 'client_updates_draft_refreshed');
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({ what: 'marked as outdated' });
  });

  it('a person filled in a value and the text is the one of the template: only marked', async () => {
    const { id, t } = await old();
    // The audit entry of the old release.
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'client_updates_draft_edited',
      resource: 'claim',
      resourceId: id,
      details: { taskId: t.id },
    });
    await noRefresh(() => funds(id));
    await twice();
    const [now] = await open(id);
    expect(now).toMatchObject({
      templateKey: 'M3_ONWARD',
      draftBody: t.draftBody,
    });
    expect(now.variables!.__outdated).toBeTruthy();
  });
});

describe('an application that was filed again', () => {
  /** Filed again 28 days ago; everything before that was about the first. */
  async function refiled() {
    const id = await claim({ submissionDate: addDays(today, -28) });
    const old = (days: number) => ({ createdAt: later(-days) });
    await db.insert(clientUpdateTasks).values([
      ...['M1', 'M2', 'M6A', 'R1_ROUTINE', 'F1_FUNDS'].map(
        (templateKey, i) => ({
          claimId: id,
          kind: 'client_update_draft',
          trigger: 'scheduled',
          templateKey,
          assignedTo: 'Team',
          dueDate: today,
          status: 'sent',
          sentAt: later(-200 + i),
          ...old(200 - i),
        })
      ),
      // About a contact of then, and still open.
      {
        claimId: id,
        kind: 'client_update_draft',
        trigger: 'contact',
        templateKey: 'E1',
        assignedTo: 'Team',
        dueDate: today,
        status: 'open',
        draftSubject: 'Your refund application',
        draftBody:
          "We are still waiting for the decision. We haven't received any further correspondence.",
        variables: { __chosenBy: 'staff' },
        ...old(100),
      },
    ]);
    await db.insert(claimWorkflowStates).values({
      claimId: id,
      state: 'processing',
      triggeredBy: 'admin',
      metadata: { type: 'client_message', __tellsNews: 'funds' },
      ...old(90),
    });
    // A letter about the first application.
    const { userId } = await row(id);
    const [doc] = await db
      .insert(documents)
      .values({
        userId: userId!,
        fileName: 'letter.pdf',
        fileType: 'application/pdf',
        fileSize: 10,
        s3Key: `docs/${id}.pdf`,
        status: 'completed',
      })
      .returning();
    await db
      .insert(clientLetters)
      .values({ claimId: id, documentId: doc.id, ...old(60) });
    await db.insert(claimFilings).values([
      {
        claimId: id,
        number: 1,
        filedOn: addDays(today, -300),
        ...recorded(300),
      },
      { claimId: id, number: 2, filedOn: addDays(today, -28), ...recorded(28) },
    ]);
    return id;
  }
  const recorded = (days: number) => ({ recordedAt: later(-days) });
  const scheduled = async (id: string) =>
    (await open(id)).filter((t) => t.trigger === 'scheduled');
  const dropContactDraft = (id: string) =>
    db
      .delete(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, id),
          eq(clientUpdateTasks.trigger, 'contact')
        )
      );

  it('starts again at the first text, in the usual rhythm', async () => {
    const id = await refiled();
    // After M6A it was two weeks; that was the first application.
    expect(await updateLimit(await row(id))).toBeNull();
    await dropContactDraft(id);
    await ClientUpdatesService.runDaily();
    expect((await scheduled(id)).map((t) => t.templateKey)).toEqual(['M1']);
    // Read again, it stays the first one.
    await missed(id);
    await ClientUpdatesService.refreshOpenDrafts(id, { missedCall: true });
    expect((await scheduled(id)).map((t) => t.templateKey)).toEqual([
      'CALL_MISSED',
    ]);
  });

  it('old news is no news about this one; the open contact draft is marked', async () => {
    const id = await refiled();
    await ClientUpdatesService.refreshOpenDrafts(id);
    expect((await open(id))[0].variables!.__outdatedKey).toBeUndefined();
    await funds(id);
    const [contact] = await open(id);
    expect(contact).toMatchObject({ trigger: 'contact', templateKey: 'E1' });
    expect(contact.variables!.__outdatedKey).toBe('funds');
    expect(await untoldNews(await row(id))).toBe('funds');
    await dropContactDraft(id);
    await ClientUpdatesService.runDaily();
    expect((await scheduled(id)).map((t) => t.templateKey)).toEqual([
      'F1_FUNDS',
    ]);
    // Not said, so the account does not drop the step because of it.
    await db
      .update(claimCase)
      .set({
        nextOfficeAction: {
          type: 'status_enquiry',
          label: nextScheduledOfficeAction(today, today)!.label,
          dueDate: addDays(today, 9),
          owner: 'Team',
          status: 'open',
        },
      })
      .where(eq(claimCase.id, id));
    const { userId } = await row(id);
    expect(
      (await ClientUpdatesService.getAccountCase(userId!, id))!
        .whatWeAreDoingNext.action
    ).toBeTruthy();
  });
});
