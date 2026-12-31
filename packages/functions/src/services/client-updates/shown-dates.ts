import { and, eq } from 'drizzle-orm';
import { shownUpdateDates } from '../../drizzle/schema/shown-update-dates';
import { db } from '../../utils/db';
import type { IsoDate } from './schedule';

/**
 * The client's account shows a date for the next update once an e-mail
 * promised it. Dates that were on a case before that rule were visible
 * without one, and stay so (kept by migration 0103).
 */
export async function shownBeforeRule(
  claimId: string,
  date: IsoDate | null
): Promise<boolean> {
  if (!date) return false;
  try {
    const [row] = await db
      .select({ claimId: shownUpdateDates.claimId })
      .from(shownUpdateDates)
      .where(
        and(
          eq(shownUpdateDates.claimId, claimId),
          eq(shownUpdateDates.nextUpdateDate, date)
        )
      )
      .limit(1);
    return !!row;
  } catch (error) {
    // Between the deploy and its migration every date is one from before.
    const code =
      (error as { code?: string }).code ??
      (error as { cause?: { code?: string } }).cause?.code;
    if (code === '42P01') return true;
    throw error;
  }
}
