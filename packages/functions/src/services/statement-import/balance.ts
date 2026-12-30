/**
 * Where a file shows the balance of the account, as a column or as opening
 * and closing balance, incoming minus outgoing has to be the change of it.
 * This finds a wrong direction whatever the layout is. "Matches" is said only
 * when every payment lies between two known balances and none is unclear.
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
/** Unclear or without a date: it does not count, but it has an amount. */
const isOpen = (r: StatementRow) =>
  !!r.amount && (r.direction === 'unknown' || !r.valueDate);
const known = (r: StatementRow) => (isOpen(r) ? 0 : centsOf(r.amount));
const total = (rows: StatementRow[]) => rows.reduce((n, r) => n + known(r), 0);

/**
 * Whether the rows make this change. Maybe: only if unclear rows came in,
 * went out or are no payment, as it suits.
 */
function explains(
  rows: StatementRow[],
  change: number
): 'yes' | 'maybe' | 'no' {
  const open = rows.filter(isOpen);
  const sum = total(rows);
  // A total or carry-over without a date is no payment.
  if (sum === change && open.every((r) => !r.valueDate)) return 'yes';
  if (!open.length) return 'no';
  if (open.length > MAX_UNKNOWN) return 'maybe';
  let sums = new Set([sum]);
  for (const r of open) {
    const a = centsOf(r.amount);
    // "1.404" can be 1404 or 1,40.
    const sizes = [0, a, -a, Math.round(a / 1000), -Math.round(a / 1000)];
    sums = new Set([...sums].flatMap((s) => sizes.map((x) => s + x)));
  }
  return sums.has(change) ? 'maybe' : 'no';
}

const eur = (cents: number) => `EUR ${(cents / 100).toFixed(2)}`;

export interface BalanceCheck {
  status: 'matches' | 'differs' | 'not_checked';
  /** The difference, or why it was not checked. */
  text: string | null;
}
const notChecked = (text: string): BalanceCheck => ({
  status: 'not_checked',
  text,
});

export function checkBalance(
  grid: CellValue[][],
  headerRowIndex: number,
  amountHeader: string,
  parsed: ParsedStatement
): BalanceCheck {
  const headers = tableHeaders(grid, headerRowIndex);
  const below = grid
    .slice(headerRowIndex + 1)
    .map((r) => r ?? [])
    .filter((r) => r.some((c) => cellText(c) !== ''));
  // Rows with a balance written out are no payments.
  const lines = grid.map((r) => balanceLine(r ?? [])).filter((l) => l !== null);
  const stated = (kind: 'opening' | 'closing') => {
    const values = lines.filter((l) => l.kind === kind && l.cents != null);
    // Written twice it is still one balance.
    return new Set(values.map((l) => l.cents)).size === 1
      ? values[0].cents
      : null;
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
  let partly: string | null = null;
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
      if (anchors.length < 2)
        return notChecked(
          anchors.length
            ? 'the file shows only one balance.'
            : 'the file shows no balance.'
        );
      const steps = anchors.slice(1).map((to, i) => {
        const from = anchors[i];
        return {
          pair: [from, to] as const,
          result: explains(rows.slice(from.at, to.at), to.cents - from.cents),
        };
      });
      const failed = steps.filter((s) => s.result === 'no').map((s) => s.pair);
      if (!failed.length) {
        const outside = [
          ...rows.slice(0, anchors[0].at),
          ...rows.slice(anchors[anchors.length - 1].at),
        ].filter((r) => r.amount).length;
        if (!outside && steps.every((s) => s.result === 'yes'))
          return { status: 'matches', text: null };
        partly ??= outside
          ? `there is no balance before or after ${outside} of the rows${opening == null ? ' (no opening balance: the oldest row could be wrong)' : ''}.`
          : 'it only adds up if the unclear rows are counted one way or the other.';
        continue;
      }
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
  if (partly) return notChecked(partly);
  return { status: 'differs', text: best!.text };
}
