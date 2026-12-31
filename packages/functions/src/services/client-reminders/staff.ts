/**
 * The card "Document reminders" on the claim page: what the client still
 * owes, what was sent, what comes next; pause, help settled, followed up.
 */
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  documentStatus,
  isQuiet,
  nextUp,
  type DocumentStatus,
  type FormEvidence,
  type NextUp,
} from '../../utils/client-reminder-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientReminderItems,
  clientReminderMessages,
  type ReminderItemRow,
  type ReminderMessageRow,
} from '../../drizzle/schema/document-reminders';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { auditLogs } from '../../drizzle/schema/shared';
import { isRealDate } from '../client-requests/rules';
import { clientA1002DataOf } from '../drv-pack/client-a1002';
import { onHold } from '../identity-window';
import { identityStepState, invitationAddress } from '../identity-window/state';
import { addDaysIso, type IsoDate } from '../payout-flow/deadlines';
import { ClientReminderError } from './client';
import { a1002Evidence } from './deliveries';
import { syncReminderTasks } from './follow-up';
import { againOnOf, currentOf, itemsOf, saveItem, stateOf } from './items';
import { kindOf, REMINDER_KINDS } from './kinds';
import { objectionPending } from './stops';
import type { OwedItem } from './types';

/** A pause or a new date always has an end, so no case is forgotten. */
export const PAUSE_MAX_DAYS = 180;

export interface ReminderItemView {
  kind: string;
  subjectKey: string;
  label: string;
  dayZero: IsoDate;
  ageDays: number;
  expectedDate: IsoDate | null;
  pausedUntil: IsoDate | null;
  helpAskedAt: string | null;
  helpMessage: string | null;
  followUp: {
    openedAt: string;
    doneAt: string | null;
    note: string | null;
    againOn: IsoDate | null;
  } | null;
  /** False: the client answers in writing; no e-mail, only the task. */
  mailable: boolean;
  /** Null: nothing more by itself. */
  next: NextUp;
}

export interface RemindersView {
  status: DocumentStatus[];
  sequences: {
    kind: string;
    label: string;
    /** Null: switched off. */
    startsOn: IsoDate | null;
    items: ReminderItemView[];
    messages: {
      sentOn: IsoDate;
      variant: string;
      /** False: no answer from the mail service. */
      confirmed: boolean;
    }[];
  }[];
  /** The claim or the contact is on hold, or an objection is pending. */
  onHold: boolean;
  /** Privacy request: no e-mail, the task still opens. */
  noEmail: boolean;
  orderedAt: string | null;
  lastActivityAt: string | null;
  /** Null: the A1002 is not open. */
  formDownload: FormEvidence | null;
}

const dayCount = (from: IsoDate, to: IsoDate) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export async function remindersView(
  claimId: string,
  now = new Date()
): Promise<RemindersView> {
  const [found] = await db
    .select({ claim: claimsTable, placedAt: refundOrders.placedAt })
    .from(claimsTable)
    .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!found || found.claim.caseType !== 'drv_refund')
    throw new ClientReminderError('Claim not found', 404);
  const { claim } = found;
  const today = berlinDay(now);
  const messages: ReminderMessageRow[] = await db
    .select()
    .from(clientReminderMessages)
    .where(eq(clientReminderMessages.claimId, claimId))
    .orderBy(desc(clientReminderMessages.sentOn));
  const sequences: RemindersView['sequences'] = [];
  for (const kind of REMINDER_KINDS) {
    const config = await kind.config();
    const items = await itemsOf(kind, claimId, now);
    sequences.push({
      kind: kind.key,
      label: kind.label,
      startsOn: config.startsOn,
      items: items.map((item): ReminderItemView => {
        const { owed, row } = item;
        const state = stateOf(item);
        const plan = config.plan(owed);
        const kept = currentOf(row, owed);
        return {
          kind: kind.key,
          subjectKey: owed.subjectKey,
          label: owed.label,
          dayZero: owed.dayZero,
          ageDays: dayCount(owed.dayZero, today),
          expectedDate: state.expectedDate,
          pausedUntil: isQuiet({ ...state, expectedDate: null }, today)
            ? state.pausedUntil
            : null,
          helpAskedAt: row?.helpAskedAt?.toISOString() ?? null,
          helpMessage: row?.helpMessage ?? null,
          followUp: kept?.followUpAt
            ? {
                openedAt: kept.followUpAt.toISOString(),
                doneAt: kept.followUpDoneAt?.toISOString() ?? null,
                note: kept.followUpNote,
                againOn: againOnOf(owed, kept),
              }
            : null,
          mailable: owed.mailable,
          next: nextUp(
            owed.mailable ? plan : { ...plan, steps: [] },
            state,
            config.startsOn,
            today
          ),
        };
      }),
      messages: messages
        .filter((m) => m.kind === kind.key)
        .map((m) => ({
          sentOn: m.sentOn,
          variant: m.variant,
          confirmed: !!m.sentAt,
        })),
    });
  }
  const owes = (key: string) =>
    !!sequences.find((s) => s.kind === key)?.items.length;
  const step = await identityStepState(claim, now);
  return {
    status: documentStatus({
      waiting: step?.phase === 'waiting',
      identity: owes('a1002'),
      documents: owes('evidence'),
    }),
    sequences,
    onHold: (await onHold(claim, today)) || (await objectionPending(claimId)),
    noEmail: !(await invitationAddress(claimId)),
    orderedAt: found.placedAt?.toISOString() ?? null,
    lastActivityAt: claim.lastCustomerActivityAt?.toISOString() ?? null,
    formDownload: owes('a1002')
      ? await a1002Evidence(claim, (await clientA1002DataOf(claim)).data)
      : null,
  };
}

