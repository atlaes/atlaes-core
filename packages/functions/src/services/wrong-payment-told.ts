/**
 * "Tell the client: the payment was not theirs". Opens as soon as the
 * payout is stopped because the payment may belong to another case and the
 * client already heard of it, not only when the payment is taken back. One
 * task per payout (dedupe key): taking the payment back brings the same one
 * back with what is true then, also when it was completed meanwhile.
 * Nothing is sent to the client from here.
 */
import { and, eq } from 'drizzle-orm';
import { payoutTasks } from '../drizzle/schema/payout-emails';

export type PayoutTaskRow = typeof payoutTasks.$inferSelect;

export const clientToldKey = (releaseId: string) =>
  `wrong_payment_told:${releaseId}`;

export async function openClientTold(
  tx: any,
  t: { claimId: string; releaseId: string; detail: string }
): Promise<PayoutTaskRow> {
  const [task] = await tx
    .insert(payoutTasks)
    .values({
      ...t,
      kind: 'wrong_payment_told',
      dedupeKey: clientToldKey(t.releaseId),
      urgent: true,
    })
    .onConflictDoUpdate({
      target: payoutTasks.dedupeKey,
      set: {
        detail: t.detail,
        status: 'open',
        resolvedAt: null,
        resolvedBy: null,
        resolutionNote: null,
      },
    })
    .returning();
  return task;
}

/** The payment belongs to the client after all. */
export async function closeClientTold(
  tx: any,
  releaseId: string,
  actorId: string
): Promise<void> {
  await tx
    .update(payoutTasks)
    .set({
      status: 'done',
      resolvedAt: new Date(),
      resolvedBy: actorId,
      resolutionNote: 'The payout goes on',
    })
    .where(
      and(
        eq(payoutTasks.dedupeKey, clientToldKey(releaseId)),
        eq(payoutTasks.status, 'open')
      )
    );
}
