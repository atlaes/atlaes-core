/**
 * Possible duplicates among the credits of a firm (handover v1.2 ch. 07):
 * the same amount, or the same payment reference, within 14 days. Two
 * customers can well get the same amount, so nothing is thrown away: the
 * credit is not booked by itself, and a manager decides with evidence and a
 * reason. The very same row in two files is something else, it is
 * recognised by its hash and counted once ('duplicate' in ./index.ts).
 *
 * Only for GPR cases; CompanyPension credits are booked as before.
 */

import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  statementImports,
  statementLines,
  type StatementLineStatus,
} from '../../drizzle/schema/payout-queue';

export const DUPLICATE_CREDIT_DAYS = 14;

/** The other credit, as staff see it beside the one in question. */
export interface SimilarCredit {
  lineId: string;
  fileName: string;
  lineNo: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  status: StatementLineStatus;
  sameAmount: boolean;
  sameReference: boolean;
  case: { claimId: string; name: string } | null;
}

const other = alias(statementLines, 'other_line');
const plain = (column: unknown) =>
  sql`lower(regexp_replace(trim(coalesce(${column}, '')), '\\s+', ' ', 'g'))`;

/**
 * Credits that came before the given ones, or are booked already, or
 * are handled outside the platform. So of two equal credits in the queue the first can be assigned in the usual way.
 */
export async function similarCredits(
  lineIds: string[],
  tx: any = db
): Promise<Map<string, SimilarCredit[]>> {
  const found = new Map<string, SimilarCredit[]>();
  if (!lineIds.length) return found;
  const sameAmount = sql<boolean>`${other.amount} = ${statementLines.amount}`;
  const sameReference = sql<boolean>`(${plain(other.reference)} <> '' and ${plain(other.reference)} = ${plain(statementLines.reference)})`;
  const rows = await tx
    .select({
      of: statementLines.id,
      lineId: other.id,
      fileName: statementImports.fileName,
      lineNo: other.lineNo,
      valueDate: other.valueDate,
      amount: other.amount,
      reference: other.reference,
      payer: other.payer,
      status: other.status,
      sameAmount,
      sameReference,
      claimId: claimsTable.id,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
    })
    .from(statementLines)
    .innerJoin(
      other,
      and(
        eq(other.lawFirmId, statementLines.lawFirmId),
        ne(other.id, statementLines.id),
        inArray(other.status, ['matched', 'assigned', 'outside', 'unmatched']),
        or(sameAmount, sameReference),
        sql`abs(${other.valueDate} - ${statementLines.valueDate}) <= ${DUPLICATE_CREDIT_DAYS}`,
        or(
          inArray(other.status, ['matched', 'assigned', 'outside']),
          sql`(${other.createdAt}, ${other.lineNo}, ${other.id}) < (${statementLines.createdAt}, ${statementLines.lineNo}, ${statementLines.id})`
        )
      )
    )
    .innerJoin(statementImports, eq(statementImports.id, other.importId))
    .leftJoin(claimsTable, eq(claimsTable.id, other.claimId))
    .where(inArray(statementLines.id, lineIds))
    .orderBy(other.createdAt, other.lineNo);
  for (const { of, claimId, firstName, lastName, ...r } of rows) {
    const list = found.get(of) ?? [];
    list.push({
      ...r,
      amount: r.amount == null ? null : Number(r.amount),
      reference: r.reference ?? '',
      payer: r.payer ?? '',
      case: claimId
        ? { claimId, name: [firstName, lastName].filter(Boolean).join(' ') }
        : null,
    });
    found.set(of, list);
  }
  return found;
}

export const describeSimilar = (credits: SimilarCredit[]): string =>
  credits
    .map(
      (c) =>
        `EUR ${c.amount?.toFixed(2)}, value date ${c.valueDate}, ${c.fileName} line ${c.lineNo}${c.case ? `, case ${c.case.name}` : ''}`
    )
    .join('; ');
