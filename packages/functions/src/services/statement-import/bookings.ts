/**
 * The money booked from bank statements, and undoing all of one upload in
 * one step. Each booking is undone by the same action as on the case
 * (PayoutFlowService.cancelRelease): its release and invoice are cancelled,
 * the credit goes back to the queue without a case, and it is logged. Once
 * the client has signed, nothing is undone here.
 */

import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  statementImports,
  statementLines,
} from '../../drizzle/schema/payout-queue';

import type { OverrideNote } from './gate';

export interface StatementBooking {
  lineId: string;
  importId: string;
  fileName: string;
  lineNo: number;
  valueDate: string;
  amount: number;
  reference: string;
  claimId: string;
  name: string;
  releaseId: string | null;
  /** Why it cannot be undone with its upload; null if it can. */
  blocked: string | null;
  /** The file was refused and a manager had it booked. */
  override: OverrideNote | null;
}

const SIGNED = 'The client has already signed the payment instruction.';

export const overrideNote = (
  reason: string | null,
  by: string | null,
  at: Date | null
): OverrideNote | null =>
  reason ? { reason, by, at: at?.toISOString() ?? null } : null;

/** For the releases of a case: which ones come from an overridden file. */
export async function overridesOfReleases(
  releaseIds: string[]
): Promise<Map<string, OverrideNote>> {
  if (!releaseIds.length) return new Map();
  const rows = await db
    .select({
      releaseId: fundsReceipts.payoutReleaseId,
      reason: statementImports.overrideReason,
      at: statementImports.overrideAt,
      by: users.email,
    })
    .from(fundsReceipts)
    .innerJoin(
      statementLines,
      eq(statementLines.id, fundsReceipts.statementLineId)
    )
    .innerJoin(
      statementImports,
      eq(statementImports.id, statementLines.importId)
    )
    .leftJoin(users, eq(users.id, statementImports.overrideBy))
    .where(inArray(fundsReceipts.payoutReleaseId, releaseIds));
  return new Map(
    rows.flatMap((r) => {
      const note = overrideNote(r.reason, r.by, r.at);
      return note && r.releaseId ? [[r.releaseId, note] as const] : [];
    })
  );
}

export async function bookingsOf(
  importIds: string[]
): Promise<StatementBooking[]> {
  if (!importIds.length) return [];
  const rows = await db
    .select({
      lineId: statementLines.id,
      importId: statementLines.importId,
      fileName: statementImports.fileName,
      lineNo: statementLines.lineNo,
      valueDate: fundsReceipts.valueDate,
      amount: fundsReceipts.amountReceived,
      reference: statementLines.reference,
      claimId: fundsReceipts.claimId,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      releaseId: payoutReleases.id,
      status: payoutReleases.status,
      overrideReason: statementImports.overrideReason,
      overrideAt: statementImports.overrideAt,
      overrideBy: users.email,
      version: payoutReleases.instructionVersion,
    })
    .from(fundsReceipts)
    .innerJoin(
      statementLines,
      eq(statementLines.id, fundsReceipts.statementLineId)
    )
    .innerJoin(
      statementImports,
      eq(statementImports.id, statementLines.importId)
    )
    .innerJoin(claimsTable, eq(claimsTable.id, fundsReceipts.claimId))
    .leftJoin(users, eq(users.id, statementImports.overrideBy))
    .leftJoin(
      payoutReleases,
      eq(payoutReleases.id, fundsReceipts.payoutReleaseId)
    )
    .where(inArray(statementLines.importId, importIds))
    .orderBy(asc(statementImports.createdAt), asc(statementLines.lineNo));
  const releaseIds = rows.flatMap((r) => r.releaseId ?? []);
  const inRelease = releaseIds.length
    ? await db
        .select({
          releaseId: fundsReceipts.payoutReleaseId,
          lineId: fundsReceipts.statementLineId,
        })
        .from(fundsReceipts)
        .where(inArray(fundsReceipts.payoutReleaseId, releaseIds))
    : [];
  return rows.map(
    ({
      firstName,
      lastName,
      status,
      version,
      overrideReason,
      overrideAt,
      overrideBy,
      ...r
    }) => ({
      ...r,
      override: overrideNote(overrideReason, overrideBy, overrideAt),
      amount: Number(r.amount),
      reference: r.reference ?? '',
      name: [firstName, lastName].filter(Boolean).join(' '),
      blocked:
        status === 'signed' || (version ?? 1) > 1 // signed before, new account
          ? SIGNED
          : status !== 'open'
            ? 'There is no open payment instruction for it.'
            : inRelease.some(
                  (x) =>
                    x.releaseId === r.releaseId &&
                    !rows.some(
                      (o) => o.lineId === x.lineId && o.importId === r.importId
                    )
                )
              ? 'Its payment instruction also covers money that is not from this file.'
              : null,
    })
  );
}

export interface UndoResult {
  undone: StatementBooking[];
  /** Cannot be undone here: to be handled on the case. */
  blocked: StatementBooking[];
}

/**
 * All bookings of one upload, or none: with a blocked one nothing is undone
 * unless `leaveBlocked` says to undo the others. A second call goes on
 * where the first one stopped.
 */
export async function undoUpload(input: {
  importId: string;
  reason: string;
  leaveBlocked?: boolean;
  actorId: string;
  ip?: string | null;
}): Promise<UndoResult> {
  const [imp] = await db
    .select()
    .from(statementImports)
    .where(eq(statementImports.id, input.importId));
  if (!imp) throw new Error('Statement not found');
  const bookings = await bookingsOf([imp.id]);
  if (!bookings.length)
    throw new Error('Invalid state: this file has no bookings');
  const blocked = bookings.filter((b) => b.blocked);
  if (blocked.length && !input.leaveBlocked) return { undone: [], blocked };

  const { PayoutFlowService } = await import('../payout-flow');
  const undone: StatementBooking[] = [];
  const releases = new Set<string>();
  for (const b of bookings) {
    if (b.blocked) continue;
    try {
      if (!releases.has(b.releaseId!))
        await PayoutFlowService.cancelRelease(
          b.releaseId!,
          { reason: `Upload "${imp.fileName}" undone: ${input.reason}` },
          { id: input.actorId }
        );
      releases.add(b.releaseId!);
      undone.push(b);
      await db
        .update(statementLines)
        .set({
          resolutionNote: `Undone with the whole upload: ${input.reason}. Compare the row with the bank statement: dismiss it if the money went out.`,
        })
        .where(
          and(
            eq(statementLines.id, b.lineId),
            eq(statementLines.status, 'unmatched')
          )
        );
    } catch (error) {
      if (undone.includes(b)) continue;
      // For example signed a moment ago. The others go on.
      logger.error('[Statement] undo failed', toErrorMeta(error));
      blocked.push({
        ...b,
        blocked: error instanceof Error ? error.message : 'It failed.',
      });
    }
  }
  await db.insert(auditLogs).values({
    userId: input.actorId,
    action: 'statement_bookings_undone',
    resource: 'law_firm',
    resourceId: imp.lawFirmId,
    details: {
      importId: imp.id,
      fileName: imp.fileName,
      reason: input.reason,
      undone: undone.map((b) => ({
        claimId: b.claimId,
        releaseId: b.releaseId,
      })),
      blocked: blocked.map((b) => ({ claimId: b.claimId, why: b.blocked })),
    },
    ipAddress: input.ip ?? null,
  });
  return { undone, blocked };
}
