/**
 * A payment to the client that came back (launch handover v1.2 ch. 09).
 * GPR escrow payouts only.
 *
 *   record     the law firm (it takes its transfer back in the portal) or a
 *              case worker: a hold on this release at once, the same stop as
 *              a bank change. The first transfer is kept as it was.
 *   check      where the money is, how much of it, and on what evidence.
 *   authorise  manager only, after a check of the bank details in force. The
 *              transfer is then back in the law firm's queue, or open for
 *              SummitFX; a person sends it. The platform never does.
 *   close      manager only: it never left, it had not come back, or the law
 *              firm had already sent it again.
 *   endFor     within another action, and nothing is sent again: the payout
 *              is taken off the case (wrong-assignment.ts `moneyBack`), or a
 *              sender who paid twice has the money back (`toSender`).
 *
 * What came back is sent again, not more: charges are the client's, unless
 * ATLAES caused the return. Then the client gets the full amount, once
 * ATLAES's money for the difference is with the law firm. Another bank
 * account goes through bank-change.ts first; both holds have to end.
 */

import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
  type PayoutReturn,
  type ReturnFollowUp,
  type ReturnLocation,
  type ReturnedTransfer,
} from '../../drizzle/schema/payout-holds';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { users } from '../../drizzle/schema/shared';
import { forbiddenMessage } from '../../utils/staff-roles';
import { PayoutEmailService } from '../payout-emails';
import { claimPayoutColumns } from '../payout-queue/claim-columns';
import { stripPartReference } from '../payout-queue/lines';
import { StaffRolesService } from '../staff-roles';
import { StaffTaskSources } from '../staff-tasks/sources';
import { lockRelease } from './bank-change';
import { PayoutConfirmationService } from './confirmations';
import { isIsoDate, todayBerlin, type IsoDate } from './deadlines';
import { clientDueCents, signedCents } from './due';
import { PayoutMissingService } from './missing-payment';
import { isStoppedByAssignment, readinessGated } from './readiness';
import { clearHeldAt } from './release-holds';
import {
  authoriseProblem,
  authorisedCents,
  checkProblem,
  missingCents,
  mistakeProblem,
  notBackProblem,
  notSentProblem,
  sentAgainProblem,
  shortfallCents,
  type ReturnCheck,
} from './return-rules';
import { PayoutSummaryService } from './summary';
import { recordedTwice } from '../old-process/blocks';
import { showTask, WrongAssignmentService } from './wrong-assignment';
import { PayoutFlowError, PayoutFlowService, type Actor } from './index';

const cents = (v: string | number | null) => Math.round(Number(v ?? 0) * 100);
const eur = (c: number) => (c / 100).toFixed(2);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const refuse = (message: string, code: string) =>
  new PayoutFlowError(message, 409, code);

const taskKey = (id: string, step: 'check' | 'authorise') =>
  `payment_returned:${id}:${step}`;

export interface ReturnView {
  id: string;
  leg: PayoutReturn['leg'];
  source: PayoutReturn['source'];
  reason: string;
  recordedAt: string;
  recordedBy: string | null;
  sentEur: number;
  transfers: { part: number; parts: number; amountEur: number; on: string }[];
  onward: { amount: number | null; currency: string | null; on: string } | null;
  location: ReturnLocation | null;
  returned: { amount: number; currency: string; on: string | null } | null;
  /** Not back: sent less returned (euro transfers only). */
  chargesEur: number | null;
  evidence: string | null;
  atlaesError: boolean;
  checkedAt: string | null;
  checkedBy: string | null;
  coverOn: string | null;
  retryEur: number | null;
  outcome: PayoutReturn['outcome'];
  note: string | null;
  closedAt: string | null;
  closedBy: string | null;
}

export interface ReturnedPaymentView {
  open: ReturnView | null;
  history: ReturnView[];
  instructionVersion: number;
  /** Transfers that can be recorded as returned now. */
  returnable: { lineId: string | null; label: string }[];
  /** What a new transfer would be, from the check. */
  proposedEur: number | null;
  /** What the client signed for in the instruction in force. */
  signedEur: number | null;
  /** Why the step is not possible now, in words for staff; null = it is. */
  blocked: {
    authorise: string | null;
    notSent: string | null;
    mistake: string | null;
    sentAgain: string | null;
  };
}

type Locked = Awaited<ReturnType<typeof lockRelease>>;

const openReturn = async (
  tx: any,
  releaseId: string
): Promise<PayoutReturn | null> =>
  (
    await tx
      .select()
      .from(payoutReturns)
      .where(
        and(
          eq(payoutReturns.releaseId, releaseId),
          isNull(payoutReturns.closedAt)
        )
      )
      .limit(1)
  )[0] ?? null;

/** The lines of the queue it is about; none are left after a bank change. */
const queueLines = (lines: Locked['lines'], row: PayoutReturn) =>
  lines.filter(
    (l) =>
      l.kind === 'client' &&
      (row.leg === 'onward' || row.transfers.some((t) => t.lineId === l.id))
  );

