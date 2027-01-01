/**
 * "Disputed" on a possible duplicate (handover v1.2 ch. 07: "Only Anna or
 * Johannes may resolve a disputed duplicate, with recorded evidence and a
 * reason"). A case manager settles a clear one with evidence; one they
 * cannot settle is marked here, and from then on only a manager assigns or
 * dismisses it. The mark books nothing and cannot be taken back: the
 * manager's decision ends it.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  statementLines,
  type StatementLineRow,
} from '../../drizzle/schema/payout-queue';
import { PayoutFlowError } from '../payout-flow';
import { StatementImportService } from '.';
import { similarCredits } from './duplicates';
import { syncDuplicateTasks } from './duplicate-tasks';

/** The same credit marked twice is one mark: the first reason stays. */
export async function disputeDuplicate(input: {
  lineId: string;
  adminId: string;
  reason: string;
}): Promise<void> {
  const [line]: StatementLineRow[] = await db
    .select()
    .from(statementLines)
    .where(eq(statementLines.id, input.lineId))
    .limit(1);
  if (!line) throw new PayoutFlowError('Payment not found', 404);
  const waiting = ['unmatched', 'invalid'];
  if (!waiting.includes(line.status))
    throw new PayoutFlowError('This payment is already decided', 409);
  if (line.duplicateDisputedAt) return;
  const similar = (await similarCredits([line.id])).get(line.id) ?? [];
  if (
    !similar.length ||
    (await StatementImportService.onlyForCompanyPension(line))
  )
    throw new PayoutFlowError('This payment is not a possible duplicate', 409);
  await db.transaction(async (tx: any) => {
    const [marked] = await tx
      .update(statementLines)
      .set({
        duplicateDisputedAt: new Date(),
        duplicateDisputedBy: input.adminId,
        duplicateDisputeReason: input.reason,
        // No upload finishes a booking of it any more.
        bookingStartedAt: null,
      })
      .where(
        and(
          eq(statementLines.id, line.id),
          inArray(statementLines.status, waiting),
          isNull(statementLines.duplicateDisputedAt)
        )
      )
      .returning({ id: statementLines.id });
    if (!marked) {
      const [now] = await tx
        .select({ at: statementLines.duplicateDisputedAt })
        .from(statementLines)
        .where(eq(statementLines.id, line.id));
      if (now?.at) return;
      throw new PayoutFlowError('This payment is already decided', 409);
    }
    await tx.insert(auditLogs).values({
      userId: input.adminId,
      action: 'statement_line_disputed',
      resource: 'law_firm',
      resourceId: line.lawFirmId,
      details: {
        lineId: line.id,
        amount: line.amount,
        reason: input.reason,
        similarCredits: similar.map((c) => c.lineId),
      },
    });
  });
  await syncDuplicateTasks(input.adminId);
}
