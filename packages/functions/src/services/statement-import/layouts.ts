/**
 * What staff confirmed about a layout: which column is which and how the
 * file shows outgoing payments. One answer per law firm and exact heading
 * row counts at a time. A manager can withdraw it, with or without the right
 * one: nothing is read with it from then on, and the next file of the layout
 * waits until staff confirm it again. Withdrawn answers stay on record with
 * the bookings they made.
 */

import { createHash } from 'crypto';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../utils/db';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import {
  fundsReceipts,
  statementImports,
  statementLayouts,
  statementLines,
  type StatementLayoutRow,
} from '../../drizzle/schema/payout-queue';
import { bookingsOf, type StatementBooking } from './bookings';
import { isCompleteMap, layoutKey, type StatementColumnMap } from './columns';
import { lockStatements } from './receive';

export const layoutHash = (headers: string[]) =>
  createHash('md5').update(layoutKey(headers)).digest('hex');

/** The answer that counts for files with these columns. */
export async function activeLayout(
  firmId: string,
  headers: string[],
  tx: any = db
): Promise<StatementLayoutRow | null> {
  const [row] = await tx
    .select()
    .from(statementLayouts)
    .where(
      and(
        eq(statementLayouts.lawFirmId, firmId),
        eq(statementLayouts.layoutHash, layoutHash(headers)),
        isNull(statementLayouts.withdrawnAt)
      )
    );
  return row ?? null;
}

/** What a manager said is right when withdrawing the last answer. */
export async function correctionFor(
  firmId: string,
  headers: string[]
): Promise<StatementColumnMap | null> {
  const [row] = await db
    .select({ correction: statementLayouts.correction })
    .from(statementLayouts)
    .where(
      and(
        eq(statementLayouts.lawFirmId, firmId),
        eq(statementLayouts.layoutHash, layoutHash(headers)),
        isNotNull(statementLayouts.withdrawnAt)
      )
    )
    .orderBy(desc(statementLayouts.withdrawnAt))
    .limit(1);
  const map = row?.correction as Partial<StatementColumnMap> | null;
  return isCompleteMap(map) ? map : null;
}