/** What the rules need to know about a locked or listed release. */
function facts(
  s: Pick<Locked, 'release' | 'claim' | 'lines' | 'holds' | 'risk'>,
  row: PayoutReturn
) {
  const mine = queueLines(s.lines, row);
  return {
    signed: s.release.status === 'signed',
    assignmentStopped: isStoppedByAssignment(s.release),
    otherHold: s.holds.some((h) => !h.liftedAt && h.id !== row.holdId),
    claimHeld: !!s.claim.payoutHoldAt,
    reviewOpen:
      !!s.claim.payoutDetailsReviewRequired ||
      (s.release.reviewRequired && !s.release.reviewClearedAt),
    risk: s.risk,
    /** The returned transfers are still lines of the queue. */
    linesKept: mine.length > 0,
    linesOpen: mine.length > 0 && mine.every((l) => l.status === 'open'),
    linesPaid: mine.length > 0 && mine.every((l) => l.status === 'paid'),
    changedInstruction: s.release.instructionVersion !== row.instructionVersion,
    signedCents: signedCents(s.release),
    dueCents: clientDueCents(s.release),
  };
}

export class ReturnedPaymentService {
  /**
   * The payment came back: stop the release now and keep the first transfer
   * on record. Repeating it returns the open record; naming another part
   * that came back adds it.
   */
  static async record(
    claimId: string,
    releaseId: string,
    input: {
      reason: string;
      lineId?: string | null;
      source?: 'staff' | 'firm';
    },
    actor: Actor
  ): Promise<{ returnId: string; created: boolean }> {
    const reason = input.reason.trim();
    if (!reason) throw new PayoutFlowError('Enter what happened');
    const done = await db.transaction(async (tx: any) => {
      const s = await lockRelease(tx, claimId, releaseId);
      const { release, claim, lines } = s;
      const current = await openReturn(tx, releaseId);
      if (release.status !== 'signed' && !current)
        throw refuse('This payout has not been sent yet.', 'not_sent');
      const client = lines.filter((l) => l.kind === 'client');
      const paid = client.filter((l) => l.status === 'paid');
      const onward = release.route === 'B' && !!release.onwardTransferDate;
      if (onward && input.lineId)
        throw refuse(
          'SummitFX has already paid the client from this transfer.',
          'onward_sent'
        );
      const known = current?.transfers.some((t) => t.lineId === input.lineId);
      if (current && (!input.lineId || known || onward))
        return { returnId: current.id, created: false, stopped: null };
      const line = onward
        ? null
        : input.lineId
          ? paid.find((l) => l.id === input.lineId)
          : paid[paid.length - 1];
      if (!onward && !line)
        throw refuse(
          'No transfer to the client is recorded as sent.',
          'not_sent'
        );

      // Before the line is open again: where the sender paid twice, nothing
      // is sent again until a manager decided that (wrong-assignment.ts).
      const stopped = await WrongAssignmentService.stopReturned(
        tx,
        claimId,
        releaseId,
        actor
      );
      const now = new Date();
      let holdId = current?.holdId ?? null;
      if (!holdId) {
        const [hold] = await tx
          .insert(payoutReleaseHolds)
          .values({
            claimId,
            releaseId,
            kind: 'returned_payment',
            reason: `The payment came back: ${reason}`,
            execution: 'not_started',
            placedBy: actor.id,
            placedAt: now,
          })
          .returning();
        holdId = hold.id as string;
      }
      const snapshot: ReturnedTransfer[] = (onward ? paid : [line!]).map(
        (l) => ({
          lineId: l.id,
          part: l.part,
          parts: l.parts,
          amount: l.amount,
          paidOn: l.paidOn!,
          paidBy: l.paidBy,
          paidAt: iso(l.paidAt),
        })
      );
      const transfers = [...(current?.transfers ?? []), ...snapshot];
      const sentEur = eur(transfers.reduce((n, t) => n + cents(t.amount), 0));
      let id = current?.id ?? null;
      if (id)
        // Another part: the check has to cover it too.
        await tx
          .update(payoutReturns)
          .set({ transfers, sentEur, checkedAt: null, checkedBy: null })
          .where(eq(payoutReturns.id, id));
      else {
        const [paidOut] = await tx
          .select({ at: claimPayoutColumns.paidOutAt })
          .from(claimPayoutColumns)
          .where(eq(claimPayoutColumns.id, claimId));
        const [row] = await tx
          .insert(payoutReturns)
          .values({
            claimId,
            releaseId,
            holdId,
            leg: onward ? 'onward' : 'line',
            instructionVersion: release.instructionVersion,
            transfers,
            sentEur,
            onward: onward
              ? {
                  amount: release.onwardAmount,
                  currency: release.onwardCurrency,
                  date: release.onwardTransferDate!,
                }
              : null,
            prior: {
              receiptStatus: release.receiptStatus,
              receiptStatusAt: iso(release.receiptStatusAt),
              expectedArrival: release.expectedArrivalDate,
              paidOutAt: iso(paidOut?.at ?? null),
            },
            source: input.source ?? 'staff',
            reason,
            recordedBy: actor.id,
            recordedAt: now,
          })
          .returning();
        id = row.id as string;
      }
      await this.saveShortfall(tx, releaseId);
      if (line)
        await tx
          .update(payoutLines)
          .set({ status: 'open', paidOn: null, paidBy: null, paidAt: null })
          .where(eq(payoutLines.id, line.id));
      await tx
        .update(payoutReleases)
        .set({
          heldAt: release.heldAt ?? now,
          receiptStatus: 'not_received',
          receiptStatusAt:
            release.receiptStatus === 'not_received'
              ? release.receiptStatusAt
              : now,
          expectedArrivalDate: null,
          ...(onward
            ? {
                onwardAmount: null,
                onwardCurrency: null,
                onwardTransferDate: null,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(payoutReleases.id, releaseId));
      await tx
        .update(claimPayoutColumns)
        .set({ paidOutAt: null, updatedAt: now })
        .where(eq(claimPayoutColumns.id, claim.id));
      await PayoutFlowService.audit(
        actor,
        'payout_return_recorded',
        claimId,
        {
          releaseId,
          returnId: id,
          holdId,
          source: input.source ?? 'staff',
          reason,
          transfers: snapshot,
          ...(onward
            ? {
                amount: release.onwardAmount,
                currency: release.onwardCurrency,
                transferDate: release.onwardTransferDate,
              }
            : {}),
        },
        tx
      );
      await this.owe(
        tx,
        id!,
        'recorded',
        `Payment returned, recorded by ${input.source === 'firm' ? 'the law firm' : 'customer service'} — ${reason}`,
        actor.id
      );
      return { returnId: id!, created: true, stopped };
    });
    await showTask(done.stopped);
    // Also on a repeat: the first try may have stopped half way.
    await this.settle(done.returnId);
    if (done.created) await PayoutEmailService.run(claimId);
    return { returnId: done.returnId, created: done.created };
  }

  /** Where the money is and how much came back; can be corrected. */
  static async check(
    claimId: string,
    releaseId: string,
    input: ReturnCheck,
    actor: Actor
  ): Promise<void> {
    const evidence = input.evidence.trim();
    const returnId = await db.transaction(async (tx: any) => {
      const s = await lockRelease(tx, claimId, releaseId);
      const current = await openReturn(tx, releaseId);
      if (!current) throw refuse('No returned payment is open.', 'no_return');
      if (input.returnedOn && !isIsoDate(input.returnedOn))
        throw new PayoutFlowError('Invalid date');
      const problem = checkProblem(current, input, todayBerlin());
      if (problem) throw new PayoutFlowError(problem);
      const now = new Date();
      // SummitFX paid the euros back to the law firm: one new transfer to
      // SummitFX replaces the earlier ones, once it is authorised.
      if (
        current.leg === 'onward' &&
        input.location === 'law_firm' &&
        current.location !== 'law_firm'
      ) {
        const paid = s.lines.filter(
          (l) => l.kind === 'client' && l.status === 'paid'
        );
        const [first, ...rest] = paid;
        if (rest.length)
          await tx.delete(payoutLines).where(
            inArray(
              payoutLines.id,
              rest.map((l) => l.id)
            )
          );
        if (first)
          await tx
            .update(payoutLines)
            .set({
              status: 'open',
              paidOn: null,
              paidBy: null,
              paidAt: null,
              plannedOn: null,
              part: 1,
              parts: 1,
              amount: current.sentEur,
              reference: stripPartReference(first.reference),
            })
            .where(eq(payoutLines.id, first.id));
      }
      const [saved] = await tx
        .update(payoutReturns)
        .set({
          location: input.location,
          returnedAmount:
            input.returnedAmount === null
              ? null
              : input.returnedAmount.toFixed(2),
          returnedCurrency:
            input.returnedAmount === null
              ? null
              : (input.returnedCurrency ?? 'EUR').toUpperCase(),
          returnedOn: input.returnedOn,
          evidence,
          atlaesError: input.atlaesError,
          checkedBy: actor.id,
          checkedAt: now,
        })
        .where(eq(payoutReturns.id, current.id))
        .returning();
      await this.saveShortfall(tx, releaseId);
      await PayoutFlowService.audit(
        actor,
        'payout_return_checked',
        claimId,
        { releaseId, returnId: current.id, ...input, evidence },
        tx
      );
      await this.owe(tx, current.id, 'checked', checkText(saved), actor.id);
      return current.id;
    });
    await this.settle(returnId);
    await PayoutEmailService.run(claimId);
  }

  /**
   * A manager lets the payment be sent again. `seen` is what the page
   * showed. Repeating it changes nothing.
   */
  static async authorise(
    claimId: string,
    releaseId: string,
    input: {
      note: string;
      /** The bank details in force were checked. */
      bankDetailsChecked: true;
      coverOn?: IsoDate | null;
      seen: { returnId: string; instructionVersion: number; retryEur: number };
    },
    actor: Actor
  ): Promise<{ authorised: boolean; retryEur: number }> {
    const note = input.note.trim();
    if (!note) throw new PayoutFlowError('Enter what you checked');
    if (!input.bankDetailsChecked)
      throw new PayoutFlowError('Confirm that you checked the bank details');
    const coverOn = input.coverOn || null;
    if (coverOn && (!isIsoDate(coverOn) || coverOn > todayBerlin()))
      throw new PayoutFlowError(
        'Enter the day the law firm received the difference, not a later one'
      );
    const result = await db.transaction(async (tx: any) => {
      const s = await lockRelease(tx, claimId, releaseId);
      const row = await this.byId(tx, releaseId, input.seen.returnId);
      if (s.release.status === 'cancelled')
        throw refuse(
          'This payout is cancelled. Nothing of it is sent again.',
          'authorise_not_possible'
        );
      if (row.outcome === 'to_sender')
        throw refuse(
          'This money went back to the sender. Nothing of it is sent again.',
          'authorise_not_possible'
        );
      if (row.closedAt)
        return { row, authorised: false, retry: cents(row.retryEur) };
      if (s.release.instructionVersion !== input.seen.instructionVersion)
        throw refuse(
          'The payment instruction has changed since you opened this page. Reload it and check the new one.',
          'instruction_changed'
        );
      const f = facts(s, row);
      const problem = authoriseProblem(row, f, coverOn);
      if (problem) throw refuse(problem, 'authorise_not_possible');
      const retry = authorisedCents(row, f);
      if (retry !== cents(input.seen.retryEur))
        throw refuse(
          'The amount has changed since you opened this page. Reload it.',
          'amount_changed'
        );
      // The new transfer is what came back. After a bank change the lines
      // are gone; the queue then creates them from the same figures.
      if (row.location === 'law_firm' && f.linesKept) {
        let left = shortfallCents(row);
        for (const line of queueLines(s.lines, row).reverse()) {
          if (!left) break;
          const take = Math.min(left, cents(line.amount) - 1);
          left -= take;
          await tx
            .update(payoutLines)
            .set({ amount: eur(cents(line.amount) - take) })
            .where(eq(payoutLines.id, line.id));
        }
        if (left)
          throw refuse('The amount to send again is too small.', 'too_small');
      }
      await this.end(tx, row, {
        outcome: 'retry',
        note,
        actor,
        coverOn,
        retryEur: eur(retry),
      });
      await clearHeldAt(tx, releaseId);
      await PayoutFlowService.audit(
        actor,
        'payout_return_authorised',
        claimId,
        {
          releaseId,
          returnId: row.id,
          note,
          sentEur: row.sentEur,
          retryEur: eur(retry),
          atlaesError: row.atlaesError,
          coverOn,
          instructionVersion: s.release.instructionVersion,
          documentNumber: s.release.zeDocumentNumber,
        },
        tx
      );
      await this.owe(
        tx,
        row.id,
        'ended',
        row.location === 'summitfx'
          ? 'New payment by SummitFX authorised. Record it once SummitFX confirms it.'
          : `New transfer of EUR ${eur(retry)} authorised; the law firm sends it.`,
        actor.id
      );
      return { row, authorised: true, retry };
    });
    await this.settle(result.row.id);
    if (result.authorised) await PayoutEmailService.run(claimId);
    return { authorised: result.authorised, retryEur: result.retry / 100 };
  }

  /** The case ends without a new authority (see RETURN_OUTCOMES). */
  static async close(
    claimId: string,
    releaseId: string,
    input: {
      outcome: 'not_sent' | 'mistake' | 'sent_again';
      note: string;
      seen: { returnId: string };
    },
    actor: Actor
  ): Promise<{ closed: boolean }> {
    const note = input.note.trim();
    if (!note) throw new PayoutFlowError('Enter what you checked');
    const result = await db.transaction(async (tx: any) => {
      const s = await lockRelease(tx, claimId, releaseId);
      const row = await this.byId(tx, releaseId, input.seen.returnId);
      if (row.closedAt) return { row, closed: false };
      const problem = {
        not_sent: notSentProblem,
        mistake: mistakeProblem,
        sent_again: sentAgainProblem,
      }[input.outcome](row, facts(s, row));
      if (problem) throw refuse(problem, 'close_not_possible');
      const now = new Date();
      const set: Partial<typeof payoutReleases.$inferInsert> = {};
      if (input.outcome === 'mistake') {
        if (row.leg === 'line')
          for (const t of row.transfers)
            await tx
              .update(payoutLines)
              .set({
                status: 'paid',
                paidOn: t.paidOn,
                paidBy: t.paidBy,
                paidAt: t.paidAt ? new Date(t.paidAt) : now,
              })
              .where(eq(payoutLines.id, t.lineId));
        else if (row.onward)
          Object.assign(set, {
            onwardAmount: row.onward.amount,
            onwardCurrency: row.onward.currency,
            onwardTransferDate: row.onward.date,
          });
        const prior = row.prior;
        Object.assign(set, {
          receiptStatus: prior?.receiptStatus ?? null,
          receiptStatusAt: prior?.receiptStatusAt
            ? new Date(prior.receiptStatusAt)
            : null,
          expectedArrivalDate: prior?.expectedArrival ?? null,
        });
        if (prior?.paidOutAt)
          await tx
            .update(claimPayoutColumns)
            .set({ paidOutAt: new Date(prior.paidOutAt), updatedAt: now })
            .where(eq(claimPayoutColumns.id, claimId));
        await this.restoreNotices(tx, releaseId);
      }
      await this.end(tx, row, { outcome: input.outcome, note, actor });
      await clearHeldAt(tx, releaseId, set);
      await this.saveShortfall(tx, releaseId);
      await PayoutFlowService.audit(
        actor,
        'payout_return_closed',
        claimId,
        { releaseId, returnId: row.id, outcome: input.outcome, note },
        tx
      );
      await this.owe(
        tx,
        row.id,
        'ended',
        {
          not_sent: 'The transfer had not left; it is open again.',
          mistake:
            'The payment had not come back; the first record is restored.',
          sent_again: 'The law firm had already sent the payment again.',
        }[input.outcome] + ` — ${note}`,
        actor.id
      );
      return { row, closed: true };
    });
    await this.settle(result.row.id);
    if (result.closed) await PayoutEmailService.run(claimId);
    return { closed: result.closed };
  }

  /**
   * Ends an open return for good, with its tasks, in the transaction of the
   * action it belongs to. The payout stays stopped by its assignment. The
   * caller runs `settle` afterwards.
   */
  static async endFor(
    tx: any,
    row: PayoutReturn,
    x: { outcome: 'cancelled' | 'to_sender'; note: string },
    actor: Actor
  ): Promise<void> {
    const { claimId, releaseId } = row;
    await this.end(tx, row, { ...x, actor });
    await clearHeldAt(tx, releaseId);
    await this.saveShortfall(tx, releaseId);
    for (const step of ['check', 'authorise'] as const)
      await this.endTask(claimId, row.id, step, actor.id, x.note, tx);
    await PayoutFlowService.audit(
      actor,
      'payout_return_closed',
      claimId,
      { releaseId, returnId: row.id, ...x },
      tx
    );
    await this.owe(
      tx,
      row.id,
      'ended',
      `${
        x.outcome === 'cancelled'
          ? 'All of it came back; the payout was taken off this case.'
          : 'The money went back to the sender, who had paid twice.'
      } — ${x.note}`,
      actor.id
    );
  }

  /**
   * The task "Paid twice by the sender" is done: the money that came back is
   * with the sender. Takes the locks of the release first; the caller then
   * closes the task in the same transaction and runs `settle` with the id.
   * Null when no return is open. A manager's, like every end of a return,
   * and only once all of it was back with the law firm.
   */
  static async toSender(
    tx: any,
    claimId: string,
    releaseId: string,
    note: string | null,
    actor: Actor
  ): Promise<string | null> {
    const { release } = await lockRelease(tx, claimId, releaseId);
    const row = await openReturn(tx, releaseId);
    if (!row || release.status === 'cancelled') return null;
    if (!(await StaffRolesService.staffCan(actor.id, 'payout_hold.release')))
      throw new PayoutFlowError(
        forbiddenMessage('payout_hold.release'),
        403,
        'manager_only'
      );
    const notBack = notBackProblem(row);
    if (notBack) throw refuse(notBack, 'return_unchecked');
    const missing = missingCents(row);
    if (missing > 0)
      throw refuse(
        `EUR ${eur(missing)} of the returned payment is still missing at the law firm. The return and this task stay open. Once the rest is there, correct the amount under “Returned payment”, then complete the task.`,
        'return_short'
      );
    if (!note?.trim())
      throw new PayoutFlowError(
        'Enter how and when the money went back to the sender.',
        400,
        'reason_required'
      );
    // It is stopped already; ending the return must never open it.
    await WrongAssignmentService.stopIn(
      tx,
      claimId,
      releaseId,
      { kind: 'old_process', reason: 'Paid twice by the sender.' },
      actor
    );
    await this.endFor(
      tx,
      row,
      { outcome: 'to_sender', note: note.trim() },
      actor
    );
    return row.id;
  }

  /**
   * The task "Paid twice by the sender" was completed before this payment
   * came back: it opens again, because this money goes to the sender too.
   */
  private static async reopenSenderTask(row: PayoutReturn): Promise<void> {
    const { claimId, releaseId } = row;
    const opened = await db.transaction(async (tx: any) => {
      await lockRelease(tx, claimId, releaseId);
      if ((await openReturn(tx, releaseId))?.id !== row.id) return false;
      if (!(await recordedTwice(tx, releaseId))) return false;
      const tasks: (typeof payoutTasks.$inferSelect)[] = await tx
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.releaseId, releaseId),
            eq(payoutTasks.kind, 'return_to_sender')
          )
        )
        .orderBy(desc(payoutTasks.createdAt));
      const [task] = tasks;
      if (!task || tasks.some((t) => t.status === 'open')) return false;
      await tx
        .update(payoutTasks)
        .set({
          status: 'open',
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null,
          detail:
            `${task.detail ?? ''} Open again: a payment to the client came back after this task was completed${
              task.resolutionNote ? ` (“${task.resolutionNote}”)` : ''
            }. This money goes to the sender as well. Check under “Returned payment” how much of it is with the law firm.`.trim(),
        })
        .where(eq(payoutTasks.id, task.id));
      return true;
    });
    if (opened) await StaffTaskSources.payoutAlertsChanged(db, claimId);
  }

