/**
 * Who ended a rejected claim, for what the client is told about it. The
 * stop reason alone does not say: claims closed before it was recorded have
 * none, so the withdrawal on file and the workflow states count as well.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimWorkflowStates,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import { stoppedByClient, type ClaimCaseRow } from './case-columns';

/** 'ended': closed, and nothing on file says by whom. */
export type ClaimEnding = 'stopped' | 'closed' | 'ended';

export interface EndingEvidence {
  withdrawal?: {
    notEffectiveAt: Date | null;
    applicationAlreadySubmitted: boolean | null;
  };
  /** The latest change of the workflow state to 'rejected'. */
  rejection?: { triggeredBy: string | null; metadata: unknown };
}

/** Null while the claim is not rejected. */
export function claimEnding(
  row: Pick<ClaimCaseRow, 'status' | 'clientUpdateStopReason'>,
  { withdrawal, rejection }: EndingEvidence
): ClaimEnding | null {
  if (row.status !== 'rejected') return null;
  // A withdrawal before the submission closed the claim itself. A later one
  // did not, so it says nothing once staff recorded it as not effective.
  const withdrew =
    !!withdrawal &&
    (!withdrawal.notEffectiveAt || !withdrawal.applicationAlreadySubmitted);
  const action = (rejection?.metadata as { action?: string } | null)?.action;
  if (stoppedByClient(row) || withdrew || action === 'confirm_stop')
    return 'stopped';
  // The reason 'rejected' is only written when staff reject.
  if (
    rejection?.triggeredBy === 'admin' ||
    row.clientUpdateStopReason === 'rejected'
  )
    return 'closed';
  return 'ended';
}

/** `claimEnding` with its evidence; claims that are not rejected are left out. */
export async function claimEndings(
  rows: ClaimCaseRow[]
): Promise<Map<string, ClaimEnding>> {
  const out = new Map<string, ClaimEnding>();
  const rejected = rows.filter((r) => r.status === 'rejected');
  if (!rejected.length) return out;
  const ids = rejected.map((r) => r.id);
  const [withdrawals, states] = await Promise.all([
    db
      .select({
        claimId: contractWithdrawals.claimId,
        notEffectiveAt: contractWithdrawals.notEffectiveAt,
        applicationAlreadySubmitted:
          contractWithdrawals.applicationAlreadySubmitted,
      })
      .from(contractWithdrawals)
      .where(inArray(contractWithdrawals.claimId, ids)),
    db
      .select({
        claimId: claimWorkflowStates.claimId,
        triggeredBy: claimWorkflowStates.triggeredBy,
        metadata: claimWorkflowStates.metadata,
      })
      .from(claimWorkflowStates)
      .where(
        and(
          inArray(claimWorkflowStates.claimId, ids),
          eq(claimWorkflowStates.state, 'rejected'),
          // An update sent after the end says nothing about who ended it.
          sql`${claimWorkflowStates.metadata}->>'type' is distinct from 'client_update'`,
          // Nor does an entry staff added to a claim that was closed already.
          sql`${claimWorkflowStates.previousState} is distinct from 'rejected'`
        )
      )
      .orderBy(desc(claimWorkflowStates.createdAt)),
  ]);
  for (const row of rejected) {
    const ending = claimEnding(row, {
      withdrawal: withdrawals.find((w) => w.claimId === row.id),
      rejection: states.find((s) => s.claimId === row.id),
    });
    if (ending) out.set(row.id, ending);
  }
  return out;
}
