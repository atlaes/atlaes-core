/**
 * "Details needed" in the payment portal: the operator says what is missing,
 * the payout waits, and customer service answers on the claim. One staff
 * task per question. Nothing is mailed. An account number in the text is
 * removed: new bank details only come from the client's own instruction.
 */

import { and, eq, isNull } from 'drizzle-orm';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  summitfxQuestions,
  type SummitfxQuestion,
} from '../../drizzle/schema/summitfx';
import { db } from '../../utils/db';
import { taskDueDate } from '../../utils/staff-tasks';
import { claimCase } from '../client-updates/case-columns';
import { blankBankDetails } from '../old-process/bank-details';
import { OpsSettingsService } from '../ops-settings';
import { PayoutFlowError, PayoutFlowService, type Actor } from '../payout-flow';
import { todayBerlin } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  type Executor,
} from '../staff-tasks/store';
import { clientServiceOwner } from '../office-calls/client-proposal';

type By = { actorId: string | null; reason: string };

export const questionKey = (id: string) => `summitfx_question:${id}`;

/** Open while the question is, and still about what is to be paid. */
export function syncQuestionTask(
  exec: Executor,
  questionId: string,
  by: By
): Promise<void> {
  return guarded(exec, 'SummitFX question', { questionId }, async (tx) => {
    const [row] = await tx
      .select({ q: summitfxQuestions, r: payoutReleases, claim: claimCase })
      .from(summitfxQuestions)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, summitfxQuestions.releaseId)
      )
      .innerJoin(claimCase, eq(claimCase.id, summitfxQuestions.claimId))
      .where(eq(summitfxQuestions.id, questionId));
    const open =
      !!row &&
      !row.q.resolvedAt &&
      row.r.status !== 'cancelled' &&
      row.r.instructionVersion === row.q.instructionVersion &&
      !row.r.onwardTransferDate;
    if (!open) {
      await closeForSource(tx, { dedupeKeys: [questionKey(questionId)] }, by);
      return;
    }
    const { closures } = await OpsSettingsService.forStaffTasks(tx);
    await insertTask(tx, {
      claimId: row.q.claimId,
      type: 'provider_details',
      title: `SummitFX needs details for payout ${row.r.id.slice(0, 8)}`,
      detail: `${row.q.message}\nThe payment waits for your answer. New bank details only come from the client's own payment instruction.`,
      priority: 'urgent',
      ownerId: await eligibleOwner(
        tx,
        'provider_details',
        await clientServiceOwner(tx, row.claim, null)
      ),
      dueDate: taskDueDate('provider_details', todayBerlin(), closures),
      source: { type: 'summitfx_question', id: questionId },
      dedupeKey: questionKey(questionId),
      createdBy: by.actorId,
      rule: 'summitfx_question',
    });
  });
}

/** Repeating the answer changes nothing. */
export async function answerQuestion(
  claimId: string,
  questionId: string,
  text: string,
  actor: Actor
): Promise<{ answered: boolean }> {
  const answer = blankBankDetails(text.trim());
  if (!answer) throw new PayoutFlowError('Enter the answer for SummitFX');
  return db.transaction(async (tx: any) => {
    const [saved]: SummitfxQuestion[] = await tx
      .update(summitfxQuestions)
      .set({ answer, resolvedBy: actor.id, resolvedAt: new Date() })
      .where(
        and(
          eq(summitfxQuestions.id, questionId),
          eq(summitfxQuestions.claimId, claimId),
          isNull(summitfxQuestions.resolvedAt)
        )
      )
      .returning();
    if (!saved) {
      const [known] = await tx
        .select({ id: summitfxQuestions.id })
        .from(summitfxQuestions)
        .where(
          and(
            eq(summitfxQuestions.id, questionId),
            eq(summitfxQuestions.claimId, claimId)
          )
        );
      if (!known) throw new PayoutFlowError('Question not found', 404);
      return { answered: false };
    }
    await PayoutFlowService.audit(
      actor,
      'summitfx_question_answered',
      claimId,
      { releaseId: saved.releaseId, questionId },
      tx
    );
    await syncQuestionTask(tx, questionId, {
      actorId: actor.id,
      reason: 'Answered',
    });
    return { answered: true };
  });
}
