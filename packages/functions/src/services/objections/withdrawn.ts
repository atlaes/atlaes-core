/**
 * Withdrawn objections, for the alarm of the deadline: the rejection stands
 * again, and "Objection submitted" no longer answers the deadline. The
 * alarm is back until somebody chooses anew (utils/rejections.ts
 * `deadlineAlert`). Filed anew, the objection is pending and not in here.
 *
 * Withdrawals recorded before this rule existed bring the alarm back only
 * while a verified deadline runs. They are told apart by the history of the
 * rejection: every withdrawal recorded since then carries WATCHED in its
 * entry, older ones do not. An older one gets such an entry when its alarm
 * opens, so the alarm does not end by itself when the deadline passes.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { drvRejectionEvents } from '../../drizzle/schema/drv-rejections';
import { whenTableExists } from '../../utils/missing-table';
import type { WithdrawnObjection } from '../../utils/rejections';
import type { IsoDate } from '../payout-flow/deadlines';

/** In the details of a history entry: the deadline is watched again. */
export const WATCHED = { deadlineWatched: true };

/** By rejection: the day of the withdrawal, and whether it is an old one. */
export async function withdrawnOn(
  rejectionIds: string[],
  exec: any = db
): Promise<Map<string, WithdrawnObjection>> {
  if (!rejectionIds.length) return new Map();
  const rows = await whenTableExists<{ id: string; on: IsoDate | null }[]>(
    () =>
      exec
        .select({ id: drvObjections.rejectionId, on: drvObjections.outcomeOn })
        .from(drvObjections)
        .where(
          and(
            inArray(drvObjections.rejectionId, rejectionIds),
            eq(drvObjections.state, 'resolved'),
            eq(drvObjections.outcome, 'withdrawn')
          )
        ),
    []
  );
  if (!rows.length) return new Map();
  const marked: { id: string }[] = await exec
    .selectDistinct({ id: drvRejectionEvents.rejectionId })
    .from(drvRejectionEvents)
    .where(
      and(
        inArray(
          drvRejectionEvents.rejectionId,
          rows.map((r) => r.id)
        ),
        sql`${drvRejectionEvents.details} ->> 'deadlineWatched' = 'true'`
      )
    );
  const watched = new Set(marked.map((m) => m.id));
  return new Map(
    rows.flatMap((r) =>
      r.on ? [[r.id, { on: r.on, watched: watched.has(r.id) }] as const] : []
    )
  );
}
