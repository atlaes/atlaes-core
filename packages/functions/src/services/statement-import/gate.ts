/**
 * What a file has to pass before anything of it is booked, apart from open
 * questions (./direction.ts). A refusal holds for every file, also with a
 * saved answer; only a manager gets past it, with a written reason and the
 * figures of the file. `profileOf` keeps what the files looked like that an
 * answer was confirmed on: a file that looks different is confirmed again.
 */

import { balanceDifference } from './balance';
import {
  cellText,
  parseAmount,
  tableHeaders,
  type ParsedStatement,
  type StatementColumnMap,
} from './columns';
import {
  isBalanceHeading,
  isDebitHeading,
  readMark,
  type DirectionQuestion,
} from './direction';
import { implausible, layoutEffect } from './effect';
import type { CellValue } from './xlsx';

/** Files a person has to vouch for, each time. */
export function needsManager(parsed: ParsedStatement): string[] {
  const { incoming } = layoutEffect(parsed.rows);
  // "0,00" is no outgoing payment.
  const outgoing = parsed.rows.some(
    (r) => r.direction === 'debit' && (r.amount ?? 0) < 0
  );
  if (!incoming.count) return [];
  return [
    ...(outgoing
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

export function refusalsOf(
  grid: CellValue[][],
  headerRowIndex: number,
  map: StatementColumnMap,
  parsed: ParsedStatement,
  /** `needsManager` */
  manager: (parsed: ParsedStatement) => string[]
): string[] {
  const wrong = implausible(grid, headerRowIndex, map);
  if (wrong.length || parsed.questions.length) return wrong;
  const difference = balanceDifference(
    grid,
    headerRowIndex,
    map.amount,
    parsed
  );
  return [...(difference ? [difference] : []), ...manager(parsed)];
}

/**
 * Facts about a file, as text so that those of several files can be put
 * together: ["filled","Betrag"], ["minus","no"], ["mark","S/H","S"].
 */
export function profileOf(
  grid: CellValue[][],
  headerRowIndex: number,
  map: StatementColumnMap,
  parsed: ParsedStatement
): string[] {
  const rows = grid.slice(headerRowIndex + 1);
  const facts = new Set<string>();
  const add = (...fact: string[]) => facts.add(JSON.stringify(fact));
  const minus = rows.some((r) =>
    parsed.amountColumns.some((i) => (parseAmount(r?.[i]) ?? 0) < 0)
  );
  add('minus', minus ? 'yes' : 'no');
  const mapped = [map.valueDate, map.reference, map.payer];
  tableHeaders(grid, headerRowIndex).forEach((h, i) => {
    const cells = rows.map((r) => cellText(r?.[i])).filter(Boolean);
    const value = cells.some((c) => parseAmount(c) !== 0);
    if (value) add('filled', h);
    if (mapped.includes(h) || isBalanceHeading(h)) return;
    if (!value && isDebitHeading(h)) add('empty', h);
    // Marks, and the texts of a column staff were asked about.
    if (map.meanings?.[h] || cells.some((c) => readMark(c)))
      for (const c of new Set(cells)) add('mark', h, c.toLowerCase());
  });
  return [...facts].sort();
}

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
  return [
    ...fresh.flatMap(([kind, what]) =>
      kind === 'minus'
        ? what === 'no'
          ? 'No amount has a minus.'
          : 'Some amounts have a minus.'
        : kind === 'filled'
          ? `The column "${what}" has values.`
          : kind === 'empty'
            ? `The column "${what}" is empty.`
            : []
    ),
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
}

/** As shown with the file and with every booking made from it. */
export interface OverrideNote {
  reason: string;
  by: string | null;
  at: string | null;
}
