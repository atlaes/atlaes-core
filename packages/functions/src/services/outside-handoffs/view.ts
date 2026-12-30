/** Reading the "Handled outside platform" records; rules in ./index.ts. */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import {
  outsideHandoffs,
  type OutsideHandoffRow,
} from '../../drizzle/schema/outside-handoffs';

export type OutsideItem = 'letter' | 'statement_line';

export interface OutsideView {
  id: string;
  externalReference: string;
  responsiblePerson: string;
  deadline: string;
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
  ids: string[]
): Promise<Map<string, OutsideView>> {
  if (!ids.length) return new Map();
  const ack = alias(users, 'ack');
  const rows: {
    row: OutsideHandoffRow;
    createdBy: string | null;
    acknowledgedBy: string | null;
  }[] = await db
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
