/**
 * Contact entries a later entry corrects (handover v1.2 ch. 04). They stay
 * in the history of the staff; the client's account leaves them out.
 */

import { and, eq, isNotNull } from 'drizzle-orm';
import { officeCallLog } from '../../drizzle/schema/office-calls';
import { db } from '../../utils/db';
import { isMissingTable } from '../staff-roles';

export async function correctedContactIds(
  claimId: string
): Promise<Set<string>> {
  try {
    const rows: { id: string | null }[] = await db
      .select({ id: officeCallLog.correctsContactId })
      .from(officeCallLog)
      .where(
        and(
          eq(officeCallLog.claimId, claimId),
          isNotNull(officeCallLog.correctsContactId)
        )
      );
    return new Set(rows.map((r) => r.id!));
  } catch (error) {
    // Between a deploy and its migration: nothing is corrected yet.
    if (!isMissingTable(error)) throw error;
    return new Set();
  }
}
