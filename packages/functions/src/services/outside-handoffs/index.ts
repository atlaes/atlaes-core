/**
 * "Handled outside platform" (handover v1.2 ch. 05) for a DRV letter or a
 * statement line whose case is not on the platform. It records who took it
 * over, by when, and the acknowledgement: responsibility only. No claim,
 * booking, message, invoice or payout follows, also not later: every
 * automatic step works on other states (matching on 'needs_review', booking
 * on 'unmatched'), and a second upload still finds the row by its hash.
 *
 * The item stays open until the acknowledgement. An item that was already
 * acted on in the platform is refused; money booked to a case has to be
 * reversed by a manager first.
 *
 * For the later money-received screens (tasks 99–109): the marker of a
 * payment is statement_lines.status = 'outside' plus its row here. Read it
 * with `outsidePayments(where, tx)` of ./view.ts, nowhere else.
 *
 * One credit is either booked or outside. Recording it on a claim after it
 * was marked is stopped by `bookedElsewhere`; marking it after it was
 * recorded by hand is stopped here. A manager can confirm either, with a
 * reason, when they are two credits.
 */

import { countsOfLetter, openActionsText } from '../letter-actions/state';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, lawFirms } from '../../drizzle/schema/shared';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  outsideHandoffs,
  type OutsideHandoffRow,
} from '../../drizzle/schema/outside-handoffs';
import {
  fundsReceipts,
  statementImports,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { StatementImportService } from '../statement-import';
import { syncDuplicateTasks } from '../statement-import/duplicate-tasks';
import {
  describeSimilar,
  disputedText,
  markOf,
  similarCredits,
} from '../statement-import/duplicates';
import { StaffRolesService } from '../staff-roles';
import { forbiddenMessage } from '../../utils/staff-roles';
import { lockCredit } from '../payout-queue/booked-elsewhere';
import { StaffTaskSources } from '../staff-tasks/sources';
import { clientLetterReviewed } from '../law-firm-letters';
import {
  handoffsOf,
  itemColumn,
  type OutsideItem,
  type OutsideView,
} from './view';

export type { OutsideItem, OutsideView };

export class OutsideError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 409,
    readonly code?: 'recorded_by_hand' | 'possible_duplicate'
  ) {
    super(message);
  }
}

export interface OutsideInput {
  externalReference: string;
  /** Free text: they need no account here. */
  responsiblePerson: string;
  /** Also a day that has passed. Null: none, with the reason. */
  deadline: string | null;
  noDeadlineReason: string | null;
  handoffNote: string;
}

/** Locks the letter, checks its state and marks it. */
async function markLetter(
  tx: any,
  id: string
): Promise<{ status: string; nextStepStatus: string | null }> {
  const [l]: (typeof lawFirmLetters.$inferSelect)[] = await tx
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, id))
    .for('update');
  if (!l) throw new OutsideError('Letter not found', 404);
  if (l.status === 'outside')
    throw new OutsideError('This letter is already handled outside.');
  if (l.channel === 'client_decision')
    throw new OutsideError(
      'This is the client’s copy of the refund decision. Verify and publish it, or reject the upload, under Payout on the claim.'
    );
  if (l.status === 'dismissed' || l.nextStepStatus === 'done')
    throw new OutsideError('This letter was already handled in the platform.');
  const { required } = await countsOfLetter(tx, id);
  if (required)
    throw new OutsideError(
      `${openActionsText(required)}. Settle them before the letter is handed over.`
    );
  await tx
    .update(lawFirmLetters)
    .set({
      status: 'outside',
      nextStepStatus: 'pending',
      updatedAt: new Date(),
    })
    .where(eq(lawFirmLetters.id, id));
  return { status: l.status, nextStepStatus: l.nextStepStatus };
}

