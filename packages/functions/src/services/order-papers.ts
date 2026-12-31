/**
 * The identity step after the order (services/orders.ts): the client may
 * still say who certifies the A1002, download it and upload the certified
 * form once. The upload completes the step and puts the claim up for the
 * ATLAES check. A form already on file is replaced through a correction
 * request or by staff, as before.
 */

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import {
  claimsTable,
  claimWorkflowStates,
  type ClaimDocumentRole,
} from '../drizzle/schema/claims';
import { auditLogs } from '../drizzle/schema/shared';
import { confirmA1002Received } from './client-reminders/deliveries';
import { REFUSALS } from './identity-window/copy';
import { identityStepState } from './identity-window/state';
import { isOrderFirst, PAPERS_AFTER_ORDER, STEPS_AFTER_ORDER } from './orders';

type ClaimLike = {
  id: string;
  status: string | null;
  orderFlow?: string | null;
};

/**
 * Ordered, still going on, the certified A1002 is not on file, and the
 * client may prepare it now (services/identity-window): not while the claim
 * waits for its filing date or a reported change is being checked.
 */
export async function identityStepOpen(claim: ClaimLike): Promise<boolean> {
  return (await identityStepState(claim))?.phase === 'open';
}

/** The form or its upload was refused; the message is for the client. */
export class IdentityStepClosedError extends Error {}

/** Why the form and its upload are closed for now; null when they are not. */
export async function identityStepRefusal(
  claim: ClaimLike
): Promise<string | null> {
  // Before the order too: the form follows it.
  if (isOrderFirst(claim) && claim.status === 'draft') return REFUSALS.draft;
  const state = await identityStepState(claim);
  if (!state || state.phase === 'open') return null;
  return state.phase === 'waiting'
    ? REFUSALS.waiting(state.waiting!.contactOn)
    : REFUSALS[state.phase];
}

/** A save that holds the certifying authority and nothing else. */
export function isIdentityStepUpdate(data: object): boolean {
  const keys = Object.entries(data)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  return keys.length === 1 && keys[0] === 'identityCertifyingAuthority';
}

/**
 * A paper that follows the order is on the claim: its step is done. Called
 * by every route that attaches one (the client's identity step, a
 * correction request, "Replace a document"). Nothing for other roles.
 */
export async function markOrderPaperStep(
  tx: any,
  claim: { id: string; orderFlow?: string | null },
  role: string
): Promise<void> {
  if (!isOrderFirst(claim)) return;
  if (!(PAPERS_AFTER_ORDER as readonly string[]).includes(role)) return;
  const done = Object.fromEntries(STEPS_AFTER_ORDER.map((s) => [s, true]));
  await tx
    .update(claimsTable)
    .set({
      completedSteps: sql`coalesce(${claimsTable.completedSteps}, '{}'::jsonb) || ${JSON.stringify(done)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(eq(claimsTable.id, claim.id));
  // Loaded on use: that folder imports this file.
  const { syncReminderTasks } = await import('./client-reminders/follow-up');
  await syncReminderTasks(tx, claim.id, {
    actorId: null,
    reason: 'The document has arrived',
  });
}

/** The certified form arrived after the order. The upload itself stands. */
export async function onOrderPaperReceived(
  claimId: string,
  role: ClaimDocumentRole,
  by: { userId: string; documentId: string; fileName: string }
): Promise<void> {
  const details = {
    documentRole: role,
    documentId: by.documentId,
    fileName: by.fileName,
  };
  // Loaded on use: the requests import the check, which imports this file.
  const { answerWithOrderPaper } = await import('./client-requests/client');
  const tellTeam = await db.transaction(async (tx: any) => {
    const [row] = await tx
      .select({
        id: claimsTable.id,
        orderFlow: claimsTable.orderFlow,
        state: claimsTable.workflowState,
        status: claimsTable.status,
      })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (row) await markOrderPaperStep(tx, row, role);
    const state = row?.state ?? row?.status ?? 'submitted';
    await tx.insert(claimWorkflowStates).values({
      claimId,
      state,
      previousState: state,
      triggeredBy: 'user',
      metadata: { action: 'order_paper_received', ...details },
    });
    await tx.insert(auditLogs).values({
      userId: by.userId,
      action: 'claim_order_paper_received',
      resource: 'claim',
      resourceId: claimId,
      details,
    });
    return answerWithOrderPaper(tx, claimId, role, by);
  });
  await tellTeam();
  await startCheckIfComplete(claimId, 'user', by.userId);
}

/**
 * Puts an ordered claim up for the ATLAES check once its papers are
 * complete. Never throws: the daily job (ClaimReviewService.runDaily)
 * catches up on what failed here.
 */
export async function startCheckIfComplete(
  claimId: string,
  triggeredBy: 'user' | 'admin' | 'system',
  userId: string | null
): Promise<void> {
  try {
    const { ClaimReviewService } = await import('./claim-review');
    await ClaimReviewService.startWhenComplete(claimId, {
      triggeredBy,
      userId,
    });
  } catch (error) {
    logger.error('The ATLAES check was not started after the upload', {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

/** The client downloaded the prefilled A1002. */
export async function recordIdentityFormDownload(
  claimId: string,
  userId: string
): Promise<'recorded' | 'not_found' | 'closed'> {
  const [claim] = await db
    .select({
      id: claimsTable.id,
      status: claimsTable.status,
      orderFlow: claimsTable.orderFlow,
    })
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
    .limit(1);
  if (!claim) return 'not_found';
  // A draft in the old step order prepares the form before the submission.
  const oldDraft = claim.status === 'draft' && !isOrderFirst(claim);
  if (!oldDraft && !(await identityStepOpen(claim))) return 'closed';
  const now = new Date();
  await db
    .update(claimsTable)
    .set({ identityFormDownloadedAt: now, updatedAt: now })
    .where(eq(claimsTable.id, claimId));
  await confirmA1002Received(claimId, userId, now);
  return 'recorded';
}
