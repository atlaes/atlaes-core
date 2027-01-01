/**
 * CompanyPension: the firm marks a transfer as paid while a contract
 * withdrawal stops the payout. The platform refuses it, but the money may
 * have left: one urgent task in the platform per transfer. GPR has its own
 * report with a hold (payout-flow/transfer-reports.ts). No e-mail.
 */

import { and, eq } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { db } from '../../utils/db';
import type { IsoDate } from '../client-updates/schedule';
import { withdrawalStops } from '../payout-emails/ended-claim';
import { readinessGated } from '../payout-flow/readiness';
import { StaffTaskSources } from '../staff-tasks/sources';

export async function reportDuringWithdrawal(
  input: { firmId: string; lineId: string },
  paidOn: IsoDate
): Promise<void> {
  const [row] = await db
    .select({ line: payoutLines, claim: claimsTable })
    .from(payoutLines)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutLines.claimId))
    .where(
      and(
        eq(payoutLines.id, input.lineId),
        eq(payoutLines.lawFirmId, input.firmId)
      )
    )
    .limit(1);
  if (!row || readinessGated(row.claim)) return;
  const { line } = row;
  if (!(await withdrawalStops(line.claimId, line.payoutReleaseId))) return;
  const [task] = await db
    .insert(payoutTasks)
    .values({
      claimId: line.claimId,
      releaseId: line.payoutReleaseId,
      kind: 'transfer_reported',
      dedupeKey: `withdrawn_transfer:${line.id}`,
      urgent: true,
      detail: `The law firm marked a transfer of EUR ${Number(line.amount).toFixed(2)} as sent on ${paidOn}, but the client withdrew from the contract. The platform refused it. Ask the firm whether the money left. If it did, a manager lets the payout go on (Escrow payout on the case) and the firm records the transfer.`,
    })
    .onConflictDoNothing({ target: payoutTasks.dedupeKey })
    .returning();
  if (!task) return;
  const { PAYOUT_TASK_LABELS } = await import('../payout-emails');
  await StaffTaskSources.payoutAlertOpened(
    db,
    task,
    PAYOUT_TASK_LABELS.transfer_reported
  );
}
