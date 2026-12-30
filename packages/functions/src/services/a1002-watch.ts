/**
 * A case waits with the law firm, not posted yet, and its certified A1002
 * is too old by now: a staff task, once per certificate. The case stays
 * where it is and nobody is written to; staff decide (launch handover v1.2,
 * "Recheck at actual dispatch, including after a delay"). Daily job.
 */

import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { taskDueDate } from '../utils/staff-tasks';
import { checksOf } from './claim-checks';
import { OpsSettingsService } from './ops-settings';
import { todayBerlin } from './payout-flow/deadlines';
import { guarded } from './staff-tasks/guarded';
import { insertTask } from './staff-tasks/store';

export async function watchA1002WithFirm(now = new Date()): Promise<number> {
  const claims = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.caseType, 'drv_refund'),
        inArray(claimsTable.status, ['submitted', 'processing']),
        isNotNull(claimsTable.lawFirmReleasedAt),
        isNull(claimsTable.lawFirmStoppedAt),
        isNull(claimsTable.lawFirmSubmittedAt)
      )
    );
  let opened = 0;
  for (const claim of claims)
    await guarded(db, 'A1002 age', { claimId: claim.id }, async (tx) => {
      const { a1002 } = await checksOf(claim, tx, now);
      if (!a1002.tooOld) return;
      const { closures } = await OpsSettingsService.forStaffTasks(tx);
      const task = await insertTask(tx, {
        claimId: claim.id,
        type: 'general',
        title: 'Certified A1002 too old before the firm posted the case',
        detail: `The A1002 (${a1002.basis === 'form' ? 'certified' : 'no date recorded, uploaded'} ${a1002.date}) could be filed until ${a1002.validUntil}. The firm has not recorded a posting. Decide whether the client has to have a new form certified; “Ask the client for a correction” takes the case back from the firm. Nobody has written to the firm.`,
        ownerId: null,
        dueDate: taskDueDate('general', todayBerlin(now), closures, 1),
        dedupeKey: `a1002_too_old:${claim.id}:${a1002.date}`,
        createdBy: null,
        rule: 'a1002_too_old_with_firm',
      });
      if (task) opened += 1;
    });
  return opened;
}
