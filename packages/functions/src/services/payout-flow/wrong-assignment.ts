/**
 * A payment was booked to the wrong case (launch handover ch. 07, GPR).
 *
 * 1. `stop`: anyone who works on cases, at once. The release is closed to
 *    the client; no e-mail, invoice, signature or transfer from here on.
 * 2. `undo`: a manager, with a reason. Refused with what has to happen first
 *    when money may have left; the stop stays. Otherwise the release is
 *    cancelled, a signed instruction is filed as replaced, the credit waits
 *    for a case again and the invoice is corrected once.
 *    `resume`: a manager, when the assignment was right after all.
 *    `moneyBack`: a manager, when the payout had been sent and all of it is
 *    back with the law firm: ends the return and takes the assignment back
 *    in one step. The payout is never opened again for that. A fee that was
 *    already transferred is owed back: one task, the invoice stays as it is.
 *
 * A transfer that comes back stops the payout the same way when the sender
 * paid a refund of the case twice (`stopReturned`).
 *
 * What was started, and how the credit came to the case, is kept in
 * `assignment_corrections`. Everything here can be repeated.
 */

import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import {
  payoutReleases,
  type AssignmentStopKind,
} from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import {
  payoutInstructions,
  payoutReleaseHolds,
  payoutReturns,
  type PayoutReturn,
} from '../../drizzle/schema/payout-holds';
import {
  fundsReceipts,
  invoices,
  payoutLines,
  smallRefundSettlements,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import {
  assignmentCorrections,
  type AssignmentSnapshot,
} from '../../drizzle/schema/money-corrections';
import { adminCaseUrl } from '../client-updates';
import { claimCase } from '../client-updates/case-columns';
import { initialNextUpdateDue } from '../client-updates/schedule';
import { sendOpsClaimAttentionEmail } from '../email';
import { mailBrandForClaim } from '../mail-brand';
import { blankBankDetails } from '../old-process/bank-details';
import {
  oldProcessBlock,
  recordedTwice,
  twiceInForce,
} from '../old-process/blocks';
import { PAYOUT_TASK_LABELS, PayoutEmailService } from '../payout-emails';
import { lockSettlements } from '../small-refunds';
import { StaffTaskSources } from '../staff-tasks/sources';
import { closeClientTold, openClientTold } from '../wrong-payment-told';
import { syncMissingRest } from '../partial-payment';
import { lockRelease } from './bank-change';
import { todayBerlin } from './deadlines';
import { rematchPending } from './match-hold';
import { isStoppedByAssignment, readinessGated } from './readiness';
import { executionStage } from './release-holds';
import { missingCents, notBackProblem, shortfallCents } from './return-rules';
import { claimantName, PayoutFlowError, PayoutFlowService } from '.';

type Actor = { id: string; email?: string };
type Locked = Awaited<ReturnType<typeof lockRelease>>;
type Receipt = typeof fundsReceipts.$inferSelect;

export const STOP_TEXT: Record<AssignmentStopKind, string> = {
  wrong_case: 'The payment may belong to another case.',
  old_process: 'The refund may have been paid by the old process already.',
  returned:
    'A transfer to the client came back, and the sender paid a refund of this case twice.',
};

const euro = (v: string | number) => `EUR ${Number(v).toFixed(2)}`;
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const feeKey = (releaseId: string) => `fee_owed_back:${releaseId}`;
const stopKey = (releaseId: string) => `assignment_stopped:${releaseId}`;

const required = (text: string | null | undefined, message: string) => {
  const t = text?.trim();
  if (!t) throw new PayoutFlowError(message, 400, 'reason_required');
  return blankBankDetails(t);
};

/** Why the assignment cannot be taken back now; the code is for the screen. */
export interface UndoProblem {
  code:
    | 'already_undone'
    | 'return_open'
    | 'return_short'
    | 'return_to_sender'
    | 'transfer_open'
    | 'execution_begun'
    | 'later_payout'
    | 'invoice_paid'
    | 'small_refund_settled';
  text: string;
}

export interface UndoFacts {
  status: string;
  /** Lines of the release the bank account of the firm already paid. */
  paidLines: number;
  onwardTransferDate: string | null;
  /** A payment that came back is still worked on (returned-payments.ts). */
  returnOpen: boolean;
  /** What of it never came back, in euros. */
  returnShortfallEur: string | number | null;
  /** What came back is with the sender again, who had paid twice. */
  returnedToSender: boolean;
  /** `doublePaymentRisk`: a report or a replaced transfer is open. */
  risk: string | null;
  laterPayout: boolean;
  invoicePaid: boolean;
  smallRefundSettled: boolean;
}

export function undoProblem(s: UndoFacts): UndoProblem | null {
  if (s.status === 'cancelled')
    return {
      code: 'already_undone',
      text: 'This assignment was already taken back.',
    };
  if (s.returnedToSender)
    return {
      code: 'return_to_sender',
      text: 'The money of this payout went back to the sender, who had paid twice. There is nothing left to book to another case.',
    };
  if (s.risk) return { code: 'transfer_open', text: s.risk };
  // Its line is open again, so the money that left is not seen below.
  if (s.returnOpen)
    return {
      code: 'return_open',
      text: 'A payment of this payout came back, and that is not settled yet, so it cannot be taken back here now. Everything stays stopped. Record under “Returned payment” how much of it is with the law firm. Once all of it is there, a manager chooses “The money is back: take it off this case”.',
    };
  if (Number(s.returnShortfallEur ?? 0) > 0)
    return {
      code: 'return_short',
      text: `${euro(s.returnShortfallEur!)} of this payout did not come back with the returned payment, so it cannot be taken back as if nothing had been sent. Everything that is left stays stopped. Settle the difference with the law firm.`,
    };
  if (s.paidLines || s.onwardTransferDate)
    return {
      code: 'execution_begun',
      text: 'Money of this payout has already been sent. Everything that is left stays stopped. Settle with the law firm, and with SummitFX where they have the money, what became of it; if it comes back, record that on the payout first.',
    };
  if (s.smallRefundSettled)
    return {
      code: 'small_refund_settled',
      text: 'This small refund is settled on an invoice of the law firm. Reopen it under Funds received → Small refunds first, and tell the firm that it is not owed for this case.',
    };
  if (s.laterPayout)
    return {
      code: 'later_payout',
      text: 'A later payout of this case was calculated on top of this one. Take that one back first.',
    };
  if (s.invoicePaid)
    return {
      code: 'invoice_paid',
      text: 'The invoice of this payout is marked as paid. Correct that in the invoices first.',
    };
  return null;
}

type MoneyBackReturn = Pick<
  PayoutReturn,
  | 'leg'
  | 'sentEur'
  | 'location'
  | 'returnedAmount'
  | 'atlaesError'
  | 'checkedAt'
  | 'closedAt'
  | 'outcome'
>;

/** Why "The money is back: take it off this case" is not possible now. */
export function moneyBackProblem(
  s: UndoFacts & {
    /** `isStoppedByAssignment` of the release. */
    stopped: boolean;
    /** The case waits for a decision about the old process (its text). */
    oldProcess: string | null;
    /** This payout is the second payment of a sender. */
    paidTwice: boolean;
    /** The return that is still worked on. */
    back: MoneyBackReturn | null;
    /** What is recorded as paid to the client now, not the fee. */
    paidEur: number;
  }
): { code: string; text: string } | null {
  if (s.status === 'cancelled') return undoProblem(s);
  if (!s.stopped)
    return {
      code: 'not_stopped',
      text: 'This payout is not stopped because of its assignment. Stop it first under “Does the payment belong to this case?”.',
    };
  if (s.oldProcess) return { code: 'old_process_open', text: s.oldProcess };
  if (s.paidTwice)
    return {
      code: 'paid_twice',
      text: 'The sender paid this refund twice, so this money goes back to them and not to another case. Complete the task “Paid twice by the sender: give the money back”.',
    };
  if (s.risk) return { code: 'transfer_open', text: s.risk };
  if (!s.back)
    return {
      code: 'no_return',
      text: 'No returned payment is open on this payout.',
    };
  const notBack = notBackProblem(s.back);
  if (notBack) return { code: 'return_unchecked', text: notBack };
  // ATLAES covering a difference does not bring that money back, and what
  // is still recorded as paid has not come back either.
  const cent = (v: string | number | null) => Math.round(Number(v ?? 0) * 100);
  const missing =
    missingCents(s.back) +
    (cent(s.returnShortfallEur) - shortfallCents(s.back)) +
    cent(s.paidEur);
  if (missing > 0)
    return {
      code: 'return_short',
      text: `${euro(missing / 100)} of what was sent is still missing at the law firm, so this payout cannot be taken off the case. Everything stays stopped.`,
    };
  // A transferred fee and its paid invoice are settled by a task (`feeOf`).
  return undoProblem({
    ...s,
    paidLines: 0,
    returnOpen: false,
    returnShortfallEur: null,
    invoicePaid: false,
  });
}

interface FeeTaken {
  /** Transferred to ATLAES as the law firm recorded it. */
  amountEur: string;
  invoices: { id: string; number: string | null; status: string }[];
}

/** The fee was transferred, or its invoice counts as paid; else null. */
function feeOf(
  lines: Locked['lines'],
  issued: (typeof invoices.$inferSelect)[]
): FeeTaken | null {
  const paid = lines.filter((l) => l.kind === 'atlaes' && l.status === 'paid');
  if (!paid.length && !issued.some((i) => i.status === 'paid')) return null;
  return {
    amountEur: paid.reduce((n, l) => n + Number(l.amount), 0).toFixed(2),
    invoices: issued
      .filter((i) => i.status !== 'cancelled')
      .map((i) => ({
        id: i.id,
        number: i.invoiceNumber,
        status: i.status,
      })),
  };
}

export function feeText(f: FeeTaken): string {
  const names = f.invoices
    .map((i) => `${i.number ?? '(no number yet)'} (${i.status})`)
    .join(', ');
  return `${
    Number(f.amountEur) > 0
      ? `The fee of ${euro(f.amountEur)} was already transferred to ATLAES and is owed back to the law firm.`
      : 'The invoice counts as paid, but no transfer of the fee is recorded now.'
  } ${names ? `Invoice: ${names}. It was not changed.` : 'No invoice is on file.'}`;
}

/**
 * Whether a transfer might be under way that nobody has recorded; also once
 * a payment came back, whatever the payout says now.
 */
export const mustConfirmNothingSent = (
  r: { status: string; assignmentStopUncertain: boolean },
  lines: number,
  returns = 0
): boolean =>
  r.status === 'signed' ||
  lines > 0 ||
  returns > 0 ||
  r.assignmentStopUncertain;

export async function openStaffTask(
  tx: any,
  values: typeof payoutTasks.$inferInsert & {
    kind: keyof typeof PAYOUT_TASK_LABELS;
  }
): Promise<typeof payoutTasks.$inferSelect | null> {
  const [task] = await tx
    .insert(payoutTasks)
    .values(values)
    .onConflictDoNothing({ target: payoutTasks.dedupeKey })
    .returning();
  return task ?? null;
}

export const showTask = async (
  task: typeof payoutTasks.$inferSelect | null
) => {
  if (task)
    await StaffTaskSources.payoutAlertOpened(
      db,
      task,
      PAYOUT_TASK_LABELS[task.kind as keyof typeof PAYOUT_TASK_LABELS]
    );
};

/** What `undoProblem` looks at. The caller holds the locks, or only reads. */
async function facts(tx: any, s: Locked) {
  const { release, lines, risk } = s;
  const receipts: Receipt[] = await tx
    .select()
    .from(fundsReceipts)
    .where(eq(fundsReceipts.payoutReleaseId, release.id));
  const issued: (typeof invoices.$inferSelect)[] = receipts.length
    ? await tx
        .select()
        .from(invoices)
        .where(
          and(
            inArray(
              invoices.fundsReceiptId,
              receipts.map((r) => r.id)
            ),
            eq(invoices.kind, 'invoice')
          )
        )
        .orderBy(asc(invoices.createdAt))
    : [];
  const [later] = await tx
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.previousReleaseId, release.id),
        ne(payoutReleases.status, 'cancelled')
      )
    )
    .limit(1);
  const returns: PayoutReturn[] = await tx
    .select()
    .from(payoutReturns)
    .where(eq(payoutReturns.releaseId, release.id));
  // The settlement belongs to the first small payout of the case.
  const [settled] = await tx
    .select({ id: smallRefundSettlements.id })
    .from(smallRefundSettlements)
    .where(eq(smallRefundSettlements.claimId, release.claimId))
    .limit(1);
  const [firstSmall] = settled
    ? await tx
        .select({ releaseId: fundsReceipts.payoutReleaseId })
        .from(fundsReceipts)
        .leftJoin(
          payoutReleases,
          eq(payoutReleases.id, fundsReceipts.payoutReleaseId)
        )
        .where(
          and(
            eq(fundsReceipts.claimId, release.claimId),
            eq(fundsReceipts.smallRefund, true),
            sql`${payoutReleases.status} is distinct from 'cancelled'`
          )
        )
        .orderBy(asc(fundsReceipts.valueDate), asc(fundsReceipts.createdAt))
        .limit(1)
    : [];
  const paid = lines.filter((l) => l.status === 'paid');
  const fee = feeOf(lines, issued);
  const back = returns.find((x) => !x.closedAt) ?? null;
  const known: UndoFacts = {
    status: release.status,
    paidLines: paid.length,
    onwardTransferDate: release.onwardTransferDate,
    returnOpen: !!back,
    returnShortfallEur: release.returnShortfallEur,
    returnedToSender: returns.some((x) => x.outcome === 'to_sender'),
    risk,
    laterPayout: !!later,
    invoicePaid: issued.some((i) => i.status === 'paid'),
    smallRefundSettled: firstSmall?.releaseId === release.id,
  };
  return {
    receipts,
    issued,
    returns: returns.length,
    back,
    fee,
    problem: undoProblem(known),
    /** The same for `moneyBack`. */
    moneyBackProblem: async () =>
      moneyBackProblem({
        ...known,
        stopped: isStoppedByAssignment(release),
        oldProcess: await oldProcessBlock(tx, release.claimId),
        paidTwice: await recordedTwice(tx, release.id),
        back,
        paidEur: paid
          .filter((l) => l.kind === 'client')
          .reduce((n, l) => n + Number(l.amount), 0),
      }),
  };
}

