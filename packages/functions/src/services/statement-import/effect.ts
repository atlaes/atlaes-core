/**
 * What the answers of staff about a layout would do to the whole file,
 * shown before they confirm, and amount columns that cannot be right. What
 * else is refused, and who gets past it: ./gate.ts.
 */

import {
  bookingDateOf,
  parseAmount,
  datedRows,
  tableHeaders,
  type ParsedStatement,
  type StatementColumnMap,
  type StatementRow,
} from './columns';
import { isBalanceHeading, isDebitHeading } from './direction';
import type { Period } from './coverage';
import type { CellValue } from './xlsx';

export interface EffectRow {
  line: number;
  valueDate: string | null;
  amount: number | null;
  /** The amount as the file has it. */
  written: string;
  reference: string;
  payer: string;
  /** What else the row says: "Code: A". It may show a wrong direction. */
  other: string;
  /** Why it is skipped. */
  reason: string | null;
}
interface EffectGroup {
  count: number;
  /** Without a sign, in EUR. */
  total: number;
  /** Every row of the file in this group: nobody confirms unseen rows. */
  rows: EffectRow[];
}
export interface LayoutEffect {
  incoming: EffectGroup;
  outgoing: EffectGroup;
  /** Not booked: unclear, without a date, a balance or zero. */
  unclear: Omit<EffectGroup, 'total'> & {
    reasons: { reason: string; count: number }[];
  };
  /** First and last booking in the file. */
  period: Period | null;
}

const NO_DATE = 'The value date could not be read.';

/** Why a row is neither incoming nor outgoing; null if it is one. */
const skipped = (r: StatementRow): string | null =>
  !r.valueDate
    ? NO_DATE
    : r.direction === 'unknown' || r.amount == null
      ? (r.reason ?? 'The amount could not be read.')
      : r.amount === 0
        ? 'The amount is zero.'
        : null;

const group = (
  rows: StatementRow[],
  amounts: string[],
  mapped: (string | null)[]
): EffectGroup => ({
  count: rows.length,
  total:
    rows.reduce((n, r) => n + Math.round(Math.abs(r.amount ?? 0) * 100), 0) /
    100,
  rows: rows.map((r) => ({
    line: r.line,
    valueDate: r.valueDate,
    amount: r.amount,
    written:
      amounts.map((h) => r.raw[h]).find((t) => t && parseAmount(t) !== 0) ??
      amounts.map((h) => r.raw[h]).find(Boolean) ??
      '',
    reference: r.reference,
    payer: r.payer,
    other: Object.entries(r.raw)
      .filter(([h]) => !mapped.includes(h))
      .map(([h, text]) => `${h}: ${text}`)
      .join(' · '),
    reason: skipped(r),
  })),
});

/**
 * The groups that storing the rows makes of them. Everything that asks how
 * many rows came in or went out asks here.
 */
export function layoutEffect(
  parsed: Pick<ParsedStatement, 'rows' | 'headers' | 'amountColumns'>,
  map?: StatementColumnMap
): LayoutEffect {
  const { rows } = parsed;
  const amounts = parsed.amountColumns.map((i) => parsed.headers[i]);
  const mapped = map
    ? [map.valueDate, map.reference, map.payer, map.amount]
    : [];
  const left = rows.filter((r) => skipped(r));
  const { count, rows: all } = group(left, amounts, mapped);
  const reasons = new Map<string, number>();
  for (const r of left)
    reasons.set(skipped(r)!, (reasons.get(skipped(r)!) ?? 0) + 1);
  const days = rows
    .flatMap((r) => bookingDateOf(r.raw) ?? r.valueDate ?? [])
    .sort();
  const going = (direction: 'credit' | 'debit') =>
    group(
      rows.filter((r) => !skipped(r) && r.direction === direction),
      amounts,
      mapped
    );
  return {
    period: days.length ? { from: days[0], to: days[days.length - 1] } : null,
    incoming: going('credit'),
    outgoing: going('debit'),
    unclear: {
      count,
      rows: all,
      reasons: [...reasons].map(([reason, n]) => ({ reason, count: n })),
    },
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

/** Why the chosen amount column cannot be right; empty if it can. */
export function implausible(
  grid: CellValue[][],
  headerRowIndex: number,
  map: StatementColumnMap
): string[] {
  const headers = tableHeaders(grid, headerRowIndex);
  const rows = datedRows(grid, headerRowIndex, headers.indexOf(map.valueDate));
  const chosen = headers.indexOf(map.amount);
  const mapped = [map.valueDate, map.reference, map.payer];
  const others = headers.flatMap((h, i) =>
    i === chosen || mapped.includes(h) || isBalanceHeading(h) ? [] : [i]
  );
  if (isBalanceHeading(map.amount) || isRunningBalance(rows, chosen, others))
    return [
      `The column "${map.amount}" is a running balance, not the amount of each payment. Choose the column with the amounts.`,
    ];
  if (isDebitHeading(map.amount))
    return [
      `The column "${map.amount}" holds outgoing payments. Choose the column with the incoming amounts.`,
    ];
  return [];
}
