/**
 * What the platform knows about the end of a contract: whether the claim
 * ended, what was paid and what is still open. An end that a manager
 * records counts only as far as these facts allow it (closureProblem in
 * utils/retention-rules.ts). Only reads.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { db } from '../../utils/db';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import {
  payoutConfirmations,
  payoutCustomerInputs,
  payoutReleases,
} from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { fundsReceipts, payoutLines } from '../../drizzle/schema/payout-queue';
import type { ClosureFacts } from '../../utils/retention-rules';
import { todayBerlin } from '../payout-flow/deadlines';

export async function closureFacts(
  tx: Pick<typeof db, 'select'>,
  claimIds: string[]
): Promise<Map<string, ClosureFacts>> {
  const facts = new Map<string, ClosureFacts>();
  if (!claimIds.length) return facts;
  for (const c of await tx
    .select({ id: claimsTable.id, status: claimsTable.status })
    .from(claimsTable)
    .where(inArray(claimsTable.id, claimIds)))
    facts.set(c.id, {
      status: c.status,
      withdrawnOn: null,
      paymentOpen: false,
      lastPaid: null,
    });
  const open = (claimId: string | null) => {
    const f = claimId && facts.get(claimId);
    if (f) f.paymentOpen = true;
  };
  const paid = (claimId: string | null, on: string | null) => {
    const f = claimId && facts.get(claimId);
    if (f && on && (!f.lastPaid || on > f.lastPaid)) f.lastPaid = on;
  };

  for (const w of await tx
    .select({
      claimId: contractWithdrawals.claimId,
      receivedAt: contractWithdrawals.receivedAt,
    })
    .from(contractWithdrawals)
    .where(
      and(
        inArray(contractWithdrawals.claimId, claimIds),
        isNull(contractWithdrawals.notEffectiveAt)
      )
    ))
    facts.get(w.claimId)!.withdrawnOn = todayBerlin(w.receivedAt);

  for (const l of await tx
    .select({
      claimId: payoutLines.claimId,
      kind: payoutLines.kind,
      status: payoutLines.status,
      paidOn: payoutLines.paidOn,
    })
    .from(payoutLines)
    .where(inArray(payoutLines.claimId, claimIds))) {
    if (l.status !== 'paid') open(l.claimId);
    if (l.kind === 'client') paid(l.claimId, l.paidOn);
  }
  for (const r of await tx
    .select({
      claimId: payoutReleases.claimId,
      status: payoutReleases.status,
      onwardOn: payoutReleases.onwardTransferDate,
    })
    .from(payoutReleases)
    .where(inArray(payoutReleases.claimId, claimIds))) {
    if (r.status === 'open') open(r.claimId);
    if (r.status !== 'cancelled') paid(r.claimId, r.onwardOn);
  }
  for (const c of await tx
    .select({
      claimId: payoutReleases.claimId,
      on: payoutConfirmations.transferDate,
    })
    .from(payoutConfirmations)
    .innerJoin(
      payoutReleases,
      eq(payoutReleases.id, payoutConfirmations.releaseId)
    )
    .where(
      and(
        inArray(payoutReleases.claimId, claimIds),
        isNull(payoutConfirmations.withdrawnAt)
      )
    ))
    paid(c.claimId, c.on);
  for (const r of await tx
    .select({ claimId: fundsReceipts.claimId })
    .from(fundsReceipts)
    .where(
      and(
        inArray(fundsReceipts.claimId, claimIds),
        isNull(fundsReceipts.releasedAt)
      )
    ))
    open(r.claimId);
  for (const t of await tx
    .select({ claimId: payoutTasks.claimId })
    .from(payoutTasks)
    .where(
      and(
        inArray(payoutTasks.claimId, claimIds),
        eq(payoutTasks.status, 'open')
      )
    ))
    open(t.claimId);
  // A question or an objection of the client to the decision.
  for (const i of await tx
    .select({ claimId: payoutCustomerInputs.claimId })
    .from(payoutCustomerInputs)
    .where(
      and(
        inArray(payoutCustomerInputs.claimId, claimIds),
        eq(payoutCustomerInputs.status, 'open')
      )
    ))
    open(i.claimId);
  return facts;
}