/** How the credit came to the case and what was started from it. */
async function snapshotOf(
  tx: any,
  s: Locked,
  receipts: Receipt[],
  issued: (typeof invoices.$inferSelect)[]
): Promise<AssignmentSnapshot> {
  const { release: r, lines } = s;
  const lineId = receipts.find((x) => x.statementLineId)?.statementLineId;
  const [line] = lineId
    ? await tx
        .select()
        .from(statementLines)
        .where(eq(statementLines.id, lineId))
    : [];
  const mails = await tx
    .select()
    .from(payoutEmailLog)
    .where(eq(payoutEmailLog.releaseId, r.id))
    .orderBy(asc(payoutEmailLog.createdAt));
  const logged = await tx
    .select({
      action: auditLogs.action,
      at: auditLogs.createdAt,
      by: auditLogs.userId,
    })
    .from(auditLogs)
    .where(
      and(
        inArray(auditLogs.resourceId, [r.claimId, r.id]),
        sql`(${auditLogs.resourceId} = ${r.id} or ${auditLogs.details}->>'releaseId' = ${r.id} or ${auditLogs.details}->>'payoutReleaseId' = ${r.id})`
      )
    )
    .orderBy(asc(auditLogs.createdAt))
    .limit(200);
  const byPerson = line?.status === 'assigned';
  return {
    amountEur: r.amountReceivedEur,
    valueDate: r.valueDate,
    assignment: {
      how: !line ? 'by_hand' : byPerson ? 'person' : 'rule',
      by: (byPerson ? line.resolvedBy : receipts[0]?.recordedBy) ?? null,
      at: iso((byPerson && line.resolvedAt) || receipts[0]?.createdAt),
      matchReason: line?.matchReason ?? null,
      evidence: line?.matchEvidence ?? null,
      note: line?.resolutionNote ?? null,
    },
    release: {
      status: r.status,
      matchedAt: iso(r.matchedAt),
      invitedAt: iso(r.invitedAt),
      signedAt: iso(r.signedAt),
      zeDocumentNumber: r.zeDocumentNumber,
      instructionVersion: r.instructionVersion,
    },
    invoices: issued.map((i) => ({
      id: i.id,
      number: i.invoiceNumber,
      status: i.status,
    })),
    emails: mails.map((m: typeof payoutEmailLog.$inferSelect) => ({
      template: m.template,
      at: iso(m.sentAt ?? m.createdAt),
    })),
    history: logged.map(
      (l: { action: string; at: Date; by: string | null }) => ({
        action: l.action,
        at: iso(l.at),
        by: l.by,
      })
    ),
    removedLines: lines.map((l) => ({
      id: l.id,
      kind: l.kind,
      amount: l.amount,
      ...(l.status === 'paid' ? { paidOn: l.paidOn } : {}),
    })),
    clientTold: !!r.invitedAt || !!r.signedAt || mails.length > 0,
  };
}