  /** For staff: one entry per signed or reopened release of the claim. */
  static async views(
    claimId: string
  ): Promise<Record<string, ReturnedPaymentView>> {
    const claim = await PayoutFlowService.getClaim(claimId);
    if (!readinessGated(claim)) return {};
    const [releases, lines, holds, rows] = await Promise.all([
      PayoutFlowService.releases(claimId),
      db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.claimId, claimId))
        .orderBy(asc(payoutLines.part)),
      db
        .select()
        .from(payoutReleaseHolds)
        .where(eq(payoutReleaseHolds.claimId, claimId)),
      db
        .select()
        .from(payoutReturns)
        .where(eq(payoutReturns.claimId, claimId))
        .orderBy(desc(payoutReturns.recordedAt)),
    ]);
    const { doublePaymentRisk, openTransferReports } =
      await import('./release-holds');
    const reports = await openTransferReports(releases.map((r) => r.id));
    const ids = [
      ...new Set(
        rows
          .flatMap((r) => [r.recordedBy, r.checkedBy, r.closedBy])
          .filter((x): x is string => !!x)
      ),
    ];
    const names = new Map(
      ids.length
        ? (
            await db
              .select({ id: users.id, email: users.email })
              .from(users)
              .where(inArray(users.id, ids))
          ).map((u) => [u.id, u.email])
        : []
    );
    const by = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    const out: Record<string, ReturnedPaymentView> = {};
    for (const r of releases) {
      if (r.status === 'cancelled') continue;
      const own = rows.filter((x) => x.releaseId === r.id);
      const open = own.find((x) => !x.closedAt) ?? null;
      const mine = lines.filter((l) => l.payoutReleaseId === r.id);
      const ownHolds = holds.filter((h) => h.releaseId === r.id);
      const f = open
        ? facts(
            {
              release: r,
              claim,
              lines: mine,
              holds: ownHolds,
              risk: doublePaymentRisk(
                ownHolds,
                reports.filter((x) => x.releaseId === r.id).length
              ),
            },
            open
          )
        : null;
      const none = 'No returned payment is open.';
      const signed = signedCents(r);
      out[r.id] = {
        open: open ? viewOf(open, by) : null,
        history: own.filter((x) => x.closedAt).map((x) => viewOf(x, by)),
        instructionVersion: r.instructionVersion,
        returnable:
          r.status !== 'signed'
            ? []
            : r.route === 'B' && r.onwardTransferDate
              ? [
                  {
                    lineId: null,
                    label:
                      `${r.onwardCurrency ?? ''} ${r.onwardAmount ?? ''} by SummitFX on ${r.onwardTransferDate}`.trim(),
                  },
                ]
              : mine
                  .filter((l) => l.kind === 'client' && l.status === 'paid')
                  .map((l) => ({
                    lineId: l.id,
                    label: `EUR ${l.amount} on ${l.paidOn}${l.parts > 1 ? ` (transfer ${l.part} of ${l.parts})` : ''}`,
                  })),
        proposedEur:
          open?.checkedAt && open.location !== 'unknown'
            ? authorisedCents(open, f!) / 100
            : null,
        signedEur: signed === null ? null : signed / 100,
        blocked: {
          // The day ATLAES's money arrived is asked for in the form.
          authorise:
            open && f ? authoriseProblem(open, f, todayBerlin()) : none,
          notSent: open && f ? notSentProblem(open, f) : none,
          mistake: open && f ? mistakeProblem(open, f) : none,
          sentAgain: open && f ? sentAgainProblem(open, f) : none,
        },
      };
    }
    return out;
  }

  // ---------------------------------------------------------------- parts

  private static async byId(
    tx: any,
    releaseId: string,
    id: string
  ): Promise<PayoutReturn> {
    const [row] = await tx
      .select()
      .from(payoutReturns)
      .where(
        and(eq(payoutReturns.id, id), eq(payoutReturns.releaseId, releaseId))
      )
      .limit(1);
    if (!row) throw new PayoutFlowError('Returned payment not found', 404);
    return row;
  }

  /**
   * What is missing goes on the release as soon as it is known, before the
   * client signs again. A signature that is under way then fails.
   */
  private static async saveShortfall(
    tx: any,
    releaseId: string
  ): Promise<void> {
    const rows: PayoutReturn[] = await tx
      .select()
      .from(payoutReturns)
      .where(eq(payoutReturns.releaseId, releaseId));
    await tx
      .update(payoutReleases)
      .set({
        returnShortfallEur: eur(
          rows.reduce((n, r) => n + shortfallCents(r), 0)
        ),
        updatedAt: new Date(),
      })
      .where(eq(payoutReleases.id, releaseId));
  }

  private static async end(
    tx: any,
    row: PayoutReturn,
    x: {
      outcome: NonNullable<PayoutReturn['outcome']>;
      note: string;
      actor: Actor;
      coverOn?: string | null;
      retryEur?: string;
    }
  ): Promise<void> {
    const now = new Date();
    await tx
      .update(payoutReturns)
      .set({
        outcome: x.outcome,
        note: x.note,
        coverOn: x.coverOn ?? null,
        retryEur: x.retryEur ?? null,
        closedBy: x.actor.id,
        closedAt: now,
      })
      .where(eq(payoutReturns.id, row.id));
    if (row.holdId)
      await tx
        .update(payoutReleaseHolds)
        .set({ liftedAt: now, liftedBy: x.actor.id, liftNote: x.note })
        .where(eq(payoutReleaseHolds.id, row.holdId));
  }

  /** The follow-up steps are owed from the moment the action is saved. */
  private static async owe(
    tx: any,
    id: string,
    step: ReturnFollowUp['step'],
    text: string,
    actorId: string
  ): Promise<void> {
    const entry: ReturnFollowUp = {
      step,
      text,
      actorId,
      at: new Date().toISOString(),
    };
    await tx
      .update(payoutReturns)
      .set({
        followUp: sql`${payoutReturns.followUp} || ${JSON.stringify([entry])}::jsonb`,
      })
      .where(eq(payoutReturns.id, id));
  }

  /**
   * Everything that follows an action, from what is on record. Each step
   * may run twice. Never throws: the action itself is saved, and the daily
   * check (`settleAll`) runs what is still owed.
   */
  static async settle(returnId: string): Promise<void> {
    try {
      const [row] = await db
        .select()
        .from(payoutReturns)
        .where(eq(payoutReturns.id, returnId))
        .limit(1);
      if (!row) return;
      const { claimId, releaseId, followUp: owed } = row;
      const recorded = owed.find((x) => x.step === 'recorded');
      if (recorded && !row.closedAt) {
        // The summary no longer describes a payment that arrived; the next
        // transfer gets its own, and its own e-mail.
        const by = recorded.actorId;
        await PayoutSummaryService.withdraw(
          releaseId,
          `Payment returned: ${row.reason}`,
          { id: by }
        );
        const parts =
          row.leg === 'onward' ? [1] : row.transfers.map((t) => t.part);
        for (const part of parts)
          await PayoutConfirmationService.withdraw(releaseId, { part }, by);
        await PayoutConfirmationService.freeNotices(releaseId, ['E4', 'E4D']);
      }
      if (!row.closedAt) await this.reopenSenderTask(row);
      if (row.closedAt) {
        const by = row.closedBy;
        await this.endTask(claimId, row.id, 'check', by, 'Decided');
        await this.endTask(claimId, row.id, 'authorise', by, 'Decided');
        if (owed.length) {
          if (row.outcome === 'mistake' || row.outcome === 'sent_again')
            await PayoutSummaryService.onDispatched(releaseId, { id: by });
          const { PayoutQueueService } = await import('../payout-queue');
          // Only after a bank change is there no transfer yet.
          await PayoutQueueService.onReleased(releaseId);
        }
      } else if (row.checkedAt && row.location !== 'unknown') {
        await this.endTask(claimId, row.id, 'check', row.checkedBy, 'Checked');
        await this.task(
          claimId,
          releaseId,
          row.id,
          'authorise',
          'A returned payment has been checked. A manager checks the bank details in force and decides on the payout whether it is sent again.'
        );
      } else {
        // Another part came back, or the check was taken back.
        await this.endTask(
          claimId,
          row.id,
          'authorise',
          recorded?.actorId ?? row.checkedBy,
          'Checked again first'
        );
        await this.task(
          claimId,
          releaseId,
          row.id,
          'check',
          'A payment to the client came back and the payout is on hold. Find out where the money is, how much came back and why, and record it on the payout.'
        );
      }
      if (!owed.length) return;
      const last = row.outcome === 'cancelled' || row.outcome === 'to_sender';
      for (const x of owed)
        await PayoutMissingService.noted(
          claimId,
          releaseId,
          x.text,
          x.actorId,
          x.at,
          last && x.step === 'ended'
        );
      // Not when another action has added a step meanwhile: it runs next.
      await db
        .update(payoutReturns)
        .set({ followUp: [] })
        .where(
          and(
            eq(payoutReturns.id, row.id),
            sql`${payoutReturns.followUp} = ${JSON.stringify(owed)}::jsonb`
          )
        );
    } catch (error) {
      logger.error('Payout: follow-up of the returned payment failed', {
        returnId,
        ...toErrorMeta(error),
      });
    }
  }

  /** Once a day: owed steps, and the task of every open return. */
  static async settleAll(): Promise<void> {
    const rows = await db
      .select({ id: payoutReturns.id })
      .from(payoutReturns)
      .where(
        or(
          isNull(payoutReturns.closedAt),
          sql`jsonb_array_length(${payoutReturns.followUp}) > 0`
        )
      );
    for (const r of rows) await this.settle(r.id);
  }

  /** The client was told about the transfer that did arrive: not again. */
  private static async restoreNotices(tx: any, releaseId: string) {
    const rows = await tx
      .select({ id: payoutEmailLog.id, key: payoutEmailLog.eventKey })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.releaseId, releaseId))
      .orderBy(desc(payoutEmailLog.createdAt));
    for (const k of ['E4', 'E4D']) {
      const key = `${k}:${releaseId}`;
      if (rows.some((r: { key: string }) => r.key === key)) continue;
      const last = rows.find((r: { key: string }) =>
        r.key.startsWith(`${key}:withdrawn:`)
      );
      if (last)
        await tx
          .update(payoutEmailLog)
          .set({ eventKey: key })
          .where(eq(payoutEmailLog.id, last.id));
    }
  }

  private static async task(
    claimId: string,
    releaseId: string,
    returnId: string,
    step: 'check' | 'authorise',
    detail: string
  ): Promise<void> {
    const key = taskKey(returnId, step);
    const claim = await PayoutFlowService.getClaim(claimId);
    const opened = await PayoutEmailService.openTask(
      { claim, managerEmail: null },
      { task: 'payment_returned', key, releaseId, urgent: true, detail }
    );
    // Checked again, or another part came back: the same task opens again.
    if (!opened) {
      await db
        .update(payoutTasks)
        .set({
          status: 'open',
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null,
        })
        .where(
          and(eq(payoutTasks.dedupeKey, key), eq(payoutTasks.status, 'done'))
        );
      await StaffTaskSources.payoutAlertsChanged(db, claimId);
    }
  }

  private static async endTask(
    claimId: string,
    returnId: string,
    step: 'check' | 'authorise',
    actorId: string | null,
    note: string,
    executor: any = db
  ): Promise<void> {
    await executor
      .update(payoutTasks)
      .set({
        status: 'done',
        resolvedAt: new Date(),
        resolvedBy: actorId,
        resolutionNote: note,
      })
      .where(
        and(
          eq(payoutTasks.dedupeKey, taskKey(returnId, step)),
          eq(payoutTasks.status, 'open')
        )
      );
    await StaffTaskSources.payoutAlertsChanged(executor, claimId);
  }
}

