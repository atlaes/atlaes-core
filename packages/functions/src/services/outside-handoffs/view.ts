/** Reading the "Handled outside platform" records; rules in ./index.ts. */

import { and, desc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { statementLines } from '../../drizzle/schema/payout-queue';
import {
  outsideHandoffs,
  type OutsideHandoffRow,
} from '../../drizzle/schema/outside-handoffs';

import { todayBerlin } from '../payout-flow/deadlines';

export type OutsideItem = 'letter' | 'statement_line';

export interface OutsideView {
  id: string;
  externalReference: string;
  responsiblePerson: string;
  /** Null: there is none, see `noDeadlineReason`. */
  deadline: string | null;
  noDeadlineReason: string | null;
  /** The deadline passed without an acknowledgement. */
  deadlineMissed: boolean;
  handoffNote: string;
  createdAt: string;
  createdBy: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  acknowledgedNote: string | null;
}

export const itemColumn = (item: OutsideItem) =>
  item === 'letter'
    ? outsideHandoffs.letterId
    : outsideHandoffs.statementLineId;

/** The record in force per item; reversed ones are history. */
export async function handoffsOf(
  item: OutsideItem,
  ids: string[],
  exec: any = db
): Promise<Map<string, OutsideView>> {
  if (!ids.length) return new Map();
  const ack = alias(users, 'ack');
  const rows: {
    row: OutsideHandoffRow;
    createdBy: string | null;
    acknowledgedBy: string | null;
  }[] = await exec
    .select({
      row: outsideHandoffs,
      createdBy: users.email,
      acknowledgedBy: ack.email,
    })
    .from(outsideHandoffs)
    .leftJoin(users, eq(users.id, outsideHandoffs.createdBy))
    .leftJoin(ack, eq(ack.id, outsideHandoffs.acknowledgedBy))
    .where(
      and(inArray(itemColumn(item), ids), isNull(outsideHandoffs.reversedAt))
    );
  return new Map(
    rows.map(({ row, createdBy, acknowledgedBy }) => [
      (item === 'letter' ? row.letterId : row.statementLineId)!,
      {
        id: row.id,
        externalReference: row.externalReference,
        responsiblePerson: row.responsiblePerson,
        deadline: row.deadline,
        noDeadlineReason: row.noDeadlineReason,
        deadlineMissed:
          !!row.deadline && !row.acknowledgedAt && row.deadline < todayBerlin(),
        handoffNote: row.handoffNote,
        createdAt: row.createdAt.toISOString(),
        createdBy,
        acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
        acknowledgedBy,
        acknowledgedNote: row.acknowledgedNote,
      },
    ])
  );
}

export interface OutsidePayment {
  statementLineId: string;
  lawFirmId: string;
  amountEur: number | null;
  valueDate: string | null;
  reference: string | null;
  /** Who has it; null only when the record is missing. */
  handoff: OutsideView | null;
}

/**
 * THE way to ask which bank credits are handled outside the platform, for
 * every money screen: statement lines with the status 'outside', newest
 * first, with their record. `where`: conditions on `statementLines`. `exec`:
 * the transaction that is about to book.
 */
export async function outsidePayments(
  where?: SQL,
  exec: any = db
): Promise<OutsidePayment[]> {
  const lines: (typeof statementLines.$inferSelect)[] = await exec
    .select()
    .from(statementLines)
    .where(and(eq(statementLines.status, 'outside'), where))
    .orderBy(desc(statementLines.valueDate));
  // Read apart: without such a line the records are not needed, and money
  // can be booked before migration 0080 ran.
  const handoffs = await handoffsOf(
    'statement_line',
    lines.map((l) => l.id),
    exec
  );
  return lines.map((l) => ({
    statementLineId: l.id,
    lawFirmId: l.lawFirmId,
    amountEur: l.amount == null ? null : Number(l.amount),
    valueDate: l.valueDate,
    reference: l.reference,
    handoff: handoffs.get(l.id) ?? null,
  }));
}