/** In words for staff, for the panel and the task. */
export function startedText(s: AssignmentSnapshot): string[] {
  const day = (at: string | null) => (at ? at.slice(0, 10) : 'an unknown day');
  return [
    s.assignment.how === 'by_hand'
      ? 'Recorded by hand.'
      : s.assignment.how === 'person'
        ? `Assigned by a person${s.assignment.note ? `: ${s.assignment.note}` : '.'}`
        : 'Assigned by a matching rule.',
    ...(s.release.matchedAt
      ? [`Matched to a decision on ${day(s.release.matchedAt)}.`]
      : []),
    ...s.invoices.map(
      (i) => `Invoice ${i.number ?? '(no number yet)'}: ${i.status}.`
    ),
    ...(s.release.invitedAt
      ? [`The client was invited on ${day(s.release.invitedAt)}.`]
      : []),
    ...(s.emails.length
      ? [
          `E-mails to the client: ${s.emails.map((e) => `${e.template} on ${day(e.at)}`).join(', ')}.`,
        ]
      : []),
    ...(s.release.signedAt
      ? [
          `The client signed the payment instruction ${s.release.zeDocumentNumber ?? ''} on ${day(s.release.signedAt)}.`.replace(
            '  ',
            ' '
          ),
        ]
      : []),
    ...(s.removedLines.length
      ? [
          `The law firm has ${s.removedLines.length} ${s.removedLines.length === 1 ? 'transfer' : 'transfers'} in its queue.`,
        ]
      : []),
  ];
}

