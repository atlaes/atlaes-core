/**
 * "I need help" and "I need more time" beside the certified A1002. The
 * requests in the account have their own (services/client-requests/client).
 * Both work whether or not the reminders are switched on.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { berlinDay } from '../../utils/identity-window-rules';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientReminderItems,
  type ReminderItemRow,
} from '../../drizzle/schema/document-reminders';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  HELP_MESSAGES_MAX,
  LIMITS,
  moreTimeProblem,
  moreTimeUntil,
} from '../client-requests/rules';
import { OpsSettingsService } from '../ops-settings';
import type { IsoDate } from '../payout-flow/deadlines';
import { a1002Kind } from './a1002';
import { syncReminderTasks } from './follow-up';
import { itemsOf, saveItem, stateOf, type Item } from './items';

export class ClientReminderError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409,
    readonly code?: string
  ) {
    super(message);
  }
}

/** All messages of one call for help together. */
const HELP_TEXT_MAX = 3 * LIMITS.help;

async function ownItem(
  claimId: string,
  userId: string,
  now: Date
): Promise<Item | null> {
  const [claim] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
    .limit(1);
  if (!claim) throw new ClientReminderError('Claim not found', 404);
  return (await itemsOf(a1002Kind, claimId, now))[0] ?? null;
}

const openItem = async (claimId: string, userId: string, now: Date) => {
  const item = await ownItem(claimId, userId, now);
  if (!item)
    throw new ClientReminderError(
      'Your identity confirmation is not open right now. Please reload the page.',
      409,
      'not_open'
    );
  return item;
};

export interface FormQuestions {
  /** False: nothing to ask, the step is not open. */
  open: boolean;
  helpAskedAt: string | null;
  expectedDate: IsoDate | null;
  /** The last day the client can choose; null: no more time to give. */
  moreTimeUntil: IsoDate | null;
}

async function viewOf(item: Item | null, now: Date): Promise<FormQuestions> {
  const { maxDays } = await OpsSettingsService.clientMoreTime();
  const today = berlinDay(now);
  const until = moreTimeUntil(
    item?.row?.moreTimeFirstOn ?? null,
    today,
    maxDays
  );
  return {
    open: !!item,
    helpAskedAt: item?.row?.helpAskedAt?.toISOString() ?? null,
    expectedDate: item && stateOf(item).expectedDate,
    moreTimeUntil: until > today ? until : null,
  };
}

export const formQuestions = async (
  claimId: string,
  userId: string,
  now = new Date()
): Promise<FormQuestions> => viewOf(await ownItem(claimId, userId, now), now);

/** How often the client did this since then, from the log. */
async function countSince(
  tx: any,
  claimId: string,
  action: string,
  since: Date
): Promise<number> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        eq(auditLogs.action, action),
        gte(auditLogs.createdAt, since)
      )
    );
  return n;
}

/** Later changes of the date are saved, but not logged one by one. */
const DATES_LOGGED = 10;

/** Saves the item, changes it under a lock and keeps the task in line. */
async function change(
  claimId: string,
  userId: string,
  item: Item,
  now: Date,
  what: { action: string; reason: string },
  patch: (
    row: ReminderItemRow,
    /** How often this is in the log since that moment. */
    logged: (since: Date) => Promise<number>
  ) => Promise<Partial<ReminderItemRow> | null>
): Promise<void> {
  await db.transaction(async (tx: any) => {
    const { id } = await saveItem(tx, a1002Kind, item);
    const [row] = await tx
      .select()
      .from(clientReminderItems)
      .where(eq(clientReminderItems.id, id))
      .for('update');
    const logged = (since: Date) => countSince(tx, claimId, what.action, since);
    const set = await patch(row, logged);
    if (!set) return;
    await tx
      .update(clientReminderItems)
      .set({ ...set, updatedAt: now })
      .where(eq(clientReminderItems.id, id));
    await tx
      .update(claimsTable)
      .set({ lastCustomerActivityAt: now })
      .where(eq(claimsTable.id, claimId));
    // The day is Berlin's: it begins up to two hours before the one in UTC.
    const roundBegan = new Date(
      Date.parse(`${row.dayZero}T00:00:00Z`) - 2 * 3_600_000
    );
    if (!set.expectedDate || (await logged(roundBegan)) < DATES_LOGGED)
      await tx.insert(auditLogs).values({
        userId,
        action: what.action,
        resource: 'claim',
        resourceId: claimId,
        details: {
          item: a1002Kind.key,
          ...(set.expectedDate ? { expectedDate: set.expectedDate } : {}),
        },
      });
    await syncReminderTasks(tx, claimId, {
      actorId: null,
      reason: what.reason,
      now,
    });
  });
}

/** Opens the staff task at once, or adds to the one that is open. */
export async function askFormHelp(
  claimId: string,
  userId: string,
  message: string | null,
  now = new Date()
): Promise<FormQuestions> {
  const item = await openItem(claimId, userId, now);
  const text = message?.trim() || null;
  await change(
    claimId,
    userId,
    item,
    now,
    {
      action: 'client_form_help_asked',
      reason: 'The client asked for help',
    },
    async (row, logged) => {
      if (!row.helpAskedAt) return { helpAskedAt: now, helpMessage: text };
      const before = row.helpMessage;
      if (!text || `\n\n${before}\n\n`.includes(`\n\n${text}\n\n`)) return null;
      const all = before ? `${before}\n\n${text}` : text;
      if (
        all.length > HELP_TEXT_MAX ||
        (await logged(row.helpAskedAt)) >= HELP_MESSAGES_MAX
      )
        throw new ClientReminderError(
          'We have your messages and will get back to you.',
          409,
          'help_asked'
        );
      return { helpMessage: all };
    }
  );
  return formQuestions(claimId, userId, now);
}

/** Reminders for the A1002 and the staff follow-up wait until that day. */
export async function askFormMoreTime(
  claimId: string,
  userId: string,
  expectedDate: IsoDate,
  now = new Date()
): Promise<FormQuestions> {
  const item = await openItem(claimId, userId, now);
  const { maxDays } = await OpsSettingsService.clientMoreTime();
  const today = berlinDay(now);
  await change(
    claimId,
    userId,
    item,
    now,
    {
      action: 'client_form_more_time',
      reason: 'The client gave a date',
    },
    async (row) => {
      const problem = moreTimeProblem(
        expectedDate,
        today,
        moreTimeUntil(row.moreTimeFirstOn, today, maxDays)
      );
      if (problem) throw new ClientReminderError(problem, 400, 'date');
      if (row.expectedDate === expectedDate) return null;
      return {
        expectedDate,
        moreTimeFirstOn: row.moreTimeFirstOn ?? today,
      };
    }
  );
  return formQuestions(claimId, userId, now);
}
