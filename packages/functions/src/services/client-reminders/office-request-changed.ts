/**
 * After any change of a request (asked, answered, dates, help, more time,
 * closed; called at the end of syncRequestTasks, in the same transaction):
 * the follow-up opens at once when the client has too few days, and closes
 * at once when it is not needed. E-mails are left to the daily job.
 */
import { and, desc, eq, gt } from 'drizzle-orm';
import { followUpDue } from '../../utils/client-reminder-rules';
import { OFFICE_REQUEST_KIND } from '../../utils/client-due-date-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientRequestEvents } from '../../drizzle/schema/client-requests';
import {
  clientReminderItems,
  type ReminderItemRow,
} from '../../drizzle/schema/document-reminders';
import { onHold } from '../identity-window';
import { OpsSettingsService } from '../ops-settings';
import type { Executor } from '../staff-tasks/store';
import { evidenceKind } from './evidence';
import { syncReminderTasks } from './follow-up';
import { saveItem, stateOf } from './items';
import { isStopped, objectionPending } from './stops';
import {
  officeItems,
  officeRequestKind,
  syncOfficeTasks,
  type OfficeItem,
} from './office-requests';

/** Staff changed a date after the follow-up began. */
async function movedSince(
  tx: Executor,
  requestId: string,
  since: Date
): Promise<boolean> {
  const [event] = await tx
    .select({ id: clientRequestEvents.id })
    .from(clientRequestEvents)
    .where(
      and(
        eq(clientRequestEvents.requestId, requestId),
        eq(clientRequestEvents.action, 'dates_changed'),
        gt(clientRequestEvents.createdAt, since)
      )
    )
    .orderBy(desc(clientRequestEvents.createdAt))
    .limit(1);
  return !!event;
}

async function refresh(
  tx: Executor,
  owed: OfficeItem,
  rows: ReminderItemRow[],
  opts: { startsOn: string; held: boolean; now: Date }
): Promise<void> {
  const today = berlinDay(opts.now);
  const of = (kind: string) =>
    rows.find((r) => r.kind === kind && r.subjectKey === owed.subjectKey);
  const before = of(OFFICE_REQUEST_KIND) ?? null;
  const row = await saveItem(tx, officeRequestKind, {
    owed,
    row: before,
    sent: [],
  });
  const patch: Partial<ReminderItemRow> = {};
  // A pause set while it was in the sequence before filing goes on.
  const pausedUntil = of(evidenceKind.key)?.pausedUntil;
  if (!before && pausedUntil && pausedUntil > today)
    patch.pausedUntil = pausedUntil;
  // Another date: the reminder for it follows, and the task after it, which
  // is today when it is too near.
  if (
    row.followUpAt &&
    owed.plan.followUpOn! >= today &&
    (await movedSince(tx, owed.requestId, row.followUpAt))
  )
    Object.assign(patch, {
      followUpAt: null,
      followUpDoneAt: null,
      followUpDoneBy: null,
      followUpNote: null,
      followUpAgainOn: null,
    });
  const state = stateOf({ owed, row: { ...row, ...patch }, sent: [] });
  if (
    !opts.held &&
    !owed.helpTaskOpen &&
    followUpDue(owed.plan, state, opts.startsOn, today)
  )
    patch.followUpAt = opts.now;
  if (Object.keys(patch).length)
    await tx
      .update(clientReminderItems)
      .set({ ...patch, updatedAt: opts.now })
      .where(eq(clientReminderItems.id, row.id));
}

export async function officeRequestsChanged(
  tx: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string },
  now = new Date()
): Promise<void> {
  const rules = await OpsSettingsService.dueDateReminders(tx);
  const { startsOn } = rules;
  const items =
    startsOn && !(await isStopped(tx, claimId))
      ? await officeItems(tx, rules, now, claimId)
      : [];
  const rows: ReminderItemRow[] = await tx
    .select()
    .from(clientReminderItems)
    .where(eq(clientReminderItems.claimId, claimId));
  if (startsOn && items.length) {
    const [claim] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    const held =
      (await onHold(claim, berlinDay(now), tx)) ||
      (await objectionPending(claimId, tx));
    for (const owed of items)
      await refresh(tx, owed, rows, { startsOn, held, now });
  }
  // It may have left the sequence before filing just now.
  if (rows.some((r) => r.kind === evidenceKind.key && r.followUpAt))
    await syncReminderTasks(tx, claimId, { ...by, now });
  else await syncOfficeTasks(tx, claimId, { ...by, now });
}
