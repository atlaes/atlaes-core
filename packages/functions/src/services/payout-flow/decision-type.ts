/**
 * Is this document a refund decision? Handover v1.2, ch. 05 and 06: a
 * rejection must never be published as a decision, but one negative sentence
 * must not lock out a genuine one either. The block is the default; staff
 * can override it with a written reason, which is kept on the timeline and
 * in the audit log.
 */
import { auditLogs } from '../../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { StaffRolesService } from '../staff-roles';
import { PayoutFlowError, type Actor } from './index';

type ClaimRow = typeof claimsTable.$inferSelect;

export interface DecisionTypeEvidence {
  /** The keyword class of the DRV letter; null for a direct upload. */
  letterType?: string | null;
  /** The extraction's answer; null = off, failed or unclear. */
  read: boolean | null | undefined;
  /** Staff read the document: it grants the refund. */
  confirmed?: boolean;
  /** "This is a refund decision after all": why. */
  overrideReason?: string | null;
}

/** Who may overrule the block: managers (utils/staff-roles.ts). */
export function canOverrideDecisionType(actor: Actor): Promise<boolean> {
  return StaffRolesService.staffCan(actor.id, 'decision.override_type');
}

/**
 * Throws unless the document may become a refund decision. Returns whether
 * that took an override, which the caller then logs. The extraction only
 * counts for GPR: it does not know VBL or bAV letters. Reads the staff role,
 * so call it outside a transaction.
 */
export async function checkDecisionType(
  claim: ClaimRow,
  e: DecisionTypeEvidence,
  actor: Actor
): Promise<{ overridden: boolean }> {
  const drv = resolveCaseType(claim) === 'drv_refund';
  const reason = e.overrideReason?.trim();
  if (e.letterType === 'rejection' || (drv && e.read === false)) {
    if (!reason)
      throw new PayoutFlowError(
        'This document does not read as a refund decision, so it was not recorded. If it is a rejection or a request, do not record it: use "Mark handled" or "Notify client" on a DRV letter, or "Reject this upload" on a client upload. If it does grant the refund, use "This is a refund decision after all" and give the reason.',
        409,
        'not_a_refund_decision'
      );
    if (!(await canOverrideDecisionType(actor)))
      throw new PayoutFlowError(
        'You may not overrule the letter type; ask a manager',
        403,
        'override_not_allowed'
      );
    return { overridden: true };
  }
  // A written reason covers the plain confirmation as well.
  if (drv && e.read !== true && !e.confirmed && !reason)
    throw new PayoutFlowError(
      'We could not tell from the text whether this is a refund decision. Open the document and confirm that it grants the refund.',
      409,
      'decision_type_unconfirmed'
    );
  return { overridden: false };
}

/** How staff settled the type, for the audit row of the decision. */
export function typeAudit(
  e: Omit<DecisionTypeEvidence, 'letterType'>,
  overridden: boolean
): Record<string, unknown> {
  const reason = e.overrideReason?.trim() || null;
  return {
    isRefundDecision: e.read ?? null,
    // A written reason is a confirmation too, also when nothing was blocked.
    confirmedByStaff: !!e.confirmed || !!reason,
    confirmedThrough: reason ? 'written_reason' : e.confirmed ? 'tick' : null,
    typeReason: reason,
    typeOverridden: overridden,
  };
}

/**
 * A payout event on the claim timeline, with its audit row. Runs on the
 * caller's transaction, so the event and what it records stand together.
 */
export async function logDecisionEvent(
  tx: any,
  claim: ClaimRow,
  action: 'decision_type_overridden' | 'decision_upload_rejected',
  reason: string,
  actor: Actor,
  details: Record<string, unknown>
): Promise<void> {
  await tx.insert(claimWorkflowStates).values({
    claimId: claim.id,
    state: claim.status,
    previousState: claim.status,
    triggeredBy: 'admin',
    metadata: { action, note: reason, adminUserId: actor.id, ...details },
  });
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'claim',
    resourceId: claim.id,
    details: { reason, ...details },
  });
}
