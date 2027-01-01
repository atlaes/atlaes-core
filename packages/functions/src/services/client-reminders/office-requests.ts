/**
 * Requests with a date: what the pension office wants, and anything staff
 * ask for once the claim is filed (to-do 85). Dates and plan:
 * utils/client-due-date-rules.ts. One staff task per request.
 *
 * Exactly the open requests the other sequences leave out, except
 * corrections of the ATLAES check. A request that was here once stays here,
 * also when its office deadline is taken away (./evidence.ts).
 *
 * The certificate has its own e-mails before filing (./a1002.ts), but its
 * office deadline is watched here like any other: `watchOnly`, a staff task
 * and never an e-mail, whether that sequence is on or off.
 */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  isQuiet,
  MAX_MESSAGES,
  type ReminderPlan,
} from '../../utils/client-reminder-rules';
import {
  againOnFor,
  clientDateOf,
  dueDatePlan,
  MAX_PER_DATE,
  OFFICE_REQUEST_KIND,
  officeCheckOn,
  pauseUntil,
  type DueDateRules,
} from '../../utils/client-due-date-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientReminderStops } from '../../drizzle/schema/client-reminders';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import {
  clientReminderItems,
  clientReminderMessageItems,
  clientReminderMessages,
  type ReminderItemRow,
} from '../../drizzle/schema/document-reminders';
import { endedState } from '../claim-ended';
import { latestClientDates } from '../client-requests/office-date';
import { clientDateTooLate } from '../client-requests/rules';
import { pageUrl } from '../client-mails/gpr-mail';
import { formatLongDate } from '../client-updates/schedule';
import { OpsSettingsService } from '../ops-settings';
import { missingPapersOf } from '../orders';
import type { IsoDate } from '../payout-flow/deadlines';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { A1002_ROLE } from './a1002';
import { evidenceKind, evidenceRequests, labelOf, subjectOf } from './evidence';
import type { TaskChange } from './follow-up';
import {
  OFFICE_REQUEST_COPY_VERSION,
  officeRequestMail,
} from './office-request-copy';
import { isStopped, notFiled } from './stops';
import { mayBeReminded } from './request-kinds';
import type { OwedItem, ReminderKind } from './types';

export interface OfficeItem extends OwedItem {
  requestId: string;
  plan: ReminderPlan;
}
export type OfficeRules = DueDateRules & { startsOn: IsoDate | null };

type Row = ClientRequestRow & {
  userId: string | null;
  /** Only the office's deadline counts here; others write to the client. */
  watchOnly: boolean;
};

/**
 * The certificate has its own sequence until it is there or the claim is
 * filed, also on days when that one rests (the order waits for its day, a
 * reported change is checked).
 */
async function certificateMissing(
  exec: Executor,
  claimId: string
): Promise<boolean> {
  const [claim] = await exec
    .select({ id: claimsTable.id, orderFlow: claimsTable.orderFlow })
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.id, claimId),
        inArray(claimsTable.status, ['submitted', 'processing']),
        notFiled
      )
    )
    .limit(1);
  return !!claim && (await missingPapersOf(claim, exec)).includes(A1002_ROLE);
}

type Skip = (claimId: string, error: unknown) => void;

/** Open requests of this sequence, of one claim or of all. */
export async function officeRequests(
  exec: Executor,
  claimId?: string,
  /** Told of a claim that cannot be read; without it that throws. */
  skip?: Skip
): Promise<Row[]> {
  const rows: { request: ClientRequestRow; userId: string | null }[] =
    await exec
      .select({ request: clientRequests, userId: claimsTable.userId })
      .from(clientRequests)
      .innerJoin(claimsTable, eq(claimsTable.id, clientRequests.claimId))
      .where(
        and(
          claimId ? eq(clientRequests.claimId, claimId) : undefined,
          inArray(clientRequests.kind, ['evidence', 'drv_request']),
          eq(clientRequests.state, 'open'),
          eq(claimsTable.caseType, 'drv_refund'),
          sql`coalesce(${claimsTable.status}, 'draft') <> 'draft'`,
          sql`${endedState} is null`
        )
      )
      .orderBy(asc(clientRequests.createdAt));
  if (!rows.length) return [];
  const before = new Set(
    (await evidenceRequests(exec, claimId)).map((r) => r.id)
  );
  const deadlines = await latestClientDates(
    exec,
    rows.map((r) => r.request)
  );
  const mine: Row[] = [];
  for (const { request, userId } of rows) {
    if (before.has(request.id)) continue;
    try {
      const officeDeadline = deadlines.get(request.id) ?? null;
      const watchOnly =
        request.documentRole === A1002_ROLE &&
        (await certificateMissing(exec, request.claimId));
      if (watchOnly && !officeDeadline) continue;
      mine.push({ ...request, officeDeadline, userId, watchOnly });
    } catch (error) {
      if (!skip) throw error;
      skip(request.claimId, error);
    }
  }
  return mine;
}

