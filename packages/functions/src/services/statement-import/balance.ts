/**
 * Where a file shows the balance of the account, as a column or as opening
 * and closing balance, incoming minus outgoing has to be the change of it.
 * This finds a wrong direction whatever the layout is.
 */

import { balanceLine } from './balance-line';
import {
  cellText,
  parseAmount,
  tableHeaders,
  type ParsedStatement,
  type StatementRow,
} from './columns';
import { isBalanceHeading, readMark } from './direction';
import type { CellValue } from './xlsx';

/** More rows of unknown direction than this are not tried out. */
const MAX_UNKNOWN = 8;

interface Anchor {
  /** Number of payments before it. */
  at: number;
  cents: number;
}

const centsOf = (n: number | null) => Math.round((n ?? 0) * 100);
const known = (r: StatementRow) =>
  r.direction === 'unknown' ? 0 : centsOf(r.amount);
const total = (rows: StatementRow[]) => rows.reduce((n, r) => n + known(r), 0);

/** An unclear row may have come in, gone out or be no payment. */
function explains(rows: StatementRow[], change: number): boolean {
  const unknown = rows.filter((r) => r.direction === 'unknown' && r.amount);
  if (unknown.length > MAX_UNKNOWN) return false;
  let sums = new Set([total(rows)]);
  for (const r of unknown) {
    const a = centsOf(r.amount);
    // "1.404" can be 1404 or 1,40.
    const sizes = [0, a, -a, Math.round(a / 1000), -Math.round(a / 1000)];
    sums = new Set([...sums].flatMap((s) => sizes.map((x) => s + x)));
  }
  return sums.has(change);
}

const eur = (cents: number) => `EUR ${(cents / 100).toFixed(2)}`;

/** Null: it adds up, or the file shows no balance to check it with. */
export function balanceDifference(
  grid: CellValue[][],
  headerRowIndex: number,
  amountHeader: string,
  parsed: ParsedStatement
): string | null {
  const headers = tableHeaders(grid, headerRowIndex);
  const below = grid
    .slice(headerRowIndex + 1)
    .map((r) => r ?? [])
    .filter((r) => r.some((c) => cellText(c) !== ''));
  // Rows with a balance written out are no payments.
  const lines = grid.map((r) => balanceLine(r ?? [])).filter((l) => l !== null);
  const stated = (kind: 'opening' | 'closing') => {
    const values = lines.filter((l) => l.kind === kind && l.cents != null);
    return values.length === 1 ? values[0].cents : null;
  };
  const opening = stated('opening');
  const closing = stated('closing');
  const payments = below.flatMap((cells, i) =>
    balanceLine(cells) ? [] : [{ cells, row: parsed.rows[i] }]
  );
  const column = headers.findIndex(
    (h, i) =>
      h !== amountHeader &&
      isBalanceHeading(h) &&
      payments.some((p) => parseAmount(p.cells[i]) != null)
  );
  // "Saldo; S/H": the mark may be the sign of the balance.
  const readings = [
    (cells: CellValue[]) => parseAmount(cells[column]),
    (cells: CellValue[]) => {
      const n = parseAmount(cells[column]);
      return n != null && readMark(cellText(cells[column + 1])) === 'debit'
        ? -Math.abs(n)
        : n;
    },
  ];

  let best: { failed: number; text: string } | null = null;
  for (const newestFirst of [false, true])
    for (const read of readings) {
      const list = newestFirst ? [...payments].reverse() : payments;
      const rows = list.map((p) => p.row);
      const anchors: Anchor[] = [
        ...(opening == null ? [] : [{ at: 0, cents: opening }]),
        ...list.flatMap((p, i) => {
          const n = column < 0 ? null : read(p.cells);
          return n == null ? [] : [{ at: i + 1, cents: centsOf(n) }];
        }),
        ...(closing == null ? [] : [{ at: rows.length, cents: closing }]),
      ];
      if (anchors.length < 2) return null;
      const failed = anchors
        .slice(1)
        .map((to, i) => [anchors[i], to] as const)
        .filter(
          ([from, to]) =>
            !explains(rows.slice(from.at, to.at), to.cents - from.cents)
        );
      if (!failed.length) return null;
      if (best && best.failed <= failed.length) continue;
      const all = [anchors[0], anchors[anchors.length - 1]] as const;
      const off = ([from, to]: readonly [Anchor, Anchor]) =>
        total(rows.slice(from.at, to.at)) - (to.cents - from.cents);
      const [from, to] = off(all) ? all : failed[0];
      best = {
        failed: failed.length,
        text: `Incoming minus outgoing is ${eur(total(rows.slice(from.at, to.at)))}, but the balance in the file changes by ${eur(to.cents - from.cents)}: a difference of ${eur(Math.abs(off([from, to])))}. The direction or the amount of a payment is read wrongly, or a row is missing.`,
      };
    }
  return best?.text ?? null;
}
