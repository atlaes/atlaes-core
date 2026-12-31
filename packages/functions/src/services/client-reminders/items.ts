/**
 * The items of a sequence: what a claim owes now, next to what is stored
 * about it (dates, pauses, sent steps).
 */
import { and, asc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import type { ItemState } from '../../utils/client-reminder-rules';
import {
  clientReminderItems,
  clientReminderMessageItems,
  type ReminderItemRow,
} from '../../drizzle/schema/document-reminders';
import type { IsoDate } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';
import type { OwedItem, ReminderKind } from './types';

export interface Item {
  owed: OwedItem;
  /** Null: nothing stored yet. */
  row: ReminderItemRow | null;
  sent: string[];
}

export const stateOf = ({ owed, row, sent }: Item): ItemState => {
  const kept = row && isNewRound(row, owed) ? null : row;
  return {
    sent,
    expectedDate:
      owed.expectedDate !== undefined
        ? owed.expectedDate
        : (kept?.expectedDate ?? null),
    pausedUntil: kept?.pausedUntil ?? null,
    resumedOn: kept?.resumedOn ?? null,
    followedUp: !!kept?.followUpAt,
  };
};

/**
 * Asked for anew on a later day (e.g. a new filing date closed the step and
 * it opened again): dates and the staff task begin again. Steps already
 * sent stay sent: three e-mails per sequence at most.
 */
const isNewRound = (
  row: Pick<ReminderItemRow, 'dayZero'>,
  owed: Pick<OwedItem, 'dayZero'>
): boolean => owed.dayZero > row.dayZero;

async function sentSteps(itemIds: string[]): Promise<Map<string, string[]>> {
  const rows: { itemId: string; key: string }[] = itemIds.length
    ? await db
        .select({
          itemId: clientReminderMessageItems.itemId,
          key: clientReminderMessageItems.stepKey,
        })
        .from(clientReminderMessageItems)
        .where(inArray(clientReminderMessageItems.itemId, itemIds))
    : [];
  const map = new Map<string, string[]>();
  for (const r of rows)
    map.set(r.itemId, [...(map.get(r.itemId) ?? []), r.key]);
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
  if (!owed.length) return [];
  const rows = await rowsOf(kind.key, claimId);
  const sent = await sentSteps(rows.map((r) => r.id));
  return owed.map((o) => {
    const row = rows.find((r) => r.subjectKey === o.subjectKey) ?? null;
    return { owed: o, row, sent: row ? (sent.get(row.id) ?? []) : [] };
  });
}

/** Stores one item, as it is owed now. */
export async function saveItem(
  exec: Executor,
  kind: ReminderKind,
  item: Item
): Promise<ReminderItemRow> {
  const { owed, row } = item;
  const facts = {
    requestId: owed.requestId,
    label: owed.label.slice(0, 200),
    dayZero: owed.dayZero,
    inactiveSince: null,
    ...(owed.expectedDate !== undefined
      ? { expectedDate: owed.expectedDate }
      : {}),
    ...(row && isNewRound(row, owed)
      ? {
          ...(owed.expectedDate === undefined ? { expectedDate: null } : {}),
          moreTimeFirstOn: null,
          pausedUntil: null,
          resumedOn: null,
          followUpAt: null,
          followUpDoneAt: null,
          followUpDoneBy: null,
          followUpNote: null,
          followUpAgainOn: null,
        }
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
