/**
 * A transfer the portal refused for the day limit: the bank may have
 * executed it all the same, and only the firm would know. One task in the
 * platform for the managers, once per firm and execution date. No e-mail,
 * and the law firm hears nothing beyond the refusal.
 */

import { and, eq } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import type { IsoDate } from '../client-updates/schedule';
import { StaffTaskSources } from '../staff-tasks/sources';

const eur = (v: number | string) => `EUR ${Number(v).toFixed(2)}`;

/** Never throws: the refusal goes to the person either way. */
export async function reportOverLimit(
  input: { firmId: string; lineId: string },
  day: IsoDate,
  overBy: number
): Promise<void> {
  try {
    const [row] = await db
      .select({
        line: payoutLines,
        firstName: claimsTable.firstName,
        lastName: claimsTable.lastName,
        ref: claimsTable.lawFirmRef,
      })
      .from(payoutLines)
      .innerJoin(claimsTable, eq(claimsTable.id, payoutLines.claimId))
      .where(
        and(
          eq(payoutLines.id, input.lineId),
          eq(payoutLines.lawFirmId, input.firmId)
        )
      )
      .limit(1);
    if (!row) return;
    const { line } = row;
    const payout = [
      [row.firstName, row.lastName].filter(Boolean).join(' '),
      row.ref?.trim() && `AZ ${row.ref.trim()}`,
      line.kind === 'atlaes' ? 'transfer to ATLAES' : 'client transfer',
      line.parts > 1 && `part ${line.part} of ${line.parts}`,
    ]
      .filter(Boolean)
      .join(', ');
    const [task] = await db
      .insert(payoutTasks)
      .values({
        claimId: line.claimId,
        releaseId: line.payoutReleaseId,
        kind: 'transfer_over_limit',
        dedupeKey: `transfer_over_limit:${input.firmId}:${day}`,
        urgent: true,
        detail: `The law firm tried to record ${eur(line.amount)} (${payout}) as sent on ${day}. That is ${eur(overBy)} over its daily limit, so the platform refused it. Ask the firm whether the bank executed it and on which day. More refusals for the same day do not open another task.`,
      })
      .onConflictDoNothing({ target: payoutTasks.dedupeKey })
      .returning();
    if (!task) return;
    const { PAYOUT_TASK_LABELS } = await import('../payout-emails');
    await StaffTaskSources.payoutAlertOpened(
      db,
      task,
      PAYOUT_TASK_LABELS.transfer_over_limit
    );
  } catch (error) {
    logger.error('[PayoutQueue] over-limit task not opened', {
      lineId: input.lineId,
      ...toErrorMeta(error),
    });
  }
}
