/**
 * What the firm's daily limit has been used for: recorded transfers and
 * other debits, each once, on the day the bank executed them.
 */

import { and, asc, eq, gte, isNull, sql } from 'drizzle-orm';
import { lawFirmDebits, payoutLines } from '../../drizzle/schema/payout-queue';
import { db } from '../../utils/db';
import type { IsoDate } from '../client-updates/schedule';
import { round2 } from '../drv-pack/fee';
import { dailyTransferLimitEur } from './config';
import { PayoutQueueError } from './errors';

export interface QueueDebit {
  id: string;
  paidOn: string;
  amount: number;
  note: string | null;
}

/** Recorded debits per actual transfer date, each counted once. */
export async function recordedUsage(
  firmId: string,
  from: IsoDate,
  /** Inside a transaction: its own connection, never a second one. */
  tx: Pick<typeof db, 'select'> = db
): Promise<{ queue: Map<string, number>; other: QueueDebit[] }> {
  const rows = await tx
    .select({
      paidOn: payoutLines.paidOn,
      total: sql<string>`SUM(${payoutLines.amount})`,
    })
    .from(payoutLines)
    .where(
      and(
        eq(payoutLines.lawFirmId, firmId),
        eq(payoutLines.status, 'paid'),
        gte(payoutLines.paidOn, from)
      )
    )
    .groupBy(payoutLines.paidOn);
  const debits = await tx
    .select()
    .from(lawFirmDebits)
    .where(
      and(
        eq(lawFirmDebits.lawFirmId, firmId),
        isNull(lawFirmDebits.removedAt),
        gte(lawFirmDebits.paidOn, from)
      )
    )
    .orderBy(asc(lawFirmDebits.paidOn), asc(lawFirmDebits.createdAt));
  return {
    queue: new Map(rows.map((r) => [r.paidOn as string, Number(r.total)])),
    other: debits.map((d) => ({
      id: d.id,
      paidOn: d.paidOn,
      amount: Number(d.amount),
      note: d.note,
    })),
  };
}

export async function recordedOn(
  firmId: string,
  day: IsoDate,
  tx: Pick<typeof db, 'select'> = db
): Promise<number> {
  const { queue, other } = await recordedUsage(firmId, day, tx);
  return round2(
    (queue.get(day) ?? 0) +
      other.filter((d) => d.paidOn === day).reduce((s, d) => s + d.amount, 0)
  );
}

/**
 * v1.6 §5: whatever uses up a day is saved one after the other, so two
 * saves cannot both pass on the same free euros. Ends with the transaction.
 */
export async function lockDay(
  tx: Pick<typeof db, 'execute'>,
  firmId: string,
  day: IsoDate
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`payout-day:${firmId}:${day}`}))`
  );
}

/**
 * Takes the day's lock and adds the amount up. Over the limit is refused:
 * the bank cannot have executed it. Only what a manager records after
 * asking the firm (`force`) is kept, whatever the day says.
 */
export async function takeCapacity(
  tx: Pick<typeof db, 'select' | 'execute'>,
  input: { firmId: string; day: IsoDate; amount: number; force?: boolean }
): Promise<{ after: number; limit: number }> {
  await lockDay(tx, input.firmId, input.day);
  const limit = dailyTransferLimitEur();
  const used = await recordedOn(input.firmId, input.day, tx);
  const after = round2(used + input.amount);
  if (after > limit && !input.force)
    throw new PayoutQueueError(
      `This transfer is over the daily limit for ${input.day}: EUR ${Math.max(0, round2(limit - used)).toFixed(2)} left.`,
      'over_limit'
    );
  return { after, limit };
}