export interface AssignmentView {
  /** The payout is stopped. */
  stopped: {
    at: string;
    kind: AssignmentStopKind;
    reason: string | null;
    uncertain: boolean;
  } | null;
  /** What the assignment has set off so far. */
  started: string[];
  clientTold: boolean;
  /** Why it cannot be taken back now, else null. */
  problem: UndoProblem | null;
  /**
   * "The money is back: take it off this case", while a returned payment is
   * open on the stopped payout; `problem` says why it is not possible yet.
   */
  moneyBack: {
    problem: string | null;
    /** The fee that was already transferred, in words for staff. */
    fee: string | null;
  } | null;
  /** A manager has to confirm that no transfer is under way. */
  confirmNothingSent: boolean;
  correction: { at: string; by: string | null; reason: string } | null;
}

interface TakenBack {
  undone: boolean;
  clientTold: boolean;
  invoiceErrors: string[];
}

/** What came back of this payout is with the sender: it never goes on. */
export async function returnedToSender(
  executor: any,
  releaseId: string
): Promise<boolean> {
  const [row] = await executor
    .select({ id: payoutReturns.id })
    .from(payoutReturns)
    .where(
      and(
        eq(payoutReturns.releaseId, releaseId),
        eq(payoutReturns.outcome, 'to_sender')
      )
    )
    .limit(1);
  return !!row;
}

