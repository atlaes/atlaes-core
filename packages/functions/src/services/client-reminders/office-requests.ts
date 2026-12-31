/**
 * Requests with a date: what the pension office wants, and anything staff
 * ask for once the claim is filed (to-do 85). Dates and plan:
 * utils/client-due-date-rules.ts. One staff task per request.
 *
 * Exactly the open requests the other sequences leave out, except
 * corrections of the ATLAES check. A request that was here once stays here,
 * also when its office deadline is taken away (./evidence.ts).
 */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { isQuiet, type ReminderPlan } from '../../utils/client-reminder-rules';
import {
  clientDateOf,
  dueDatePlan,
  OFFICE_REQUEST_KIND,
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
import type { OwedItem, ReminderKind } from './types';

export interface OfficeItem extends OwedItem {
  requestId: string;
  plan: ReminderPlan;
}
export type OfficeRules = DueDateRules & { startsOn: IsoDate | null };

type Row = ClientRequestRow & { userId: string | null };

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
  const mine: Row[] = [];
  for (const { request, userId } of rows) {
    if (before.has(request.id)) continue;
    try {
      if (
        request.documentRole === A1002_ROLE &&
        (await certificateMissing(exec, request.claimId))
      )
        continue;
      mine.push({ ...request, userId });
    } catch (error) {
      if (!skip) throw error;
      skip(request.claimId, error);
    }
  }
  return mine;
}

/**
 * The day each request reached the client; missing: nobody wrote to them
 * about this round, so no reminder either, only the staff task.
 */
async function reachedOn(
  exec: Executor,
  rows: Row[],
  askedOn: (r: Row) => IsoDate
): Promise<Map<string, IsoDate>> {
  const out = new Map<string, IsoDate>();
  for (const r of rows)
    if (r.emailedRound >= r.round) out.set(r.id, askedOn(r));
  // The first e-mail about a contact with the office is a draft staff send.
  const drafts = rows.filter(
    (r) => !out.has(r.id) && r.round === 1 && r.contactLogId
  );
  if (!drafts.length) return out;
  const sends: { contactLogId: string; sentAt: Date }[] = await exec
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
    if (send) out.set(r.id, berlinDay(send.sentAt));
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
  const asked: { requestId: string; round: number; at: Date }[] = await exec
    .select({
      requestId: clientRequestEvents.requestId,
      round: clientRequestEvents.round,
      at: clientRequestEvents.createdAt,
    })
    .from(clientRequestEvents)
    .where(
      and(
        inArray(
          clientRequestEvents.requestId,
          rows.map((r) => r.id)
        ),
        inArray(clientRequestEvents.action, ['opened', 'reopened'])
      )
    );
  const askedOn = (r: Row) =>
    berlinDay(
      asked.find((e) => e.requestId === r.id && e.round === r.round)?.at ??
        r.createdAt
    );
  const reached = await reachedOn(exec, rows, askedOn);
  const before = await remindedBefore(exec, rows);
  const stops = await stopped(exec, rows);
  const today = berlinDay(now);
  return rows.map((r) => {
    const dayZero = reached.get(r.id) ?? askedOn(r);
    const plan = dueDatePlan(
      { dayZero, dueDate: r.dueDate, officeDeadline: r.officeDeadline },
      rules,
      rules.startsOn
    );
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
        !r.helpAskedAt &&
        reached.has(r.id) &&
        !before.has(subjectOf(r)) &&
        !stops.has(r.userId ?? '') &&
        plan.steps.length > 0 &&
        today < plan.followUpOn!,
      expectedDate: r.expectedDate,
      // "I need more time" has a task of its own for that day.
      helpTaskOpen: !!r.helpAskedAt || !!r.expectedDate,
      dueDate: clientDateOf(r),
      plan,
    };
  });
}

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
    mails.length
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
  const open = new Set<string>();
  for (const r of requests) {
    const item = items.find((i) => i.subjectKey === subjectOf(r));
    if (!item?.followUpAt || item.followUpDoneAt) continue;
    if (isQuiet({ expectedDate: null, pausedUntil: item.pausedUntil }, today))
      continue;
    // "I need help" and "I need more time" have their own tasks.
    if (r.helpAskedAt || r.expectedDate) continue;
    open.add(r.id);
    await openForSource(tx, {
      type: 'client_request',
      dedupeKey: dueDateKey(r.id),
      source: { type: 'client_request', id: r.id },
      claimId,
      title: 'Follow up: the client has not answered a request',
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
  taskTitle: 'Follow up: the client has not answered a request',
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
