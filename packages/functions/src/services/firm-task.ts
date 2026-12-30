/** Internal tasks about a case at the law firm. Nobody writes to the firm. */

import { taskDueDate } from '../utils/staff-tasks';
import { OpsSettingsService } from './ops-settings';
import { addDaysIso, todayBerlin } from './payout-flow/deadlines';
import { eligibleOwner, insertTask } from './staff-tasks/store';

export async function addFirmTask(
  tx: any,
  t: {
    claimId: string;
    title: string;
    detail: string;
    key: string;
    actorId: string | null;
    urgent?: boolean;
    /** What opened it; the stop itself without one. */
    rule?: string;
  }
): Promise<void> {
  const { closures } = await OpsSettingsService.forStaffTasks(tx);
  await insertTask(tx, {
    claimId: t.claimId,
    type: 'general',
    title: t.title,
    detail: t.detail,
    priority: t.urgent ? 'urgent' : 'normal',
    ownerId: await eligibleOwner(tx, 'general', t.actorId),
    dueDate: taskDueDate('general', addDaysIso(todayBerlin(), 1), closures),
    dedupeKey: t.key,
    createdBy: t.actorId,
    rule: t.rule ?? 'firm_pack_stopped',
  });
}