async function markLine(
  tx: any,
  id: string,
  actorId: string,
  /** A manager checked that it is not the money recorded by hand. */
  recordedReason: string | null,
  /** What shows that a possible duplicate is a payment of its own. */
  duplicateEvidence: string | null
): Promise<{
  previous: { status: string; nextStepStatus: null };
  /** For the log: the possible duplicate that was decided here. */
  duplicate: { evidence: string; similarCredits: string[] } | null;
}> {
  const [seen]: (typeof statementLines.$inferSelect)[] = await tx
    .select()
    .from(statementLines)
    .where(eq(statementLines.id, id));
  // Before the line, in the order of a booking.
  if (seen?.amount != null)
    await lockCredit(tx, seen.lawFirmId, Number(seen.amount));
  const [l]: (typeof statementLines.$inferSelect)[] = await tx
    .select()
    .from(statementLines)
    .where(eq(statementLines.id, id))
    .for('update');
  if (!l) throw new OutsideError('Payment not found', 404);
  if (l.status === 'outside')
    throw new OutsideError('This payment is already handled outside.');
  const [booked] = await tx
    .select({ id: fundsReceipts.id })
    .from(fundsReceipts)
    .where(eq(fundsReceipts.statementLineId, id))
    .limit(1);
  if (booked || l.status === 'matched' || l.status === 'assigned')
    throw new OutsideError(
      'This payment is booked to a case. A manager has to reverse that first.'
    );
  if (l.status !== 'unmatched')
    throw new OutsideError(
      'Only a payment that waits for a case can be marked.'
    );
  const byHand = await StatementImportService.handRecorded(l, null, tx);
  if (byHand.length && !recordedReason)
    throw new OutsideError(
      `The same amount was recorded by hand on a claim: ${byHand.map((r) => r.text).join('; ')}. If it is the same money, it is not handled outside: assign or dismiss this payment. If it is another payment, a manager can confirm that with a reason.`,
      409,
      'recorded_by_hand'
    );
  // A possible duplicate is handed over by a manager only, with evidence.
  const similar = (await similarCredits([id], tx)).get(id) ?? [];
  const mark = markOf(l);
  const duplicate =
    !!mark ||
    (similar.length > 0 &&
      !(await StatementImportService.onlyForCompanyPension(l, tx)));
  if (duplicate) {
    const found = similar.length
      ? `Possible duplicate: ${describeSimilar(similar)}.`
      : disputedText(mark!);
    if (
      !(await StaffRolesService.staffCan(actorId, 'money.approve_difference'))
    )
      throw new OutsideError(
        `${found} ${forbiddenMessage('money.approve_difference')}`,
        403
      );
    if (!duplicateEvidence)
      throw new OutsideError(
        `${found} Record what shows that it is a payment of its own; if it is the same payment, dismiss this line`,
        409,
        'possible_duplicate'
      );
  }
  for (const claimId of new Set(byHand.map((r) => r.claimId)))
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'payout_funds_outside_confirmed',
      resource: 'claim',
      resourceId: claimId,
      details: {
        statementLineId: id,
        amountEur: Number(l.amount),
        valueDate: l.valueDate,
        reason: recordedReason,
      },
    });
  await tx
    .update(statementLines)
    .set({ status: 'outside', claimId: null, bookingStartedAt: null })
    .where(eq(statementLines.id, id));
  await StatementImportService.refreshCounts(l.importId, tx);
  return {
    previous: { status: l.status, nextStepStatus: null },
    duplicate: duplicate
      ? {
          evidence: duplicateEvidence!,
          similarCredits: similar.map((c) => c.lineId),
        }
      : null,
  };
}

const audit = (
  tx: any,
  item: OutsideItem,
  id: string,
  action: string,
  actorId: string,
  details: Record<string, unknown>
) =>
  tx.insert(auditLogs).values({
    userId: actorId,
    action: `outside_${action}`,
    resource: item === 'letter' ? 'law_firm_letter' : 'statement_line',
    resourceId: id,
    details,
  });

/** The record in force, locked. */
async function current(
  tx: any,
  item: OutsideItem,
  id: string
): Promise<OutsideHandoffRow> {
  const [row] = await tx
    .select()
    .from(outsideHandoffs)
    .where(and(eq(itemColumn(item), id), isNull(outsideHandoffs.reversedAt)))
    .for('update');
  if (!row)
    throw new OutsideError('This is not handled outside the platform.', 404);
  return row;
}

const view = async (item: OutsideItem, id: string): Promise<OutsideView> =>
  (await handoffsOf(item, [id])).get(id)!;

export class OutsideHandoffService {
  static async handOver(
    item: OutsideItem,
    id: string,
    input: OutsideInput,
    actorId: string,
    opts: {
      recordedReason?: string | null;
      duplicateEvidence?: string | null;
    } = {}
  ): Promise<OutsideView> {
    await db.transaction(async (tx: any) => {
      const { previous, duplicate } =
        item === 'letter'
          ? { previous: await markLetter(tx, id), duplicate: null }
          : await markLine(
              tx,
              id,
              actorId,
              opts.recordedReason ?? null,
              opts.duplicateEvidence?.trim() || null
            );
      const [row] = await tx
        .insert(outsideHandoffs)
        .values({
          ...(item === 'letter' ? { letterId: id } : { statementLineId: id }),
          ...input,
          previous,
          createdBy: actorId,
        })
        .returning();
      await audit(tx, item, id, 'handoff_recorded', actorId, {
        ...input,
        ...(opts.recordedReason ? { recordedReason: opts.recordedReason } : {}),
        ...(duplicate ?? {}),
      });
      await StaffTaskSources.outsideChanged(tx, row, {
        actorId,
        reason: 'Handled outside the platform',
      });
    });
    if (item === 'statement_line') await syncDuplicateTasks(actorId);
    return view(item, id);
  }

