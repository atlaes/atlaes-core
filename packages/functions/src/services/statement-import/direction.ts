/**
 * Did the money of a row come in or go out? Read from the file itself every
 * time, whatever columns staff chose earlier: from the sign of the amount
 * ("-12,00", "12,00 S"), a column that marks debit and credit ("S"/"H"), or
 * separate columns for the two. A row whose signs contradict each other, or
 * whose mark is missing or unknown, is 'unknown': never booked, but shown to
 * staff.
 */

export type Direction = 'credit' | 'debit' | 'unknown';

type Kind =
  /** Holds a mark ("S"/"H", "+"/"-"), or amounts of either direction. */
  | 'mark'
  /** Holds the amounts of one direction. */
  | 'debit'
  | 'credit'
  /** No known label, but nothing except marks in it: a warning only. */
  | 'hint';

interface DirectionColumn {
  index: number;
  kind: Kind;
  /** A mark column with amounts of both directions. */
  signed: boolean;
}

export interface DirectionReader {
  /** Columns with amounts of one direction, besides the amount column. */
  amountColumns: number[];
  read(
    cells: string[],
    amount: number | null
  ): { direction: Direction; amount: number | null };
}

const words = (s: string) => new Set(s.split(' '));
const DEBIT_MARKS = words(
  's soll d dr db dbit debit lastschrift belastung ausgang auszahlung outgoing out -'
);
const CREDIT_MARKS = words(
  'h haben c cr crdt credit gutschrift eingang einzahlung incoming in +'
);
const DEBIT_LABELS = words(
  's soll d dr debit debits belastung belastungen lastschrift lastschriften ausgang ausgange ausgaben auszahlung auszahlungen withdrawal withdrawals'
);
const CREDIT_LABELS = words(
  'h haben c cr credit credits gutschrift gutschriften eingang eingange einnahmen einzahlung einzahlungen deposit deposits'
);
/** Words that say nothing about the direction ("Betrag Soll (EUR)"). */
const NEUTRAL = words('betrag umsatz amount in eur euro');
const MARK_LABEL =
  /(^|\s|haben|soll)(kennzeichen|kz|vorzeichen|richtung|direction|indicator)$|kennzeichen$/;
const OTHER_MARK = /wahrung|currency|storno|steuer|lander|bank/;
const BALANCE = /saldo|balance|kontostand|guthaben/;
const NO_LABEL = /^Column \d+$/;

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** "S" → debit, "Haben" → credit, anything else null. */
export function readMark(cell: string): 'debit' | 'credit' | null {
  const text = cell.trim();
  const mark = text === '+' || text === '-' ? text : plain(text);
  if (DEBIT_MARKS.has(mark)) return 'debit';
  if (CREDIT_MARKS.has(mark)) return 'credit';
  return null;
}

function kindOfLabel(header: string): Exclude<Kind, 'hint'> | null {
  const label = plain(header.replace(/ \(\d+\)$/, ''));
  if (label === 'sh' || label === 'hs' || label === 'dc' || label === 'cd')
    return 'mark';
  if (MARK_LABEL.test(label)) return OTHER_MARK.test(label) ? null : 'mark';
  const rest = label.split(' ').filter((w) => w && !NEUTRAL.has(w));
  const debit = rest.some((w) => DEBIT_LABELS.has(w));
  const credit = rest.some((w) => CREDIT_LABELS.has(w));
  if (!rest.every((w) => DEBIT_LABELS.has(w) || CREDIT_LABELS.has(w)))
    return null;
  return debit && credit ? 'mark' : debit ? 'debit' : credit ? 'credit' : null;
}

/**
 * `rows`: the texts below the header. `used`: the date, reference and payer
 * columns, which say nothing about the direction.
 */
export function directionReader(
  headers: string[],
  rows: string[][],
  amountIndex: number,
  used: number[],
  parseAmount: (cell: string) => number | null
): DirectionReader {
  const cellsOf = (i: number) => rows.map((r) => r[i] ?? '').filter(Boolean);
  const balance = (i: number) => BALANCE.test(plain(headers[i] ?? ''));

  let columns = headers.flatMap((header, index): DirectionColumn[] => {
    if (used.includes(index) || balance(index)) return [];
    const kind = kindOfLabel(header);
    const cells = cellsOf(index);
    if (kind)
      return [
        {
          index,
          kind,
          signed:
            kind === 'mark' &&
            cells.some(
              (c) => !readMark(c) && ((parseAmount(c) ?? 0) < 0 || hasMark(c))
            ),
        },
      ];
    if (index === amountIndex || !cells.length) return [];
    if (!cells.every((c) => readMark(c))) return [];
    if (NO_LABEL.test(header)) return [{ index, kind: 'mark', signed: false }];
    // "D" and "C" may be countries or categories.
    return cells.some((c) => readMark(c) === 'debit' && !/^d$/i.test(c.trim()))
      ? [{ index, kind: 'hint', signed: false }]
      : [];
  });
  // "Betrag; S/H; Saldo; S/H": the second one belongs to the balance.
  const ofBalance = (c: DirectionColumn) =>
    c.kind === 'mark' && c.index > 0 && balance(c.index - 1);
  if (columns.some((c) => c.kind !== 'hint' && !ofBalance(c)))
    columns = columns.filter((c) => !ofBalance(c));

  const reading = (column: DirectionColumn, cell: string): Direction | null => {
    const mark = readMark(cell);
    if (column.kind === 'hint') return mark === 'debit' ? 'unknown' : null;
    if (!cell) return null;
    if (mark) return mark;
    const n = parseAmount(cell);
    if (n == null) return 'unknown';
    if (n === 0) return null;
    if (n < 0 || column.kind === 'debit') return 'debit';
    if (hasMark(cell) || column.kind === 'credit' || column.signed)
      return 'credit';
    return 'unknown';
  };

  const amountColumns = columns
    .filter(
      (c) =>
        c.index !== amountIndex && (c.kind === 'debit' || c.kind === 'credit')
    )
    .map((c) => c.index);

  return {
    amountColumns,
    read(cells, given) {
      const own = cells[amountIndex] ?? '';
      let amount = given;
      // Exports with two columns leave the other one empty or at 0,00.
      if (!amount && (!own || amount === 0))
        for (const i of amountColumns) {
          const n = parseAmount(cells[i] ?? '');
          if (n) {
            amount = n;
            break;
          }
        }
      const found = new Set(
        columns.flatMap((c) => reading(c, cells[c.index] ?? '') ?? [])
      );
      if (amount == null) return { direction: 'unknown', amount };
      if (given != null && hasMark(own)) found.add(readSuffix(own)!);
      const size = Math.abs(amount);
      if (found.has('unknown') || found.size > 1)
        return { direction: 'unknown', amount: size };
      if (found.has('debit')) return { direction: 'debit', amount: -size };
      if (found.has('credit'))
        return amount < 0
          ? { direction: 'unknown', amount: size }
          : { direction: 'credit', amount };
      if (amount <= 0) return { direction: 'debit', amount };
      return columns.some((c) => c.kind !== 'hint')
        ? { direction: 'unknown', amount: size }
        : { direction: 'credit', amount };
    },
  };
}

/** The mark behind an amount: "12,00 S", "12,00 CR". */
function readSuffix(cell: string): 'debit' | 'credit' | null {
  const m = /[\d\s](S|Soll|D|DR|DBIT|H|Haben|C|CR|CRDT)$/i.exec(cell.trim());
  return m ? readMark(m[1]) : null;
}
const hasMark = (cell: string) => readSuffix(cell) !== null;