export class WrongAssignmentService {
  /** Reading only, for the panel on the payout. */
  static async view(
    claimId: string,
    releaseId: string
  ): Promise<AssignmentView> {
    return db.transaction(async (tx: any) => {
      const s = await lockRelease(tx, claimId, releaseId);
      const { release } = s;
      const f = await facts(tx, s);
      const { receipts, issued, returns, problem } = f;
      const [done] = await tx
        .select({ row: assignmentCorrections, by: users.email })
        .from(assignmentCorrections)
        .leftJoin(users, eq(users.id, assignmentCorrections.correctedBy))
        .where(eq(assignmentCorrections.releaseId, releaseId));
      const now: AssignmentSnapshot =
        done?.row.snapshot ?? (await snapshotOf(tx, s, receipts, issued));
      return {
        stopped: release.assignmentStoppedAt && {
          at: release.assignmentStoppedAt.toISOString(),
          // Decided meanwhile: a manager lets it go on here.
          kind:
            release.assignmentStopKind === 'old_process' &&
            (await oldProcessBlock(tx, claimId))
              ? 'old_process'
              : 'wrong_case',
          reason: release.assignmentStopReason,
          uncertain: release.assignmentStopUncertain,
        },
        started: startedText(now),
        clientTold: now.clientTold,
        problem,
        moneyBack:
          f.back &&
          release.status !== 'cancelled' &&
          release.assignmentStoppedAt
            ? {
                problem: (await f.moneyBackProblem())?.text ?? null,
                fee: f.fee && feeText(f.fee),
              }
            : null,
        confirmNothingSent: mustConfirmNothingSent(
          release,
          s.lines.length,
          returns
        ),
        correction: done
          ? {
              at: done.row.correctedAt.toISOString(),
              by: done.by,
              reason: done.row.reason,
            }
          : null,
      };
    });
  }

  /** Stops everything that has not happened yet. Repeating changes nothing. */
  static async stop(
    claimId: string,
    releaseId: string,
    input: {
      reason: string;
      kind?: AssignmentStopKind;
      /** A transfer may be under way that is not recorded. */
      uncertain?: boolean;
    },
    /** Null: the daily check. */
    actor: Actor | null
  ): Promise<{ stopped: boolean }> {
    const reason = required(input.reason, 'Enter why the payout is stopped');
    const task = await db.transaction((tx: any) =>
      this.stopIn(tx, claimId, releaseId, { ...input, reason }, actor)
    );
    if (!task) return { stopped: false };
    await showTask(task);
    // The daily check is nobody's action (payout-emails/older.ts).
    await PayoutEmailService.run(claimId, new Date(), !actor);
    return { stopped: true };
  }

  /**
   * The same inside a transaction; the task, or null when the payout is
   * stopped already. The caller shows the task (`showTask`) afterwards.
   */
  static async stopIn(
    tx: any,
    claimId: string,
    releaseId: string,
    input: { reason: string; kind?: AssignmentStopKind; uncertain?: boolean },
    actor: Actor | null
  ): Promise<typeof payoutTasks.$inferSelect | null> {
    const s = await lockRelease(tx, claimId, releaseId);
    const { release, lines } = s;
    if (release.status === 'cancelled')
      throw new PayoutFlowError('This payout is cancelled already', 409);
    const uncertain = !!input.uncertain;
    if (release.assignmentStoppedAt) {
      // Doubt is added, never taken away here.
      if (uncertain && !release.assignmentStopUncertain)
        await tx
          .update(payoutReleases)
          .set({ assignmentStopUncertain: true, updatedAt: new Date() })
          .where(eq(payoutReleases.id, releaseId));
      return null;
    }
    const kind = input.kind ?? 'wrong_case';
    const now = new Date();
    await tx
      .update(payoutReleases)
      .set({
        assignmentStoppedAt: now,
        assignmentStopKind: kind,
        assignmentStopReason: input.reason,
        assignmentStopUncertain: uncertain,
        heldAt: release.heldAt ?? now,
        // A signature or an e-mail that is under way finds a changed row.
        updatedAt: now,
      })
      .where(eq(payoutReleases.id, releaseId));
    await PayoutFlowService.audit(
      actor,
      'payout_assignment_stopped',
      claimId,
      {
        releaseId,
        kind,
        reason: input.reason,
        uncertain,
        stage: executionStage(release, lines),
      },
      tx
    );
    if (kind === 'wrong_case') {
      const { receipts, issued } = await facts(tx, s);
      const so = await snapshotOf(tx, s, receipts, issued);
      if (so.clientTold) {
        const told = await openClientTold(tx, {
          claimId,
          releaseId,
          detail: `The client was told about ${euro(release.amountReceivedEur)} that may not belong to them. The payout is stopped while this is checked. Tell them so. ${startedText(so).slice(1).join(' ')}`,
        });
        await StaffTaskSources.payoutAlertOpened(
          tx,
          told,
          PAYOUT_TASK_LABELS.wrong_payment_told
        );
      }
    }
    return openStaffTask(tx, {
      claimId,
      releaseId,
      kind: 'assignment_stopped',
      dedupeKey: `${stopKey(releaseId)}:${now.getTime()}`,
      urgent: true,
      detail: `${STOP_TEXT[kind]} ${euro(release.amountReceivedEur)}, value date ${release.valueDate}. Reason: ${input.reason} The payout is stopped. A manager takes the assignment back or lets the payout go on.`,
    });
  }

  /**
   * A transfer to the client came back. Where the sender paid a refund of
   * the case twice, or a manager still has to decide that, nothing is sent
   * again until a manager lets this payout go on with a reason. What can go
   * then is only the transfer that came back; the payout of the second
   * payment itself never goes on (`resume`). Call it in the transaction that
   * records the return, before the line changes; show the task afterwards.
   */
  static async stopReturned(
    tx: any,
    claimId: string,
    releaseId: string,
    actor: Actor
  ): Promise<typeof payoutTasks.$inferSelect | null> {
    const { release, claim } = await lockRelease(tx, claimId, releaseId);
    if (release.status === 'cancelled' || !readinessGated(claim)) return null;
    const open = await oldProcessBlock(tx, claimId);
    if (open)
      return this.stopIn(
        tx,
        claimId,
        releaseId,
        { kind: 'old_process', reason: open },
        actor
      );
    if (!(await twiceInForce(tx, claimId)).length) return null;
    return this.stopIn(
      tx,
      claimId,
      releaseId,
      {
        kind: 'returned',
        reason:
          'The second payment belongs to the sender. Only what came back of this payout may be sent again: check first what the client still holds.',
      },
      actor
    );
  }