  /** The person outside confirmed that they have it: the item is closed. */
  static async acknowledge(
    item: OutsideItem,
    id: string,
    note: string,
    actorId: string
  ): Promise<OutsideView> {
    await db.transaction(async (tx: any) => {
      const row = await current(tx, item, id);
      if (row.acknowledgedAt)
        throw new OutsideError('The acknowledgement is already recorded.');
      const now = new Date();
      const [done] = await tx
        .update(outsideHandoffs)
        .set({
          acknowledgedAt: now,
          acknowledgedBy: actorId,
          acknowledgedNote: note,
        })
        .where(eq(outsideHandoffs.id, row.id))
        .returning();
      if (item === 'letter') {
        const [letter] = await tx
          .update(lawFirmLetters)
          .set({
            nextStepStatus: 'done',
            handledBy: actorId,
            handledAt: now,
            handledNote: note,
            updatedAt: now,
          })
          .where(eq(lawFirmLetters.id, id))
          .returning();
        await clientLetterReviewed(tx, letter, actorId);
      }
      await audit(tx, item, id, 'handoff_acknowledged', actorId, { note });
      await StaffTaskSources.outsideChanged(tx, done, {
        actorId,
        reason: `Acknowledged: ${note}`,
      });
    });
    return view(item, id);
  }

  /** Marked by mistake: the item goes back to where it was. */
  static async reverse(
    item: OutsideItem,
    id: string,
    reason: string,
    actorId: string
  ): Promise<void> {
    await db.transaction(async (tx: any) => {
      const row = await current(tx, item, id);
      const [reversed] = await tx
        .update(outsideHandoffs)
        .set({
          reversedAt: new Date(),
          reversedBy: actorId,
          reversedReason: reason,
        })
        .where(eq(outsideHandoffs.id, row.id))
        .returning();
      if (item === 'letter')
        await tx
          .update(lawFirmLetters)
          .set({
            status: row.previous?.status ?? 'needs_review',
            nextStepStatus: row.previous?.nextStepStatus ?? null,
            handledBy: null,
            handledAt: null,
            handledNote: null,
            updatedAt: new Date(),
          })
          .where(eq(lawFirmLetters.id, id));
      else {
        const [line] = await tx
          .update(statementLines)
          .set({ status: 'unmatched' })
          .where(eq(statementLines.id, id))
          .returning({ importId: statementLines.importId });
        await StatementImportService.refreshCounts(line.importId, tx);
      }
      await audit(tx, item, id, 'handoff_reversed', actorId, { reason });
      await StaffTaskSources.outsideChanged(tx, reversed, {
        actorId,
        reason: `Back in the platform: ${reason}`,
      });
    });
    if (item === 'statement_line') await syncDuplicateTasks(actorId);
  }

  /** Payments handled outside: open ones first, then the newest. */
  static async listPayments(): Promise<
    {
      id: string;
      amount: number | null;
      valueDate: string | null;
      reference: string;
      payer: string;
      fileName: string;
      lineNo: number;
      firm: string | null;
      outside: OutsideView;
    }[]
  > {
    const rows = await db
      .select({
        line: statementLines,
        fileName: statementImports.fileName,
        firm: lawFirms.name,
      })
      .from(statementLines)
      .innerJoin(
        statementImports,
        eq(statementImports.id, statementLines.importId)
      )
      .leftJoin(lawFirms, eq(lawFirms.id, statementLines.lawFirmId))
      .where(eq(statementLines.status, 'outside'))
      .orderBy(desc(statementLines.valueDate));
    type Row = (typeof rows)[number];
    const handoffs = await handoffsOf(
      'statement_line',
      rows.map((r: Row) => r.line.id)
    );
    return rows
      .flatMap((r: Row) => {
        const outside = handoffs.get(r.line.id);
        return outside
          ? [
              {
                id: r.line.id,
                amount: r.line.amount == null ? null : Number(r.line.amount),
                valueDate: r.line.valueDate,
                reference: r.line.reference ?? '',
                payer: r.line.payer ?? '',
                fileName: r.fileName,
                lineNo: r.line.lineNo,
                firm: r.firm,
                outside,
              },
            ]
          : [];
      })
      .sort(
        (a: { outside: OutsideView }, b: { outside: OutsideView }) =>
          Number(!!a.outside.acknowledgedAt) -
          Number(!!b.outside.acknowledgedAt)
      );
  }
}
