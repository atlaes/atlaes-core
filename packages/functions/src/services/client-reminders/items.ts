/**
 * The items of a sequence: what a claim owes now, next to what is stored
 * about it (dates, pauses, sent steps).
 */
import { and, asc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import type { ItemState } from '../../utils/client-reminder-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import {
  clientReminderItems,
  clientReminderMessageItems,
  type ReminderItemRow,
} from '../../drizzle/schema/document-reminders';
import type { IsoDate } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';
import { isStopped } from './stops';
import type { OwedItem, ReminderKind } from './types';

export interface Item {
  owed: OwedItem;
  /** Null: nothing stored yet. */
  row: ReminderItemRow | null;
  sent: string[];
  /** E-mails that named it. */
  messages?: number;
}

/**
 * Asked for anew on a later day (e.g. a new filing date closed the step and
 * it opened again): the staff task begins again, and dates that have passed
 * by then are gone. Steps already sent stay sent.
 */
const isNewRound = (
  row: Pick<ReminderItemRow, 'dayZero'>,
  owed: Pick<OwedItem, 'dayZero'>
): boolean => owed.dayZero > row.dayZero;

/**
 * What is stored, as far as it counts now. A day after the new day zero that
 * the client or staff chose stays, whatever moved day zero.
 */
export function currentOf(
  row: ReminderItemRow | null,
  owed: Pick<OwedItem, 'dayZero'>
): ReminderItemRow | null {
  if (!row || !isNewRound(row, owed)) return row;
  const ahead = (day: IsoDate | null) =>
    day && day > owed.dayZero ? day : null;
  const expectedDate = ahead(row.expectedDate);
  return {
    ...row,
    expectedDate,
    moreTimeFirstOn: expectedDate && row.moreTimeFirstOn,
    pausedUntil: ahead(row.pausedUntil),
    resumedOn: null,
    ...(ahead(row.followUpAgainOn)
      ? {}
      : {
          followUpAt: null,
          followUpDoneAt: null,
          followUpDoneBy: null,
          followUpNote: null,
          followUpAgainOn: null,
        }),
  };
}

export const stateOf = ({ owed, row, sent, messages }: Item): ItemState => {
  const kept = currentOf(row, owed);
  return {
    sent,
    messages,
    maxMessages: owed.maxMessages,
    expectedDate:
      owed.expectedDate !== undefined
        ? owed.expectedDate
        : (kept?.expectedDate ?? null),
    pausedUntil: kept?.pausedUntil
      ? (owed.pauseEnds?.(kept.pausedUntil) ?? kept.pausedUntil)
      : null,
    resumedOn: kept?.resumedOn ?? null,
    followedUp: !!kept?.followUpAt,
  };
};

/** When the staff task opens again after a follow-up. */
export const againOnOf = (
  owed: OwedItem,
  row: Pick<ReminderItemRow, 'followUpAgainOn' | 'followUpDoneAt'>
): IsoDate | null =>
  row.followUpAgainOn && row.followUpDoneAt && owed.againEnds
    ? owed.againEnds(row.followUpAgainOn, berlinDay(row.followUpDoneAt))
    : row.followUpAgainOn;

/** Per item: the steps used up, and how many e-mails named it. */
async function sentSteps(
  itemIds: string[]
): Promise<Map<string, { keys: string[]; messages: Set<string> }>> {
  const rows: { itemId: string; key: string; messageId: string }[] =
    itemIds.length
      ? await db
          .select({
            itemId: clientReminderMessageItems.itemId,
            key: clientReminderMessageItems.stepKey,
            messageId: clientReminderMessageItems.messageId,
          })
          .from(clientReminderMessageItems)
          .where(inArray(clientReminderMessageItems.itemId, itemIds))
      : [];
  const map = new Map<string, { keys: string[]; messages: Set<string> }>();
  for (const r of rows) {
    const of = map.get(r.itemId) ?? { keys: [], messages: new Set() };
    of.keys.push(r.key);
    of.messages.add(r.messageId);
    map.set(r.itemId, of);
  }
  return map;
}

const rowsOf = (kind: string, claimId: string): Promise<ReminderItemRow[]> =>
  db
    .select()
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.claimId, claimId),
        eq(clientReminderItems.kind, kind)
      )
    )
    .orderBy(asc(clientReminderItems.createdAt));

/** Read only. */
export async function itemsOf(
  kind: ReminderKind,
  claimId: string,
  now: Date
): Promise<Item[]> {
  const owed = await kind.collect(now, claimId);
  if (!owed.length || (await isStopped(db, claimId))) return [];
  const rows = await rowsOf(kind.key, claimId);
  const sent = await sentSteps(rows.map((r) => r.id));
  return owed.map((o) => {
    const row = rows.find((r) => r.subjectKey === o.subjectKey) ?? null;
    const used = row && sent.get(row.id);
    return {
      owed: o,
      row,
      sent: used?.keys ?? [],
      messages: used?.messages.size ?? 0,
    };
  });
}

/** Stores one item, as it is owed now. */
export async function saveItem(
  exec: Executor,
  kind: ReminderKind,
  item: Item
): Promise<ReminderItemRow> {
  const { owed, row } = item;
  const kept = row && isNewRound(row, owed) ? currentOf(row, owed) : null;
  const facts = {
    requestId: owed.requestId,
    label: owed.label.slice(0, 200),
    dayZero: owed.dayZero,
    inactiveSince: null,
    ...(kept
      ? {
          expectedDate: kept.expectedDate,
          moreTimeFirstOn: kept.moreTimeFirstOn,
          pausedUntil: kept.pausedUntil,
          resumedOn: kept.resumedOn,
          followUpAt: kept.followUpAt,
          followUpDoneAt: kept.followUpDoneAt,
          followUpDoneBy: kept.followUpDoneBy,
          followUpNote: kept.followUpNote,
          followUpAgainOn: kept.followUpAgainOn,
        }
      : {}),
    ...(owed.expectedDate !== undefined
      ? { expectedDate: owed.expectedDate }
      : {}),
  };
  const [saved] = await exec
    .insert(clientReminderItems)
    .values({
      claimId: owed.claimId,
      kind: kind.key,
      subjectKey: owed.subjectKey,
      ...facts,
    })
    .onConflictDoUpdate({
      target: [
        clientReminderItems.claimId,
        clientReminderItems.kind,
        clientReminderItems.subjectKey,
      ],
      set: { ...facts, updatedAt: new Date() },
    })
    .returning();
  return saved;
}

/** What is owed now is stored; what is not any more is marked. */
export async function refreshItems(
  kind: ReminderKind,
  claimId: string,
  now: Date,
  today: IsoDate
): Promise<(Item & { row: ReminderItemRow })[]> {
  const items = await itemsOf(kind, claimId, now);
  const saved = [];
  for (const item of items)
    saved.push({ ...item, row: await saveItem(db, kind, item) });
  const keys = items.map((i) => i.owed.subjectKey);
  await db
    .update(clientReminderItems)
    .set({ inactiveSince: today, updatedAt: new Date() })
    .where(
      and(
        eq(clientReminderItems.claimId, claimId),
        eq(clientReminderItems.kind, kind.key),
        isNull(clientReminderItems.inactiveSince),
        keys.length
          ? notInArray(clientReminderItems.subjectKey, keys)
          : undefined
      )
    );
  return saved;
}
