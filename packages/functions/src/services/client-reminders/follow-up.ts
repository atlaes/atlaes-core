/**
 * The staff task of a sequence: one per claim and sequence, open while
 * staff have to follow up or the client asked for help with it, and
 * something is still owed.
 */
import { and, eq, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientReminderItems,
  clientReminderMessages,
  type ReminderItemRow,
} from '../../drizzle/schema/document-reminders';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { isQuiet, quietUntil } from '../../utils/client-reminder-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { formatLongDate } from '../client-updates/schedule';
import type { IsoDate } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { REMINDER_KINDS } from './kinds';
import { isStopped } from './stops';
import type { ReminderKind } from './types';

export const taskKeyOf = (kind: string, claimId: string) =>
  `client_reminder:${kind}:${claimId}`;

export interface TaskChange {
  actorId: string | null;
  reason: string;
  now?: Date;
}

/** To follow up now: not while the client or staff gave a later day. */
const followsUp = (r: ReminderItemRow, today: IsoDate) =>
  !!r.followUpAt && !r.followUpDoneAt && !isQuiet(r, today);

/** Since when: a task that waited for a day counts from that day. */
function sinceOf(r: ReminderItemRow, today: IsoDate): Date[] {
  if (!followsUp(r, today)) return r.helpAskedAt ? [r.helpAskedAt] : [];
  const quiet = quietUntil(r);
  return [
    r.followUpAt!,
    ...(quiet ? [new Date(`${quiet}T10:00:00Z`)] : []),
    ...(r.helpAskedAt ? [r.helpAskedAt] : []),
  ];
}

const day = (at: Date) => formatLongDate(berlinDay(at));

/** What staff need to know before they write or call. */
async function detailOf(
  tx: Executor,
  kind: ReminderKind,
  claimId: string,
  items: ReminderItemRow[]
): Promise<string> {
  const [claim] = await tx
    .select({
      placedAt: refundOrders.placedAt,
      lastActivityAt: claimsTable.lastCustomerActivityAt,
    })
    .from(claimsTable)
    .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  const mails: { on: string }[] = await tx
    .select({ on: clientReminderMessages.sentOn })
    .from(clientReminderMessages)
    .where(
      and(
        eq(clientReminderMessages.claimId, claimId),
        eq(clientReminderMessages.kind, kind.key)
      )
    )
    .orderBy(clientReminderMessages.sentOn);
  return [
    items.some((i) => i.helpAskedAt) ? 'The client asked for help.' : null,
    `Still missing: ${items
      .map((i) => `${i.label} (since ${formatLongDate(i.dayZero)})`)
      .join(', ')}.`,
    claim?.placedAt ? `Ordered on ${day(claim.placedAt)}.` : null,
    claim?.lastActivityAt
      ? `Last activity of the client: ${day(claim.lastActivityAt)}.`
      : null,
    mails.length
      ? `Reminders sent: ${mails.map((m) => formatLongDate(m.on)).join(', ')}.`
      : 'No reminder e-mail was sent.',
  ]
    .filter(Boolean)
    .join(' ');
}

async function syncKind(
  tx: Executor,
  kind: ReminderKind,
  claimId: string,
  by: TaskChange
): Promise<void> {
  const today = berlinDay(by.now ?? new Date());
  const rows: ReminderItemRow[] = (
    await tx
      .select()
      .from(clientReminderItems)
      .where(
        and(
          eq(clientReminderItems.claimId, claimId),
          eq(clientReminderItems.kind, kind.key),
          sql`(${clientReminderItems.helpAskedAt} is not null or ${clientReminderItems.followUpAt} is not null)`
        )
      )
  ).filter((r: ReminderItemRow) => !!r.helpAskedAt || followsUp(r, today));
  const stopped = rows.length > 0 && (await isStopped(tx, claimId));
  const owed =
    rows.length && !stopped ? await kind.owed(tx, claimId, by.now) : [];
  const open = rows.filter((r) => owed.includes(r.subjectKey));
  const dedupeKey = taskKeyOf(kind.key, claimId);
  if (!open.length) {
    await closeForSource(
      tx,
      { dedupeKeys: [dedupeKey] },
      by,
      stopped ? 'cancelled' : 'done'
    );
    return;
  }
  const since = open
    .flatMap((r) => sinceOf(r, today))
    .sort((a, b) => a.getTime() - b.getTime());
  await openForSource(tx, {
    type: 'document_follow_up',
    dedupeKey,
    source: { type: 'client_reminder', id: claimId },
    claimId,
    title: kind.taskTitle,
    detail: await detailOf(tx, kind, claimId, open),
    // A task opened again counts from the newest reason.
    receivedAt: since[since.length - 1],
    rule: 'document_follow_up',
    actorId: null,
    reopenReason: by.reason,
  });
}

/** Opens and closes the tasks of a claim so that they match its items. */
export function syncReminderTasks(
  exec: Executor,
  claimId: string,
  by: TaskChange
): Promise<void> {
  return guarded(exec, 'document reminders', { claimId }, async (tx) => {
    for (const kind of REMINDER_KINDS)
      await (kind.syncTasks
        ? kind.syncTasks(tx, claimId, by)
        : syncKind(tx, kind, claimId, by));
  });
}