  /** The assignment was right: the payout goes on where it stood. */
  static async resume(
    claimId: string,
    releaseId: string,
    input: { reason: string },
    actor: Actor
  ): Promise<{ resumed: boolean }> {
    const reason = required(input.reason, 'Enter why the payout may go on');
    const resumed = await db.transaction(async (tx: any) => {
      const { release } = await lockRelease(tx, claimId, releaseId);
      if (release.status === 'cancelled')
        throw new PayoutFlowError(
          'This payout is cancelled: the payment was taken off this case.',
          409,
          'already_undone'
        );
      if (await returnedToSender(tx, releaseId))
        throw new PayoutFlowError(
          'The money of this payout went back to the sender: it does not go on.',
          409,
          'return_to_sender'
        );
      const listed =
        release.assignmentStoppedAt && (await oldProcessBlock(tx, claimId));
      if (listed) throw new PayoutFlowError(listed, 409, 'old_process_open');
      if (await recordedTwice(tx, releaseId))
        throw new PayoutFlowError(
          'The sender paid this refund twice, and this payout is the second one: it does not go on. If that was wrong, decide again under Funds received → Old process.',
          409,
          'paid_twice'
        );
      return this.resumeIn(tx, claimId, releaseId, reason, actor);
    });
    if (resumed) await this.afterResume(claimId, releaseId, actor);
    return { resumed };
  }

  static async resumeIn(
    tx: any,
    claimId: string,
    releaseId: string,
    reason: string,
    actor: Actor
  ): Promise<boolean> {
    const { release, holds } = await lockRelease(tx, claimId, releaseId);
    if (!release.assignmentStoppedAt || release.status === 'cancelled')
      return false;
    const now = new Date();
    await tx
      .update(payoutReleases)
      .set({
        assignmentStoppedAt: null,
        assignmentStopKind: null,
        assignmentStopReason: null,
        assignmentStopUncertain: false,
        // A bank change keeps its own hold, so does a newer decision.
        heldAt:
          holds.some((h) => !h.liftedAt) || rematchPending(release)
            ? release.heldAt
            : null,
        updatedAt: now,
      })
      .where(eq(payoutReleases.id, releaseId));
    await this.closeStopTask(tx, releaseId, actor, 'The payout goes on');
    await closeClientTold(tx, releaseId, actor.id);
    await PayoutFlowService.audit(
      actor,
      'payout_assignment_confirmed',
      claimId,
      {
        releaseId,
        reason,
        stoppedAt: iso(release.assignmentStoppedAt),
        stopReason: release.assignmentStopReason,
      },
      tx
    );
    return true;
  }

  static async afterResume(
    claimId: string,
    releaseId: string,
    actor: Actor
  ): Promise<void> {
    try {
      const { PayoutQueueService } = await import('../payout-queue');
      // Checks every other block itself and never adds a line twice.
      await PayoutQueueService.onReleased(releaseId);
      await PayoutFlowService.matchReleases(claimId, actor);
    } catch (error) {
      logger.error('Payout: going on after the stop failed', {
        claimId,
        releaseId,
        ...toErrorMeta(error),
      });
    }
    await PayoutEmailService.run(claimId);
  }

  static async closeStopTask(
    tx: any,
    releaseId: string,
    actor: Actor,
    note: string
  ): Promise<void> {
    await tx
      .update(payoutTasks)
      .set({
        status: 'done',
        resolvedAt: new Date(),
        resolvedBy: actor.id,
        resolutionNote: note,
      })
      .where(
        and(
          eq(payoutTasks.releaseId, releaseId),
          eq(payoutTasks.kind, 'assignment_stopped'),
          eq(payoutTasks.status, 'open')
        )
      );
  }

  /**
   * Takes the assignment back. A refusal says what has to happen first; a
   * stop that is in force stays. Repeating it only finishes an invoice that
   * could not be corrected the first time.
   */
  static async undo(
    claimId: string,
    releaseId: string,
    input: {
      reason: string;
      evidence?: string | null;
      /** Checked with the law firm (and SummitFX): no transfer is under way. */
      nothingSent?: boolean;
    },
    actor: Actor
  ): Promise<TakenBack> {
    return this.takeBack(claimId, releaseId, input, false, actor);
  }

  /**
   * The payout had been sent, and all of it is back with the law firm: the
   * open return ends and the assignment is taken back, both or neither. The
   * payout stays stopped throughout. Repeating it changes nothing.
   */
  static async moneyBack(
    claimId: string,
    releaseId: string,
    input: { reason: string; nothingSent?: boolean },
    actor: Actor
  ): Promise<TakenBack> {
    return this.takeBack(claimId, releaseId, input, true, actor);
  }