function checkText(r: PayoutReturn): string {
  const where = {
    law_firm: 'The money is back with the law firm',
    summitfx: 'The money is with SummitFX',
    unknown: 'It is not known yet where the money is',
  }[r.location ?? 'unknown'];
  return [
    where,
    r.returnedAmount
      ? `${r.returnedCurrency} ${r.returnedAmount} came back`
      : null,
    r.atlaesError ? 'ATLAES caused the return and covers the difference' : null,
    r.evidence,
  ]
    .filter(Boolean)
    .join(' — ');
}

function viewOf(
  r: PayoutReturn,
  by: (id: string | null) => string | null
): ReturnView {
  const amount = r.returnedAmount === null ? null : Number(r.returnedAmount);
  return {
    id: r.id,
    leg: r.leg,
    source: r.source,
    reason: r.reason,
    recordedAt: r.recordedAt.toISOString(),
    recordedBy: by(r.recordedBy),
    sentEur: Number(r.sentEur),
    transfers: r.transfers.map((t) => ({
      part: t.part,
      parts: t.parts,
      amountEur: Number(t.amount),
      on: t.paidOn,
    })),
    onward: r.onward
      ? {
          amount: r.onward.amount === null ? null : Number(r.onward.amount),
          currency: r.onward.currency,
          on: r.onward.date,
        }
      : null,
    location: r.location,
    returned:
      amount === null
        ? null
        : { amount, currency: r.returnedCurrency ?? 'EUR', on: r.returnedOn },
    chargesEur:
      amount !== null && r.location === 'law_firm'
        ? (cents(r.sentEur) - cents(amount)) / 100
        : null,
    evidence: r.evidence,
    atlaesError: r.atlaesError,
    checkedAt: iso(r.checkedAt),
    checkedBy: by(r.checkedBy),
    coverOn: r.coverOn,
    retryEur: r.retryEur === null ? null : Number(r.retryEur),
    outcome: r.outcome,
    note: r.note,
    closedAt: iso(r.closedAt),
    closedBy: by(r.closedBy),
  };
}