export type StaffChange =
  /** No e-mail and no task before this day; null ends the pause. */
  | { action: 'pause'; until: IsoDate | null }
  /** The client's call for help is answered. */
  | { action: 'help_done' }
  /** Staff followed up; still missing on that day: the task opens again. */
  | { action: 'followed_up'; note: string; againOn: IsoDate };

function futureDay(day: IsoDate, today: IsoDate): void {
  if (!isRealDate(day) || day <= today)
    throw new ClientReminderError('Choose a day after today', 400);
  if (day > addDaysIso(today, PAUSE_MAX_DAYS))
    throw new ClientReminderError(
      `Choose a day within ${PAUSE_MAX_DAYS} days`,
      400
    );
}

/** A pause never runs past the office's deadline. */
function beforeDeadline(day: IsoDate, deadline: IsoDate | null) {
  if (deadline && day >= deadline)
    throw new ClientReminderError(
      `This is not before the office deadline (${deadline}). Choose an earlier day.`,
      400
    );
}

function patchFor(
  change: StaffChange,
  row: ReminderItemRow,
  staffId: string,
  now: Date,
  today: IsoDate,
  owed: Pick<OwedItem, 'hardDeadline' | 'pauseEnds'>
): Partial<ReminderItemRow> {
  switch (change.action) {
    case 'pause':
      if (!change.until)
        return { pausedUntil: null, resumedOn: today, changedBy: staffId };
      futureDay(change.until, today);
      beforeDeadline(change.until, owed.hardDeadline ?? null);
      // Longer than up to the day staff look at the deadline is cut short.
      if (owed.pauseEnds && owed.pauseEnds(change.until) <= today)
        throw new ClientReminderError(
          `The office deadline (${owed.hardDeadline}) is too near for a pause.`,
          400
        );
      return {
        pausedUntil: change.until,
        resumedOn: null,
        changedBy: staffId,
      };
    case 'help_done':
      if (!row.helpAskedAt)
        throw new ClientReminderError('The client did not ask for help');
      return { helpAskedAt: null, helpMessage: null, changedBy: staffId };
    case 'followed_up': {
      const note = change.note.trim();
      if (!note) throw new ClientReminderError('Write what you did', 400);
      if (!row.followUpAt || row.followUpDoneAt)
        throw new ClientReminderError('There is no open follow-up');
      futureDay(change.againOn, today);
      beforeDeadline(change.againOn, owed.hardDeadline ?? null);
      return {
        followUpDoneAt: now,
        followUpDoneBy: staffId,
        followUpNote: note,
        followUpAgainOn: change.againOn,
      };
    }
  }
}

export async function changeReminder(
  claimId: string,
  staffId: string,
  where: { kind: string; subjectKey: string },
  change: StaffChange,
  now = new Date()
): Promise<RemindersView> {
  const kind = kindOf(where.kind);
  const item =
    kind &&
    (await itemsOf(kind, claimId, now)).find(
      (i) => i.owed.subjectKey === where.subjectKey
    );
  if (!kind || !item)
    throw new ClientReminderError(
      'This is not missing any more. Please reload the page.'
    );
  const today = berlinDay(now);
  await db.transaction(async (tx: any) => {
    const { id } = await saveItem(tx, kind, item);
    const [row] = await tx
      .select()
      .from(clientReminderItems)
      .where(and(eq(clientReminderItems.id, id)))
      .for('update');
    await tx
      .update(clientReminderItems)
      .set({
        ...patchFor(change, row, staffId, now, today, item.owed),
        updatedAt: now,
      })
      .where(eq(clientReminderItems.id, id));
    await tx.insert(auditLogs).values({
      userId: staffId,
      action: `document_reminder_${change.action}`,
      resource: 'claim',
      resourceId: claimId,
      details: { ...where, ...change, helpMessage: undefined },
    });
    await syncReminderTasks(tx, claimId, {
      actorId: staffId,
      reason:
        change.action === 'followed_up'
          ? 'Followed up with the client'
          : change.action === 'help_done'
            ? 'Help given'
            : change.action === 'pause' && !change.until
              ? 'Pause ended'
              : 'Reminders paused',
      now,
    });
  });
  return remindersView(claimId, now);
}
