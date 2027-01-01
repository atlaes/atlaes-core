/**
 * The hold of an undecided contract withdrawal, in one place. Every draft to
 * the client about their case asks here before it is written, and every such
 * e-mail goes out through here: the updates of this folder and the messages
 * about a rejection or an objection (services/drv-rejections/messages.ts).
 * It asks for the claim, never for the template, so a new text is held too.
 */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { StaffTaskError } from '../staff-tasks';
import {
  claimCase,
  heldByWithdrawal,
  openWithdrawalOf,
  WITHDRAWAL_HELD,
} from './case-columns';
import { sendClientUpdateEmail } from './emails/send';

/** Read now: a withdrawal can arrive at any moment. GPR claims only. */
export async function updatesHeld(
  claimId: string,
  exec: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  const [row] = await exec
    .select({
      status: claimCase.status,
      caseType: claimCase.caseType,
      pensionType: claimCase.pensionType,
      applicationId: claimCase.applicationId,
      withdrawalOpen: openWithdrawalOf(claimCase.id),
    })
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  return !!row && heldByWithdrawal(row);
}

/** Before a draft is written. */
export async function requireNotHeld(
  claimId: string,
  exec: Pick<typeof db, 'select'> = db
): Promise<void> {
  if (await updatesHeld(claimId, exec))
    throw new StaffTaskError(WITHDRAWAL_HELD, 409, 'withdrawal_held');
}

/** Sends the e-mail, unless the claim is held: then nothing goes out. */
export async function mailClientUpdate(
  claimId: string,
  mail: Parameters<typeof sendClientUpdateEmail>[0]
): Promise<{ sent: boolean; held: boolean }> {
  if (await updatesHeld(claimId)) return { sent: false, held: true };
  return { sent: await sendClientUpdateEmail(mail), held: false };
}