  private static async takeBack(
    claimId: string,
    releaseId: string,
    input: { reason: string; evidence?: string | null; nothingSent?: boolean },
    moneyBack: boolean,
    actor: Actor
  ): Promise<TakenBack> {
    const { ReturnedPaymentService } = await import('./returned-payments');
    const reason = required(
      input.reason,
      'Give the reason for taking this payment back'
    );
    const done = await db.transaction(async (tx: any) => {
      // Before the release: marking small refunds as settled takes it first.
      await lockSettlements(tx);
      const s = await lockRelease(tx, claimId, releaseId);
      const { release, claim, lines } = s;
      const f = await facts(tx, s);
      const { receipts, issued, returns } = f;
      const problem = moneyBack ? await f.moneyBackProblem() : f.problem;
      if (problem?.code === 'already_undone') return null;
      if (problem) throw new PayoutFlowError(problem.text, 409, problem.code);
      if (
        mustConfirmNothingSent(release, lines.length, returns) &&
        !input.nothingSent
      )
        throw new PayoutFlowError(
          moneyBack
            ? 'Check with the law firm (and with SummitFX, if they convert it) that nothing else of this payout was sent, and confirm it. Until then everything stays stopped.'
            : 'The client has signed, so the law firm may already be sending this payout. Check with the firm (and with SummitFX, if they convert it) and confirm that nothing was sent. Until then everything stays stopped.',
          409,
          'confirm_nothing_sent'
        );
      const back = moneyBack ? f.back : null;
      const fee = moneyBack ? f.fee : null;
      const evidence =
        blankBankDetails((back?.evidence ?? input.evidence)?.trim() ?? '') ||
        null;
      const snapshot = await snapshotOf(tx, s, receipts, issued);
      const now = new Date();
      if (back)
        await ReturnedPaymentService.endFor(
          tx,
          back,
          { outcome: 'cancelled', note: reason },
          actor
        );
      if (release.signedAt)
        await tx.insert(payoutInstructions).values({
          claimId,
          releaseId,
          version: release.instructionVersion,
          zeDocumentNumber: release.zeDocumentNumber,
          zeDocumentId: release.zeDocumentId,
          zeS3Key: release.zeS3Key,
          zeSha256: release.zeSha256,
          route: release.route,
          account: release.account,
          routeChoice: release.routeChoice,
          signedAt: release.signedAt,
          signerIp: release.signerIp,
          auditRecord: release.auditRecord,
          providerListedAt: release.providerListedAt,
          supersededAt: now,
          supersededBy: actor.id,
        });
      if (release.zeDocumentId)
        await tx
          .update(claimDocuments)
          .set({ documentRole: 'zahlungserklaerung_superseded' })
          .where(
            and(
              eq(claimDocuments.claimId, claimId),
              eq(claimDocuments.documentId, release.zeDocumentId)
            )
          );
      if (lines.length)
        await tx
          .delete(payoutLines)
          .where(eq(payoutLines.payoutReleaseId, releaseId));
      await tx
        .update(payoutReleaseHolds)
        .set({
          liftedAt: now,
          liftedBy: actor.id,
          liftNote: 'The payment was taken back from this case.',
        })
        .where(
          and(
            eq(payoutReleaseHolds.releaseId, releaseId),
            isNull(payoutReleaseHolds.liftedAt)
          )
        );
      await tx
        .update(payoutReleases)
        .set({ status: 'cancelled', updatedAt: now })
        .where(eq(payoutReleases.id, releaseId));
      await this.resetClaim(tx, claim, releaseId);
      await syncMissingRest(tx, claimId, actor.id);
      const reopened: string[] = [];
      for (const { id, statementLineId } of receipts) {
        if (!statementLineId) continue;
        await tx
          .update(fundsReceipts)
          .set({ statementLineId: null })
          .where(eq(fundsReceipts.id, id));
        await tx
          .update(statementLines)
          .set({
            status: 'unmatched',
            // No case: a repeated upload must not book it again by itself.
            claimId: null,
            resolvedBy: null,
            resolvedAt: null,
          })
          .where(eq(statementLines.id, statementLineId));
        reopened.push(statementLineId);
      }
      await tx.insert(assignmentCorrections).values({
        claimId,
        releaseId,
        statementLineId: reopened[0] ?? null,
        reason,
        evidence,
        snapshot,
        correctedBy: actor.id,
      });
      await this.closeStopTask(
        tx,
        releaseId,
        actor,
        'The payment was taken back'
      );
      // The key the statement import finds taken-back credits by.
      await PayoutFlowService.audit(
        actor,
        'payout_release_cancelled',
        claimId,
        {
          releaseId,
          reason,
          evidence,
          amountReceivedEur: release.amountReceivedEur,
          valueDate: release.valueDate,
          invoices: issued.map((i) => i.id),
          clientTold: snapshot.clientTold,
          signedInstruction: release.zeDocumentNumber,
          statementLinesReopened: reopened,
          ...(fee ? { feeOwedBack: fee } : {}),
        },
        tx
      );
      const feeTask = fee
        ? await openStaffTask(tx, {
            claimId,
            releaseId,
            kind: 'fee_owed_back',
            dedupeKey: feeKey(releaseId),
            urgent: true,
            detail: `${feeText(fee)} The payment of ${euro(release.amountReceivedEur)} was taken off this case. A manager corrects the invoice in Lexware and arranges with the law firm how the fee goes back, then completes this task with a note.`,
          })
        : null;
      const task = snapshot.clientTold
        ? await openClientTold(tx, {
            claimId,
            releaseId,
            detail: `The client was told about ${euro(release.amountReceivedEur)} that was taken back from this case. Explain it to them. ${startedText(snapshot).slice(1).join(' ')}`,
          })
        : null;
      return {
        task,
        feeTask,
        clientTold: snapshot.clientTold,
        returnId: back?.id,
      };
    });
    if (done) {
      await showTask(done.task);
      await showTask(done.feeTask);
    }
    if (done?.returnId) await ReturnedPaymentService.settle(done.returnId);
    const invoiceErrors = await this.correctInvoices(
      claimId,
      releaseId,
      reason,
      actor
    );
    if (done) {
      // With this credit gone the decision can agree with what still waits,
      // or differ from it.
      await PayoutFlowService.checkAmountMismatch(claimId)
        .then(() => PayoutFlowService.matchReleases(claimId, actor))
        .catch((error) =>
          logger.error('Payout: release match failed', {
            claimId,
            ...toErrorMeta(error),
          })
        );
      await PayoutEmailService.run(claimId);
    }
    return {
      undone: !!done,
      clientTold: !!done?.clientTold,
      invoiceErrors,
    };
  }