interface Asked {
  /** When this round was asked. */
  at: (r: Row) => Date;
  /** When staff last moved the client's date after `since`, in this round. */
  movedAfter: (r: Row, since: Date) => Date | null;
}

async function askedOf(exec: Executor, rows: Row[]): Promise<Asked> {
  const events: {
    requestId: string;
    round: number;
    action: string;
    details: Record<string, unknown> | null;
    at: Date;
  }[] = await exec
    .select({
      requestId: clientRequestEvents.requestId,
      round: clientRequestEvents.round,
      action: clientRequestEvents.action,
      details: clientRequestEvents.details,
      at: clientRequestEvents.createdAt,
    })
    .from(clientRequestEvents)
    .where(
      and(
        inArray(
          clientRequestEvents.requestId,
          rows.map((r) => r.id)
        ),
        inArray(clientRequestEvents.action, [
          'opened',
          'reopened',
          'dates_changed',
        ])
      )
    )
    .orderBy(asc(clientRequestEvents.createdAt));
  const of = (r: Row) =>
    events.filter((e) => e.requestId === r.id && e.round === r.round);
  return {
    at: (r) =>
      of(r).find((e) => e.action !== 'dates_changed')?.at ?? r.createdAt,
    movedAfter: (r, since) =>
      of(r)
        .filter(
          (e) =>
            e.action === 'dates_changed' &&
            e.details?.dueDate !== undefined &&
            e.at >= since
        )
        .at(-1)?.at ?? null,
  };
}

/**
 * When each request reached the client; missing: nobody wrote to them
 * about this round, so no reminder either, only the staff task.
 */
async function reachedAt(
  exec: Executor,
  rows: Row[],
  asked: Asked
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  for (const r of rows)
    if (r.emailedRound >= r.round) out.set(r.id, asked.at(r));
  // The first e-mail about a contact with the office is a draft staff send.
  const drafts = rows.filter(
    (r) => !out.has(r.id) && r.round === 1 && r.contactLogId
  );
  if (!drafts.length) return out;
  const sends: { contactLogId: string | null; sentAt: Date | null }[] =
    await exec
      .select({
        contactLogId: clientUpdateTasks.contactLogId,
        sentAt: clientUpdateTasks.sentAt,
      })
      .from(clientUpdateTasks)
      .where(
        and(
          inArray(
            clientUpdateTasks.contactLogId,
            drafts.map((r) => r.contactLogId!)
          ),
          eq(clientUpdateTasks.status, 'sent'),
          isNotNull(clientUpdateTasks.sentAt)
        )
      )
      .orderBy(asc(clientUpdateTasks.sentAt));
  for (const r of drafts) {
    const send = sends.find((s) => s.contactLogId === r.contactLogId);
    if (send?.sentAt) out.set(r.id, send.sentAt);
  }
  return out;
}

/** Subject keys an e-mail of the sequence before filing went out for. */
async function remindedBefore(
  exec: Executor,
  rows: Row[]
): Promise<Set<string>> {
  const found: { key: string }[] = await exec
    .selectDistinct({ key: clientReminderItems.subjectKey })
    .from(clientReminderItems)
    .innerJoin(
      clientReminderMessageItems,
      eq(clientReminderMessageItems.itemId, clientReminderItems.id)
    )
    .where(
      and(
        eq(clientReminderItems.kind, evidenceKind.key),
        inArray(
          clientReminderItems.requestId,
          rows.map((r) => r.id)
        )
      )
    );
  return new Set(found.map((r) => r.key));
}

/** Per request: the days of the e-mails of this sequence that named it. */
async function mailDays(
  exec: Executor,
  rows: Row[]
): Promise<Map<string, IsoDate[]>> {
  const found: { key: string; id: string; on: IsoDate }[] = await exec
    .selectDistinct({
      key: clientReminderItems.subjectKey,
      id: clientReminderMessages.id,
      on: clientReminderMessages.sentOn,
    })
    .from(clientReminderItems)
    .innerJoin(
      clientReminderMessageItems,
      eq(clientReminderMessageItems.itemId, clientReminderItems.id)
    )
    .innerJoin(
      clientReminderMessages,
      eq(clientReminderMessages.id, clientReminderMessageItems.messageId)
    )
    .where(
      and(
        eq(clientReminderItems.kind, OFFICE_REQUEST_KIND),
        inArray(
          clientReminderItems.requestId,
          rows.map((r) => r.id)
        )
      )
    );
  const out = new Map<string, IsoDate[]>();
  for (const f of found) out.set(f.key, [...(out.get(f.key) ?? []), f.on]);
  return out;
}

