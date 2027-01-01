/**
 * Withdrawn objections, for the alarm of the deadline: the rejection stands
 * again, and "Objection submitted" no longer answers the deadline. The
 * alarm is back until somebody chooses anew (utils/rejections.ts
 * `deadlineAlert`). Filed anew, the objection is pending and not in here.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { whenTableExists } from '../../utils/missing-table';
import type { IsoDate } from '../payout-flow/deadlines';

/** By rejection: the day of the withdrawal. */
export async function withdrawnOn(
  rejectionIds: string[],
  exec: any = db
): Promise<Map<string, IsoDate>> {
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
  return new Map(rows.flatMap((r) => (r.on ? [[r.id, r.on] as const] : [])));
}