const answers = (m: StatementColumnMap) =>
  JSON.stringify([
    m.valueDate,
    m.amount,
    m.reference,
    m.payer ?? null,
    m.amountSigned ?? null,
    m.incomingColumn ?? null,
    Object.entries(m.meanings ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
  ]);

export const sameAnswers = Object.assign(
  (a: StatementColumnMap, b: StatementColumnMap) => answers(a) === answers(b),
  { key: answers }
);

/** Within the transaction that stores the rows, under the firm's lock. */
export async function saveLayout(
  tx: any,
  input: {
    firmId: string;
    headers: string[];
    columnMap: StatementColumnMap;
    /** Of this file (./gate.ts); added to those confirmed before. */
    profile: string[];
    actorId: string;
    /** The actor vouches as a manager. */
    manager: boolean;
    importId: string;
  }
): Promise<string> {
  const now = await activeLayout(input.firmId, input.headers, tx);
  if (
    now &&
    sameAnswers(now.columnMap as StatementColumnMap, input.columnMap)
  ) {
    // A manager vouches for this file, not for what others confirmed before.
    const first = input.manager && !now.managerConfirmed;
    const before = first ? [] : (now.profile ?? []);
    const added = input.profile.filter((f) => !before.includes(f));
    if (!added.length && !first) return now.id;
    await tx
      .update(statementLayouts)
      .set({
        profile: [...before, ...added],
        managerConfirmed: input.manager,
        ...(first
          ? { confirmedBy: input.actorId, confirmedAt: new Date() }
          : {}),
      })
      .where(eq(statementLayouts.id, now.id));
    await tx.insert(auditLogs).values({
      userId: input.actorId,
      action: 'statement_layout_confirmed',
      resource: 'law_firm',
      resourceId: input.firmId,
      details: {
        layoutId: now.id,
        importId: input.importId,
        added,
        manager: input.manager,
      },
    });
    return now.id;
  }
  if (now)
    await tx
      .update(statementLayouts)
      .set({
        withdrawnAt: new Date(),
        withdrawnBy: input.actorId,
        withdrawReason: 'Replaced by a new confirmation.',
      })
      .where(eq(statementLayouts.id, now.id));
  const [row] = await tx
    .insert(statementLayouts)
    .values({
      lawFirmId: input.firmId,
      layout: layoutKey(input.headers),
      layoutHash: layoutHash(input.headers),
      columnMap: input.columnMap,
      profile: input.profile,
      managerConfirmed: input.manager,
      confirmedBy: input.actorId,
    })
    .returning({ id: statementLayouts.id });
  await tx.insert(auditLogs).values({
    userId: input.actorId,
    action: 'statement_layout_confirmed',
    resource: 'law_firm',
    resourceId: input.firmId,
    details: {
      layoutId: row.id,
      importId: input.importId,
      columnMap: input.columnMap,
      manager: input.manager,
      replaces: now?.id ?? null,
    },
  });
  return row.id;
}

export interface SavedLayout {
  id: string;
  firm: { id: string; name: string };
  headers: string[];
  columnMap: StatementColumnMap;
  /** Null when it was confirmed before this was kept. */
  confirmedBy: string | null;
  confirmedAt: string;
  withdrawn: {
    at: string;
    by: string | null;
    reason: string | null;
    correction: StatementColumnMap | null;
  } | null;
  files: number;
  bookings: number;
}

/** Every answer, those that count first. */
export async function listLayouts(): Promise<SavedLayout[]> {
  const confirmer = alias(users, 'confirmer');
  const withdrawer = alias(users, 'withdrawer');
  const rows = await db
    .select({
      row: statementLayouts,
      firm: lawFirms.name,
      confirmedBy: confirmer.email,
      withdrawnBy: withdrawer.email,
      files: sql<number>`(select count(*)::int from claims.statement_imports i where i.layout_id = ${statementLayouts.id})`,
      bookings: sql<number>`(select count(*)::int from claims.statement_imports i
        join claims.statement_lines l on l.import_id = i.id
        join claims.funds_receipts r on r.statement_line_id = l.id
        where i.layout_id = ${statementLayouts.id})`,
    })
    .from(statementLayouts)
    .leftJoin(lawFirms, eq(lawFirms.id, statementLayouts.lawFirmId))
    .leftJoin(confirmer, eq(confirmer.id, statementLayouts.confirmedBy))
    .leftJoin(withdrawer, eq(withdrawer.id, statementLayouts.withdrawnBy))
    .orderBy(
      sql`${statementLayouts.withdrawnAt} desc nulls first`,
      desc(statementLayouts.confirmedAt)
    );
  return rows.map(
    ({ row, firm, confirmedBy, withdrawnBy, files, bookings }) => ({
      id: row.id,
      firm: { id: row.lawFirmId, name: firm ?? 'Unknown firm' },
      headers: JSON.parse(row.layout) as string[],
      columnMap: row.columnMap as StatementColumnMap,
      confirmedBy,
      confirmedAt: row.confirmedAt.toISOString(),
      withdrawn: row.withdrawnAt
        ? {
            at: row.withdrawnAt.toISOString(),
            by: withdrawnBy,
            reason: row.withdrawReason,
            correction: (row.correction as StatementColumnMap | null) ?? null,
          }
        : null,
      files,
      bookings,
    })
  );
}

/** The bookings of every file that was read with this answer. */
export async function layoutBookings(
  layoutId: string
): Promise<StatementBooking[]> {
  const [layout] = await db
    .select({ id: statementLayouts.id })
    .from(statementLayouts)
    .where(eq(statementLayouts.id, layoutId));
  if (!layout) throw new Error('Saved answer not found');
  const files = await db
    .select({ id: statementImports.id })
    .from(statementImports)
    .where(eq(statementImports.layoutId, layoutId));
  return bookingsOf(files.map((f) => f.id));
}

/**
 * Nothing is read with this answer any more. Money already booked with it
 * stays booked; it is returned so that a manager can check it.
 */
export async function withdrawLayout(input: {
  layoutId: string;
  reason: string;
  /** What is right; suggested, not used, for the next file. */
  correction?: StatementColumnMap | null;
  actorId: string;
  ip?: string | null;
}): Promise<StatementBooking[]> {
  const [layout] = await db
    .select()
    .from(statementLayouts)
    .where(eq(statementLayouts.id, input.layoutId));
  if (!layout) throw new Error('Saved answer not found');
  const headers = JSON.parse(layout.layout) as string[];
  const c = input.correction;
  const unknown = c
    ? [
        c.valueDate,
        c.amount,
        c.reference,
        ...(c.payer ? [c.payer] : []),
        ...(c.incomingColumn ? [c.incomingColumn] : []),
        ...Object.keys(c.meanings ?? {}),
      ].find((h) => !headers.includes(h))
    : undefined;
  if (unknown !== undefined)
    throw new Error(`Invalid correction: there is no column "${unknown}"`);

  await db.transaction(async (tx: any) => {
    // Not while a file of this firm is being stored with the answer.
    await lockStatements(tx, layout.lawFirmId);
    const [done] = await tx
      .update(statementLayouts)
      .set({
        withdrawnAt: new Date(),
        withdrawnBy: input.actorId,
        withdrawReason: input.reason,
        correction: c ?? null,
      })
      .where(
        and(
          eq(statementLayouts.id, layout.id),
          isNull(statementLayouts.withdrawnAt)
        )
      )
      .returning({ id: statementLayouts.id });
    if (!done)
      throw new Error('Invalid state: this answer was already withdrawn');
    // Bookings that stopped halfway: a repeated upload must not finish them.
    await tx
      .update(statementLines)
      .set({
        claimId: null,
        bookingStartedAt: null,
        suggestedClaimIds: sql`jsonb_build_array(${statementLines.claimId})`,
        resolutionNote:
          'Not booked: a manager withdrew the answer this file was read with. Compare the row with the bank statement before you assign it.',
      })
      .where(
        and(
          eq(statementLines.status, 'unmatched'),
          isNotNull(statementLines.claimId),
          isNotNull(statementLines.bookingStartedAt),
          inArray(
            statementLines.importId,
            tx
              .select({ id: statementImports.id })
              .from(statementImports)
              .where(eq(statementImports.layoutId, layout.id))
          ),
          notExists(
            tx
              .select({ id: fundsReceipts.id })
              .from(fundsReceipts)
              .where(eq(fundsReceipts.statementLineId, statementLines.id))
          )
        )
      );
    await tx.insert(auditLogs).values({
      userId: input.actorId,
      action: 'statement_layout_withdrawn',
      resource: 'law_firm',
      resourceId: layout.lawFirmId,
      details: {
        layoutId: layout.id,
        reason: input.reason,
        columnMap: layout.columnMap,
        correction: c ?? null,
      },
      ipAddress: input.ip ?? null,
    });
  });
  return layoutBookings(layout.id);
}