/** Clients who used the stop link of our reminders. */
async function stopped(exec: Executor, rows: Row[]): Promise<Set<string>> {
  const ids = [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
  if (!ids.length) return new Set();
  const found: { userId: string }[] = await exec
    .select({ userId: clientReminderStops.userId })
    .from(clientReminderStops)
    .where(
      and(
        inArray(clientReminderStops.userId, ids),
        isNotNull(clientReminderStops.stoppedAt)
      )
    );
  return new Set(found.map((r) => r.userId));
}

export async function officeItems(
  exec: Executor,
  rules: OfficeRules,
  now: Date,
  claimId?: string,
  skip?: Skip
): Promise<OfficeItem[]> {
  const rows = await officeRequests(exec, claimId, skip);
  if (!rows.length) return [];
  const asked = await askedOf(exec, rows);
  const reached = await reachedAt(exec, rows, asked);
  const mails = await mailDays(exec, rows);
  const before = await remindedBefore(exec, rows);
  const stops = await stopped(exec, rows);
  const today = berlinDay(now);
  return rows.map((r) => {
    const reachedTime = reached.get(r.id);
    const dayZero = berlinDay(reachedTime ?? asked.at(r));
    // Before the client had a date there was nothing to move.
    const moved = reachedTime ? asked.movedAfter(r, reachedTime) : null;
    const movedOn = moved && berlinDay(moved);
    const mailsBefore = movedOn
      ? (mails.get(subjectOf(r)) ?? []).filter((d) => d <= movedOn).length
      : 0;
    const dueDate = clientDateOf(r);
    const planned = dueDatePlan(
      {
        dayZero,
        dueDate,
        officeDeadline: r.officeDeadline,
        movedOn,
        remindedBeforeMove: mailsBefore > 0,
      },
      rules,
      rules.startsOn
    );
    const checkOn = r.officeDeadline && officeCheckOn(r.officeDeadline, rules);
    const plan: ReminderPlan =
      r.watchOnly && checkOn
        ? { steps: [], followUpOn: checkOn > dayZero ? checkOn : dayZero }
        : planned;
    return {
      claimId: r.claimId,
      subjectKey: subjectOf(r),
      requestId: r.id,
      dayZero,
      label: labelOf(r),
      guidance: r.reopenReason,
      // Nor in an e-mail about another request once staff have it, or while
      // the client waits for our help.
      mailable:
        mayBeReminded(r) &&
        !r.helpAskedAt &&
        !!reachedTime &&
        !before.has(subjectOf(r)) &&
        !stops.has(r.userId ?? '') &&
        plan.steps.length > 0 &&
        today < plan.followUpOn! &&
        // A date that has passed is never named, nor one that is too late
        // for the office by now: staff set a new one first.
        !!dueDate &&
        today <= dueDate &&
        !clientDateTooLate(r),
      expectedDate: r.expectedDate,
      // "I need more time" has a task of its own for that day, and so has a
      // date the office's deadline has overtaken (staff-tasks).
      helpTaskOpen: !!r.helpAskedAt || !!r.expectedDate || clientDateTooLate(r),
      dueDate,
      // One more for a moved date, within the limit of the engine.
      maxMessages: Math.min(
        MAX_MESSAGES,
        Math.max(MAX_PER_DATE, movedOn ? mailsBefore + 1 : 0)
      ),
      pauseEnds: (day: IsoDate) =>
        pauseUntil(day, r.officeDeadline, rules, today),
      againEnds: (day: IsoDate, chosenOn: IsoDate) =>
        againOnFor(day, r.officeDeadline, rules, chosenOn),
      hardDeadline:
        r.officeDeadline && r.officeDeadline >= today ? r.officeDeadline : null,
      plan,
    };
  });
}

const TASK_TITLE = 'Follow up: the client has not answered a request';
const NOT_SENT_TITLE = 'The e-mail to the client has not been sent';

export const dueDateKey = (requestId: string) => `client_due_date:${requestId}`;

/** What staff need to know before they write or call. */
async function detailOf(
  tx: Executor,
  r: Row,
  item: ReminderItemRow
): Promise<string> {
  const mails: { on: IsoDate }[] = await tx
    .selectDistinct({ on: clientReminderMessages.sentOn })
    .from(clientReminderMessages)
    .innerJoin(
      clientReminderMessageItems,
      eq(clientReminderMessageItems.messageId, clientReminderMessages.id)
    )
    .where(eq(clientReminderMessageItems.itemId, item.id))
    .orderBy(clientReminderMessages.sentOn);
  const date = clientDateOf(r);
  return [
    `Still missing: ${labelOf(r)}, asked for on ${formatLongDate(item.dayZero)}.`,
    date
      ? `The client’s date: ${formatLongDate(date)}.`
      : 'No date was given to the client.',
    r.officeDeadline
      ? `Office deadline: ${formatLongDate(r.officeDeadline)}.`
      : null,
    r.watchOnly
      ? 'E-mails about the certificate are under “Document reminders” on the claim.'
      : mails.length
        ? `Reminders sent: ${mails.map((m) => formatLongDate(m.on)).join(', ')}.`
        : 'No reminder e-mail was sent.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** One follow-up task per request, open while nobody else is on it. */
export async function syncOfficeTasks(
  tx: Executor,
  claimId: string,
  by: TaskChange
): Promise<void> {
  const today = berlinDay(by.now ?? new Date());
  const items: ReminderItemRow[] = await tx
    .select()
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.claimId, claimId),
        eq(clientReminderItems.kind, OFFICE_REQUEST_KIND)
      )
    );
  if (!items.length) return;
  const stopped = await isStopped(tx, claimId);
  const requests = stopped ? [] : await officeRequests(tx, claimId);
  const rules = await OpsSettingsService.dueDateReminders(tx);
  const reached = requests.length
    ? await reachedAt(tx, requests, await askedOf(tx, requests))
    : new Map<string, Date>();
  const open = new Set<string>();
  for (const r of requests) {
    const item = items.find((i) => i.subjectKey === subjectOf(r));
    if (!item?.followUpAt || item.followUpDoneAt) continue;
    const pausedUntil =
      item.pausedUntil &&
      pauseUntil(item.pausedUntil, r.officeDeadline, rules, today);
    if (isQuiet({ expectedDate: null, pausedUntil }, today)) continue;
    // Overtaken by the office's deadline: over for good, or it would count
    // again once that deadline has passed.
    if (item.pausedUntil && item.pausedUntil > today)
      await tx
        .update(clientReminderItems)
        .set({ pausedUntil: null, updatedAt: by.now ?? new Date() })
        .where(eq(clientReminderItems.id, item.id));
    // "I need help", "I need more time" and a client's date after the
    // office's deadline have their own tasks.
    if (r.helpAskedAt || r.expectedDate || clientDateTooLate(r)) continue;
    open.add(r.id);
    await openForSource(tx, {
      type: 'client_request',
      dedupeKey: dueDateKey(r.id),
      source: { type: 'client_request', id: r.id },
      claimId,
      // Nobody can say the client did not answer what was never sent.
      title: reached.has(r.id) ? TASK_TITLE : NOT_SENT_TITLE,
      detail: await detailOf(tx, r, item),
      hardDeadline: r.officeDeadline,
      notAfterDeadline: true,
      receivedAt: item.followUpAt,
      rule: 'client_due_date',
      reopenReason: by.reason,
    });
  }
  await closeForSource(
    tx,
    {
      dedupeKeys: [...new Set(items.map((i) => i.requestId))].flatMap((id) =>
        id && !open.has(id) ? [dueDateKey(id)] : []
      ),
    },
    by,
    stopped ? 'cancelled' : 'done'
  );
}