  /** The claim as it was without this payout; another live one stays. */
  private static async resetClaim(
    tx: any,
    claim: Locked['claim'],
    releaseId: string
  ): Promise<void> {
    const others: Locked['release'][] = await tx
      .select()
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, claim.id),
          ne(payoutReleases.id, releaseId),
          ne(payoutReleases.status, 'cancelled')
        )
      )
      .orderBy(desc(payoutReleases.signedAt));
    const latest = others
      .filter((r) => r.status === 'signed' && r.signedAt)
      .sort((a, b) => b.signedAt!.getTime() - a.signedAt!.getTime())[0];
    await tx
      .update(claimsTable)
      .set({
        ...(claim.payoutReleaseId === releaseId
          ? {
              payoutReleasedAt: latest?.signedAt ?? null,
              payoutReleaseId: latest?.id ?? null,
              payoutZeDocumentId: latest?.zeDocumentId ?? null,
              payoutZeS3Key: latest?.zeS3Key ?? null,
            }
          : {}),
        payoutDetailsReviewRequired: others.some(
          (r) => r.reviewRequired && !r.reviewClearedAt
        ),
        // Compared this credit too; `undo` compares what is left again.
        payoutAmountMismatch: false,
        updatedAt: new Date(),
      })
      .where(eq(claimsTable.id, claim.id));
    if (others.length) return;
    // No money on this case any more; the waiting client hears from us again.
    const [row] = await tx
      .select()
      .from(claimCase)
      .where(eq(claimCase.id, claim.id));
    const stoppedByPayout = row?.clientUpdateStopReason === 'payout_invitation';
    await tx
      .update(claimCase)
      .set({
        fundsReceivedAt: null,
        fundsBeforeDecision: false,
        ...(stoppedByPayout
          ? {
              clientUpdateStoppedAt: null,
              clientUpdateStopReason: null,
              ...(row.submissionDate && !row.nextClientUpdateDue
                ? { nextClientUpdateDue: initialNextUpdateDue(todayBerlin()) }
                : {}),
            }
          : {}),
      })
      .where(eq(claimCase.id, claim.id));
  }

  /** One correction per invoice; none where nothing was issued. */
  private static async correctInvoices(
    claimId: string,
    releaseId: string,
    reason: string,
    actor: Actor
  ): Promise<string[]> {
    const open = await db
      .select({ id: invoices.id })
      .from(invoices)
      .innerJoin(fundsReceipts, eq(fundsReceipts.id, invoices.fundsReceiptId))
      .where(
        and(
          eq(fundsReceipts.payoutReleaseId, releaseId),
          eq(invoices.kind, 'invoice'),
          ne(invoices.status, 'cancelled')
        )
      );
    const errors: string[] = [];
    if (!open.length) return errors;
    // The fee was paid with it: a manager corrects this one by hand.
    const [byHand] = await db
      .select({ id: payoutTasks.id })
      .from(payoutTasks)
      .where(eq(payoutTasks.dedupeKey, feeKey(releaseId)));
    if (byHand) return errors;
    const { InvoicingService } = await import('../invoicing');
    for (const { id } of open) {
      try {
        await InvoicingService.cancel(id, {
          reissue: false,
          actorId: actor.id,
          reason: `Release cancelled: ${reason}`,
        });
      } catch (error) {
        // Corrected by the same step in another window: nothing is open.
        const [now] = await db
          .select({ status: invoices.status })
          .from(invoices)
          .where(eq(invoices.id, id));
        if (now?.status === 'cancelled') continue;
        // An invoice that may exist in Lexware stays pending and is listed
        // on the case until staff settle it.
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (errors.length) {
      const claim = await PayoutFlowService.getClaim(claimId);
      await sendOpsClaimAttentionEmail({
        brand: mailBrandForClaim(claim),
        subject: `Invoice of a cancelled release is open: ${claimantName(claim)}`,
        summary: `The release for ${claimantName(claim)} was cancelled, but its invoice was not.`,
        detailLines: errors,
        claimUrl: adminCaseUrl(claimId),
      }).catch(() => false);
    }
    return errors;
  }
}
