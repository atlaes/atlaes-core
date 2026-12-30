/**
 * What the answers of staff about a layout would do to the whole file,
 * shown before they confirm, and the answers that cannot be true. Those are
 * refused by the server, whoever gives them, and a saved answer that cannot
 * be true for a later file is not used for it.
 */

import {
  parseAmount,
  tableHeaders,
  type ParsedStatement,
  type StatementColumnMap,
  type StatementRow,
} from './columns';
import { isBalanceHeading, isDebitHeading } from './direction';
import type { CellValue } from './xlsx';

export const EFFECT_SAMPLE = 5;

export interface EffectRow {
  line: number;
  valueDate: string | null;
  amount: number | null;
  reference: string;
  payer: string;
  /** Why it is unclear. */
  reason: string | null;
}
interface EffectGroup {
  count: number;
  /** Without a sign, in EUR. */
  total: number;
  /** The first rows of the file in this group. */
  rows: EffectRow[];
}
export interface LayoutEffect {
  incoming: EffectGroup;
  outgoing: EffectGroup;
  unclear: Omit<EffectGroup, 'total'>;
}

const NO_DATE = 'The value date could not be read.';

const group = (rows: StatementRow[]): EffectGroup => ({
  count: rows.length,
  total:
    rows.reduce((n, r) => n + Math.round(Math.abs(r.amount ?? 0) * 100), 0) /
    100,
  rows: rows.slice(0, EFFECT_SAMPLE).map((r) => ({
    line: r.line,
    valueDate: r.valueDate,
    amount: r.amount,
    reference: r.reference,
    payer: r.payer,
    reason: r.reason ?? (r.valueDate ? null : NO_DATE),
  })),
});

/** The same three groups that storing the rows makes of them. */
export function layoutEffect(rows: StatementRow[]): LayoutEffect {
  const unclear = (r: StatementRow) =>
    r.direction === 'unknown' || r.amount == null || !r.valueDate;
  const { count, rows: first } = group(rows.filter(unclear));
  return {
    incoming: group(
      rows.filter((r) => !unclear(r) && r.direction === 'credit')
    ),
    outgoing: group(rows.filter((r) => !unclear(r) && r.direction === 'debit')),
    unclear: { count, rows: first },
  };
}

const cents = (cell: CellValue | undefined) => {
  const n = parseAmount(cell);
  return n == null ? null : Math.round(n * 100);
};

/**
 * Each value is the one before it plus or minus an amount of its row: a
 * running balance, oldest or newest row first.
 */
export function isRunningBalance(
  rows: CellValue[][],
  chosen: number,
  others: number[]
): boolean {
  const filled = rows.filter((r) => cents(r?.[chosen]) != null);
  if (filled.length < 2) return false;
  const explains = (from: CellValue[], to: CellValue[]) => {
    const value = cents(to[chosen])!;
    const step = Math.abs(value - cents(from[chosen])!);
    return others.some((i) => {
      const n = Math.abs(cents(to[i]) ?? 0);
      // The same amount in a second column explains nothing.
      return n !== 0 && n === step && n !== Math.abs(value);
    });
  };
  const steps = filled.slice(1).map((r, i) => [filled[i], r] as const);
  return (
    steps.every(([a, b]) => explains(a, b)) ||
    steps.every(([a, b]) => explains(b, a))
  );
}

/** Why this choice of columns and answers cannot be right; empty if it can. */
export function implausible(
  grid: CellValue[][],
  headerRowIndex: number,
  map: StatementColumnMap,
  parsed: ParsedStatement
): string[] {
  const headers = tableHeaders(grid, headerRowIndex);
  const rows = grid.slice(headerRowIndex + 1);
  const chosen = headers.indexOf(map.amount);
  const mapped = [map.valueDate, map.reference, map.payer];
  const others = headers.flatMap((h, i) =>
    i === chosen || mapped.includes(h) || isBalanceHeading(h) ? [] : [i]
  );
  if (
    isBalanceHeading(map.amount) ||
    isRunningBalance(
      rows.map((r) => r ?? []),
      chosen,
      others
    )
  )
    return [
      `The column "${map.amount}" is a running balance, not the amount of each payment. Choose the column with the amounts.`,
    ];
  if (isDebitHeading(map.amount))
    return [
      `The column "${map.amount}" holds outgoing payments. Choose the column with the incoming amounts.`,
    ];
  // An empty debit column is normal in a file with incoming payments only.
  const debit = headers.find(
    (h, i) =>
      others.includes(i) && isDebitHeading(h) && rows.some((r) => cents(r?.[i]))
  );
  if (
    debit &&
    !parsed.questions.length &&
    parsed.rows.some((r) => r.direction === 'credit') &&
    !parsed.rows.some((r) => r.direction === 'debit')
  )
    return [
      `Every payment would count as incoming, but the column "${debit}" shows outgoing ones. Check the columns and answers.`,
    ];
  return [];
}