export const officeRequestKind: ReminderKind = {
  key: OFFICE_REQUEST_KIND,
  label: 'Requests with a date',
  taskTitle: TASK_TITLE,
  onlyMailOfDay: true,
  copyVersion: OFFICE_REQUEST_COPY_VERSION,
  // Less than the three days between two e-mails about one request.
  coversDays: 2,

  async config() {
    const { startsOn } = await OpsSettingsService.dueDateReminders(db);
    return { startsOn, plan: (item) => (item as OfficeItem).plan };
  },

  collect: async (now, claimId, skip) => {
    const rules = await OpsSettingsService.dueDateReminders(db);
    return whenTableExists(
      () => officeItems(db, rules, now, claimId, skip),
      []
    );
  },

  owed: async (exec, claimId) =>
    (await officeRequests(exec, claimId)).map(subjectOf),

  syncTasks: syncOfficeTasks,

  async mail({ claim, stepKey, items }) {
    return {
      variant: stepKey,
      mail: officeRequestMail(stepKey, {
        firstName: claim.firstName,
        items: items.map((i) => ({ ...i, dueDate: i.dueDate! })),
        // Signed out, they sign in first.
        url: pageUrl(
          items.length === 1
            ? `/account/tasks/${items[0].requestId}`
            : '/account/open-items'
        ),
      }),
    };
  },
};
