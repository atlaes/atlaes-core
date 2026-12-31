/**
 * The invitation of a payout customer (launch handover ch. 08): once, after
 * the decision and the payment are matched and every check of the payout has
 * passed, and only when a person presses the button.
 */

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { auditLogs } from '../../drizzle/schema/shared';
import { PayoutEmailService } from '../payout-emails';
import { planPayoutActions } from '../payout-emails/planner';
import { PayoutCustomerError } from '.';

export type InvitationState =
  | { state: 'sent'; sentAt: Date | null; email: string }
  | { state: 'ready'; email: string }
  | { state: 'waiting'; email: string | null; reasons: string[] };

type Snapshot = NonNullable<
  Awaited<ReturnType<typeof PayoutEmailService.snapshot>>
>;

/** What still has to happen before the client can be invited. */
function waitingFor({ plan, claim, releases }: Snapshot): string[] {
  const open = plan.releases.find((r) => r.status === 'open');
  const row = releases.find((r) => r.id === open?.id);
  if (!open || !row) return ['No payment is booked for a payout yet.'];
  const out: string[] = [];
  if (!plan.decision) out.push('The refund decision is not published yet.');
  else if (!open.matched)
    out.push('The decision and the payment are not matched yet.');
  if (row.assignmentStoppedAt)
    out.push('The payout is stopped: the payment may be another case’s.');
  if (!claim.lawFirmRef) out.push('The Aktenzeichen is missing on the case.');
  if (!open.signable && claim.lawFirmRef)
    out.push('The invoice or the figures of the payout are not ready.');
  if (plan.payoutHold) out.push('The payout is on hold.');
  if (plan.endedCauses?.length)
    out.push('The claim is rejected or withdrawn; a manager decides first.');
  else if (plan.signingPaused)
    out.push('Signing is paused under Settings at the moment.');
  if (plan.contactPaused) out.push('Contact with this client is paused.');
  return out.length ? out : ['The payout is not ready yet.'];
}

const sentMail = async (claimId: string) =>
  (
    await db
      .select()
      .from(payoutEmailLog)
      .where(
        and(
          eq(payoutEmailLog.claimId, claimId),
          eq(payoutEmailLog.template, 'E1P')
        )
      )
      .orderBy(desc(payoutEmailLog.createdAt))
      .limit(1)
  )[0];

export async function invitationState(
  claimId: string
): Promise<InvitationState> {
  const snap = await PayoutEmailService.snapshot(claimId);
  const due =
    !!snap &&
    !snap.releases.some((r) => r.assignmentStoppedAt) &&
    planPayoutActions(snap.plan).some(
      (a) => a.kind === 'task' && a.task === 'invite_payout_customer'
    );
  if (due && snap.email) return { state: 'ready', email: snap.email };
  const mail = await sentMail(claimId);
  if (mail)
    return { state: 'sent', sentAt: mail.sentAt, email: mail.recipient };
  return {
    state: 'waiting',
    email: snap?.email ?? null,
    reasons: snap ? waitingFor(snap) : ['No payout runs through the platform.'],
  };
}

export async function sendInvitation(
  claimId: string,
  email: string,
  actor: { id: string }
): Promise<{ sent: boolean }> {
  const before = await invitationState(claimId);
  // The second click: it is out already.
  if (before.state === 'sent') return { sent: false };
  if (before.state === 'waiting')
    throw new PayoutCustomerError(
      `The client cannot be invited yet. ${before.reasons.join(' ')}`,
      409,
      'not_ready'
    );
  if (before.email.toLowerCase() !== email.toLowerCase())
    throw new PayoutCustomerError(
      'The e-mail address has changed since you opened the page. Check it again.',
      409,
      'address_changed'
    );
  if (await PayoutEmailService.inviteByHand(claimId, email)) {
    await db.insert(auditLogs).values({
      userId: actor.id,
      action: 'payout_customer_invited',
      resource: 'claim',
      resourceId: claimId,
      details: { template: 'E1P' },
    });
    return { sent: true };
  }
  if ((await invitationState(claimId)).state === 'sent') return { sent: false };
  throw new PayoutCustomerError(
    'The invitation was not sent. Please try again.',
    409,
    'not_sent'
  );
}
