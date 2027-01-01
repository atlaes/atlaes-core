/**
 * The A1002 that goes along with a second application (handover v1.2:
 * "Recheck at actual dispatch, including after a delay"). Asked before the
 * release and again whenever the firm wants the file. Like the first
 * application, a refusal opens one staff task; nobody writes to the firm.
 */
import type { A1002View } from '../claim-checks';
import type { db } from '../../utils/db';
import { addFirmTask } from '../firm-task';
import { guarded } from '../staff-tasks/guarded';

const NO_DATE = 'Record the certification date of the A1002 first';
const TOO_OLD = 'The A1002 could be filed until ';

/** Why this form cannot go out today, or null. */
export function a1002Stop(
  a: Pick<A1002View, 'basis' | 'tooOld' | 'validUntil'>
): string | null {
  if (!a.basis) return NO_DATE;
  return a.tooOld ? `${TOO_OLD}${a.validUntil}: a new one is needed` : null;
}

/**
 * A posting is a fact and compared with its own day (`recheckA1002`), so
 * the age on the day it is recorded does not count there.
 */
export const isA1002Stop = (reason: string): boolean =>
  reason === NO_DATE || reason.startsWith(TOO_OLD);

/** One task per release and reason. */
export async function tellStaffOfA1002(
  exec: typeof db,
  refiling: { id: string; claimId: string; version: number },
  reason: string
): Promise<void> {
  await guarded(
    exec,
    'A1002 of a second application',
    { claimId: refiling.claimId },
    (tx) =>
      addFirmTask(tx, {
        claimId: refiling.claimId,
        title: 'Second application stopped at the firm: A1002',
        detail: `${reason}. The law firm can no longer download the released file. Take the application back on the claim page, ask the client for a new certified form, and release it again. Nobody has written to the firm.`,
        key: `refiling_a1002:${refiling.id}:${refiling.version}`,
        actorId: null,
        urgent: true,
        rule: 'refiling_a1002',
      })
  );
}
