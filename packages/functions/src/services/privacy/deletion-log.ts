/** What became of the items of each run, as it is now. Only reads. */

import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { applications } from '../../drizzle/schema/gpr';
import { retentionBatchItems } from '../../drizzle/schema/privacy';
import { retentionDeletions } from '../../drizzle/schema/retention-deletion';
import { documents, signatures } from '../../drizzle/schema/shared';
import type { Records } from '../../utils/retention-rules';

const SHARED = {
  'shared.documents': documents,
  'shared.signatures': signatures,
  'gpr.applications': applications,
} as const;

interface Log {
  id: string;
  itemId: string | null;
  result: string;
  reasons: string[];
}

/**
 * Reason code for a record that is not in the item, and that nothing uses
 * since the item went: no approval or confirmation covered it. The code
 * names the record, so that the log can tell when it is gone.
 */
const UNCONFIRMED = 'unconfirmed_kept:';
export const unconfirmedKept = (key: string) => `${UNCONFIRMED}${key}`;
export const saysKept = (reason: string) =>
  reason === 'shared_kept' || reason.startsWith(UNCONFIRMED);

/**
 * Log id → `table:id` of what stayed when the item went and is there to this
 * day: records of the item that another claim still used, and those of
 * `unconfirmedKept`. Once all of it is gone, the entry is left out.
 */
export async function keptRecords(logs: Log[]): Promise<Map<string, string[]>> {
  const some = logs.filter(
    (l) => l.result === 'deleted' && l.reasons.some(saysKept)
  );
  if (!some.length) return new Map();
  const shared = some.flatMap((l) =>
    l.itemId && l.reasons.includes('shared_kept') ? [l.itemId] : []
  );
  const items: { id: string; records: Records[] }[] = shared.length
    ? await db
        .select({
          id: retentionBatchItems.id,
          records: retentionBatchItems.records,
        })
        .from(retentionBatchItems)
        .where(inArray(retentionBatchItems.id, shared))
    : [];
  const recordsOf = new Map(items.map((i) => [i.id, i.records]));
  const stayed = new Map(
    some.map((l) => [
      l.id,
      [
        ...new Set([
          ...((l.itemId && recordsOf.get(l.itemId)) || []).flatMap((r) =>
            r.ids.map((id) => `${r.table}:${id}`)
          ),
          ...l.reasons.flatMap((r) =>
            r.startsWith(UNCONFIRMED) ? [r.slice(UNCONFIRMED.length)] : []
          ),
        ]),
      ],
    ])
  );
  const there = new Set<string>();
  for (const [name, table] of Object.entries(SHARED)) {
    const ids = [...stayed.values()]
      .flat()
      .flatMap((key) =>
        key.startsWith(`${name}:`) ? [key.slice(name.length + 1)] : []
      );
    if (!ids.length) continue;
    const rows: { id: string }[] = await db
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, ids));
    for (const r of rows) there.add(`${name}:${r.id}`);
  }
  return new Map(
    [...stayed].flatMap(([id, keys]): [string, string[]][] => {
      const kept = keys.filter((key) => there.has(key));
      return kept.length ? [[id, kept]] : [];
    })
  );
}

/** Something of the item, or of its claim, is still there. */
export const isPartly = (l: Log, kept: Map<string, string[]>): boolean =>
  l.result === 'deleted' && kept.has(l.id);

/** How many items of each run are deleted, in full or in part. */
export async function deletedByBatch(
  ids: string[]
): Promise<Map<string, { deleted: number; partly: number }>> {
  const out = new Map<string, { deleted: number; partly: number }>();
  if (!ids.length) return out;
  const rows: (Log & { batchId: string | null })[] = await db
    .select({
      id: retentionDeletions.id,
      batchId: retentionDeletions.batchId,
      itemId: retentionDeletions.itemId,
      result: retentionDeletions.result,
      reasons: retentionDeletions.reasons,
    })
    .from(retentionDeletions)
    .where(
      and(
        inArray(retentionDeletions.batchId, ids),
        eq(retentionDeletions.result, 'deleted')
      )
    );
  const kept = await keptRecords(rows);
  for (const r of rows) {
    if (!r.batchId) continue;
    const n = out.get(r.batchId) ?? { deleted: 0, partly: 0 };
    n[isPartly(r, kept) ? 'partly' : 'deleted'] += 1;
    out.set(r.batchId, n);
  }
  return out;
}
