/**
 * What makes a file one for a manager, apart from open questions
 * (./direction.ts). None of it decides whether a person looks: that is
 * ./confirm.ts. A refusal holds for every file, also with a
 * saved answer; only a manager gets past it, with a written reason and the
 * figures of the file. `profileOf` keeps what the files looked like that an
 * answer was confirmed on: a file that looks different is confirmed again.
 */

import type { BalanceCheck } from './balance';
import {
  cellText,
  datedRows,
  parseAmount,
  tableHeaders,
  type ParsedStatement,
  type StatementColumnMap,
} from './columns';
import {
  isBalanceHeading,
  isDebitHeading,
  readMark,
  readSuffix,
  type DirectionQuestion,
} from './direction';
import { layoutEffect } from './effect';
import type { CellValue } from './xlsx';

/** Files a manager has to vouch for, each time. */
export function needsManager(parsed: ParsedStatement): string[] {
  const { incoming, outgoing } = layoutEffect(parsed);
  if (!incoming.count) return [];
  return [
    ...(outgoing.count
      ? []
      : [
          'No row of this file would count as outgoing. That is right only if the bank statement shows incoming payments only.',
        ]),
    ...(parsed.pair
      ? [
          `The headings "${parsed.pair.join('" and "')}" do not say which column holds the incoming payments.`,
        ]
      : []),
  ];
}

/** "12,00 S" and "12,00 Soll" are two styles. */
const suffixStyle = (c: CellValue): string | null => {
  const text = cellText(c);
  if (!readSuffix(text)) return null;
  return /(S|H)$/.test(text) ? 'S/H' : /(D|C)$/.test(text) ? 'D/C' : 'words';
};
const decimalStyle = (c: CellValue): string | null =>
  typeof c === 'number'
    ? 'number'
    : (/([.,])\d{1,2}(?!\d)[^\d]*$/.exec(cellText(c))?.[1] ?? null);

/**
 * Facts about a file, as text so that those of several files can be put
 * together: ["filled","Betrag"], ["minus","no"], ["mark","S/H","S"]. What a
 * file does not have is a fact as well ("blank", "no"), so losing something
 * is as new as gaining it.
 */
export function profileOf(
  grid: CellValue[][],
  headerRowIndex: number,
  map: StatementColumnMap,
  parsed: ParsedStatement
): string[] {
  const headers = tableHeaders(grid, headerRowIndex);
  const rows = datedRows(grid, headerRowIndex, headers.indexOf(map.valueDate));
  const facts = new Set<string>();
  const add = (...fact: string[]) => facts.add(JSON.stringify(fact));
  const minus = rows.some((r) =>
    parsed.amountColumns.some((i) => (parseAmount(r?.[i]) ?? 0) < 0)
  );
  add('minus', minus ? 'yes' : 'no');
  add('rule', parsed.rule ?? 'none');
  const amounts = rows.flatMap((r) =>
    parsed.amountColumns.map((i) => r[i]).filter((c) => parseAmount(c))
  );
  const styles = (of: (c: CellValue) => string | null) =>
    [...new Set(amounts.flatMap((c) => of(c) ?? []))].sort().join('+') ||
    'none';
  add('suffix', styles(suffixStyle));
  add('decimals', styles(decimalStyle));
  add(
    'balance',
    headers.some(
      (h, i) =>
        isBalanceHeading(h) && rows.some((r) => parseAmount(r[i]) != null)
    )
      ? 'yes'
      : 'no'
  );
  const mapped = [map.valueDate, map.reference, map.payer];
  headers.forEach((h, i) => {
    const cells = rows.map((r) => cellText(r?.[i])).filter(Boolean);
    const value = cells.some((c) => parseAmount(c) !== 0);
    if (value) add('filled', h);
    if (mapped.includes(h)) return;
    if (!cells.length) add('blank', h);
    if (isBalanceHeading(h)) return;
    if (!value && isDebitHeading(h)) add('empty', h);
    // Marks, and the texts of a column staff were asked about.
    if (map.meanings?.[h] || cells.some((c) => readMark(c)))
      for (const c of new Set(cells)) add('mark', h, c.toLowerCase());
  });
  return [...facts].sort();
}

const RULES: Record<string, string> = {
  marks: 'a column of marks',
  suffix: 'a mark behind the amount',
  columns: 'separate columns',
  signed: 'a minus',
  none: 'not at all',
};

/** What is new about a file compared with those the answer is known for. */
export function misfits(saved: string[] | null, now: string[]): string[] {
  if (!saved)
    return ['It is not known which kind of file the answer was confirmed on.'];
  const fresh = now
    .filter((f) => !saved.includes(f))
    .map((f) => JSON.parse(f) as string[]);
  const marks = new Map<string, string[]>();
  for (const [kind, header, value] of fresh)
    if (kind === 'mark')
      marks.set(header, [...(marks.get(header) ?? []), value]);
  const text = ([kind, what]: string[]): string | null => {
    switch (kind) {
      case 'minus':
        return what === 'no'
          ? 'No amount has a minus.'
          : 'Some amounts have a minus.';
      case 'filled':
        return `The column "${what}" has values.`;
      case 'empty':
      case 'blank':
        return `The column "${what}" is empty.`;
      case 'rule':
        return `The direction is shown in another way (${RULES[what] ?? what}).`;
      case 'suffix':
        return what === 'none'
          ? 'The amounts have no mark (S/H) behind them.'
          : `The amounts have another mark behind them (${what}).`;
      case 'decimals':
        return 'The amounts are written with other decimals.';
      case 'balance':
        return what === 'no'
          ? 'There is no balance in the file.'
          : 'There is a balance in the file.';
      default:
        return null;
    }
  };
  return [
    ...new Set(fresh.flatMap((f) => text(f) ?? [])),
    ...[...marks].map(
      ([header, values]) =>
        `The column "${header}" has new values (${values.slice(0, 5).join(', ')}).`
    ),
  ];
}

/** Why the file waits until staff have looked at its columns. */
export const waitsFor = (questions: DirectionQuestion[]): string =>
  [
    'Nothing was booked: this file does not say clearly which payments came in and which went out.',
    ...questions.map((q) =>
      q.kind === 'signed'
        ? 'Say how it shows outgoing payments.'
        : q.kind === 'pair'
          ? `Say which column holds the incoming payments, "${q.headers.join('" or "')}".`
          : `Say what the column "${q.header}" means (${q.values.join(', ')}).`
    ),
  ].join(' ');

/** Given by a manager who has the file booked although it is refused. */
export interface Override {
  reason: string;
  /** Incoming rows as the manager saw them; they must still be the same. */
  incoming: { count: number; total: number };
}

/** Kept with the import. */
export interface OverrideDetails {
  refusals: string[];
  incoming: { count: number; total: number };
  outgoing: { count: number; total: number };
  unclear: number;
  period: { from: string; to: string } | null;
  balance: BalanceCheck;
}

/** As shown with the file and with every booking made from it. */
export interface OverrideNote {
  reason: string;
  by: string | null;
  at: string | null;
}
