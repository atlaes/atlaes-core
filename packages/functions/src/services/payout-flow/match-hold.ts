/**
 * A release that waits for a manager to match it. Someone who may not
 * approve an amount difference can still correct a misread decision amount
 * (handover v1.2 ch. 07), but while funds are waiting the correction must
 * not open the payout by itself. Kept in the audit log: the latest of the
 * two entries for the release counts, and a match ends it.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs } from '../../drizzle/schema/shared';

const HELD = 'payout_match_held';
const LIFTED = 'payout_match_hold_lifted';

export const MATCH_HELD_NOTE =
  'The decision was corrected or replaced while the funds were waiting. A manager has to match it to the funds before the client is invited.';

export async function isMatchHeld(
  claimId: string,
  releaseId: string
): Promise<boolean> {
  const [row] = await db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resource, 'claim'),
        eq(auditLogs.resourceId, claimId),
        inArray(auditLogs.action, [HELD, LIFTED]),
        sql`${auditLogs.details}->>'releaseId' = ${releaseId}`
      )
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  return row?.action === HELD;
}

export async function setMatchHold(
  claimId: string,
  releaseId: string,
  held: boolean,
  actorId: string
): Promise<void> {
  if ((await isMatchHeld(claimId, releaseId)) === held) return;
  await db.insert(auditLogs).values({
    userId: actorId,
    action: held ? HELD : LIFTED,
    resource: 'claim',
    resourceId: claimId,
    details: { releaseId },
  });
}
