/**
 * Did the money of a row come in or go out? A row counts as received only
 * when one of these rules says so, and nothing in the row speaks against it:
 *
 *  - 'marks'    a column of debit/credit marks (S/H, Soll/Haben, +/-) holds
 *               a known credit mark
 *  - 'suffix'   the amount itself carries the mark ("12,00 H")
 *  - 'columns'  separate columns: a value under Haben, nothing under Soll
 *  - 'signed'   staff confirmed for this layout that outgoing amounts have a
 *               minus, and this one has none
 *
 * Everything else is 'unknown': never booked, but shown to staff with the
 * reason. A column that may say something about the direction and is not
 * understood is a question to staff; until it is answered the whole file
 * waits (`questions`).
 */

import type { CellValue } from './xlsx';

export type Direction = 'credit' | 'debit' | 'unknown';
export type DirectionRule = 'marks' | 'suffix' | 'columns' | 'signed';

/** What staff said about a column that is not understood. */
export const COLUMN_MEANINGS = ['marks', 'none'] as const;
export type ColumnMeaning = (typeof COLUMN_MEANINGS)[number];

export interface DirectionAnswers {
  /** true: outgoing amounts have a minus. false: the file does not show it. */
  amountSigned?: boolean;
  /** By header label. */
  meanings?: Record<string, ColumnMeaning>;
}

export type DirectionQuestion =
  | { kind: 'signed' }
  | { kind: 'column'; header: string; values: string[] };

export interface DirectionResult {
  direction: Direction;
  /** Negative for a debit; without a sign while the direction is unknown. */
  amount: number | null;
  rule: DirectionRule | null;
  /** Why it is unknown; for staff. */
  reason: string | null;
}

export interface DirectionReader {
  questions: DirectionQuestion[];
  /** Where the amounts are: the chosen column, then separate Soll/Haben. */
  amountColumns: number[];
  read(cells: CellValue[]): DirectionResult;
}

const words = (s: string) => new Set(s.split(' '));
const DEBIT_MARKS = words(
  's soll d dr db dbit debit lastschrift belastung belastet abbuchung ausgang ausgehend auszahlung zahlungsausgang abgang ausgabe outgoing out withdrawal sollbuchung minus -'
);
const CREDIT_MARKS = words(
  'h haben c cr crdt credit gutschrift gutgeschrieben eingang eingehend einzahlung zahlungseingang zugang einnahme incoming in deposit habenbuchung plus +'
);
const DEBIT_LABELS = words(
  's soll d dr debit debits belastung belastungen lastschrift lastschriften abbuchung abbuchungen ausgang ausgange ausgehend ausgaben auszahlung auszahlungen zahlungsausgang zahlungsausgange abgang abgange outgoing withdrawal withdrawals lasten payments paid'
);
const CREDIT_LABELS = words(
  'h haben c cr credit credits gutschrift gutschriften eingang eingange eingehend einnahmen einzahlung einzahlungen zahlungseingang zahlungseingange zugang zugange incoming deposit deposits gunsten receipts received'
);
/** Words that say nothing about the direction ("Betrag Soll (EUR)"). */
const NEUTRAL = words('betrag umsatz amount in eur euro zu');
const IN_OUT = /^(paid|money|payments?|amount) (in|out)$/;
const MARK_LABEL =
  /(^|\s|haben|soll)(kennzeichen|kz|vorzeichen|richtung|direction|indicator)$|kennzeichen$/;
const OTHER_MARK = /wahrung|currency|storno|steuer|lander|bank/;
const BALANCE = /saldo|balance|kontostand|guthaben/;
const NO_LABEL = /^Column \d+$/;

/** Also "Lastschriftbetrag"; not "Debitor". */
const LOOSE_DEBIT =
  /soll|lasten|lastschrift|debit(?!or)|belast|abbuch|ausgang|ausgehend|auszahl|ausgabe|outgoing|withdraw/;
const LOOSE_CREDIT =
  /haben|gunsten|gutschrift|credit|eingang|eingehend|einzahl|einnahme|incoming|deposit/;

/** A running balance by its heading ("Saldo"). */
export const isBalanceHeading = (header: string): boolean =>
  BALANCE.test(plain(header));

/** The heading says that the column holds outgoing amounts ("Zu Lasten"). */
export function isDebitHeading(header: string): boolean {
  const kind = kindOfLabel(header);
  if (kind) return kind === 'debit';
  const label = plain(header);
  return LOOSE_DEBIT.test(label) && !LOOSE_CREDIT.test(label);
}

/** One of the labels this file knows: Soll, Haben, S/H, Saldo. */
export const isKnownHeading = (label: string): boolean =>
  kindOfLabel(label) !== null || isBalanceHeading(label);

/** Columns that often tell the direction in words nobody can list fully. */
const TELLING_LABEL =
  /(^| )(typ|type|art|kind)$|(umsatz|buchungs|transaktions|auftrags|zahlungs)(art|typ)$|buchungstext|vorgang|geschaftsvorfall|richtung|direction/;
const TELLING_TEXT =
  /soll|haben|debit|credit|incoming|outgoing|withdraw|deposit|transfer|belast|lastschrift|gutschrift|gutgeschrieben|uberweisung|ueberweisung|dauerauftrag|abbuchung|(ein|aus)(gang|gehend|zahlung)|(ab|zu)gang|ausgabe|einnahme|paid|received|payout/;
/** "A"/"E", "AB"/"ZU", "0"/"1": a code nobody explained. */
const SHORT_CODE = /^([a-z]{1,2}\.?|[+*-]|[+-]?[012])$/i;

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const textOf = (v: CellValue | undefined): string =>
  v == null
    ? ''
    : v instanceof Date
      ? v.toISOString().slice(0, 10)
      : String(v).trim();

/** "S" → debit, "Haben" → credit, anything else null. */
export function readMark(cell: string): 'debit' | 'credit' | null {
  const text = cell.trim();
  const mark = text === '+' || text === '-' ? text : plain(text);
  if (DEBIT_MARKS.has(mark)) return 'debit';
  if (CREDIT_MARKS.has(mark)) return 'credit';
  return null;
}

/** The mark behind an amount: "12,00 S", "12,00 CR". */
function readSuffix(cell: string): 'debit' | 'credit' | null {
  const m = /[\d\s](S|Soll|D|DR|DBIT|H|Haben|C|CR|CRDT)$/i.exec(cell.trim());
  return m ? readMark(m[1]) : null;
}

/**
 * An amount that can be read in one way only: at most one minus, in front,
 * and cents or plain digits. Not "(12,00)", "12,00-", "--12,00" or "1.234".
 */
export function isClearAmount(cell: CellValue | undefined): boolean {
  if (typeof cell === 'number') return Number.isFinite(cell);
  if (typeof cell !== 'string') return false;
  const s = cell
    .replace(/\s*(Soll|Haben|DBIT|CRDT|DR|CR|S|H|D|C)$/i, '')
    .replace(/EUR|€/gi, '')
    .replace(/\s+/g, '')
    .replace(/^[+-]/, '');
  return /^(\d+|\d+[.,]\d{1,2}|\d{1,3}([.']\d{3})+,\d{1,2}|\d{1,3}([,']\d{3})+\.\d{1,2})$/.test(
    s
  );
}

type LabelKind = 'mark' | 'debit' | 'credit';

function kindOfLabel(header: string): LabelKind | null {
  const own = header.replace(/ \(\d+\)$/, '');
  if (/^\s*[+-]\s*\/\s*[+-]\s*$/.test(own)) return 'mark';
  const label = plain(own);
  if (['sh', 'hs', 'dc', 'cd'].includes(label)) return 'mark';
  if (MARK_LABEL.test(label)) return OTHER_MARK.test(label) ? null : 'mark';
  const inOut = IN_OUT.exec(label);
  if (inOut) return inOut[2] === 'in' ? 'credit' : 'debit';
  const rest = label.split(' ').filter((w) => w && !NEUTRAL.has(w));
  if (!rest.every((w) => DEBIT_LABELS.has(w) || CREDIT_LABELS.has(w)))
    return null;
  const debit = rest.some((w) => DEBIT_LABELS.has(w));
  const credit = rest.some((w) => CREDIT_LABELS.has(w));
  return debit && credit ? 'mark' : debit ? 'debit' : credit ? 'credit' : null;
}

/**
 * `rows`: the cells below the header. `mapped`: the date, reference and
 * payer columns.
 */
export function directionReader(
  headers: string[],
  rows: CellValue[][],
  amountIndex: number,
  mapped: { date: number; reference: number; payer: number },
  answers: DirectionAnswers,
  parseAmount: (cell: CellValue | undefined) => number | null
): DirectionReader {
  const cellsOf = (i: number) =>
    rows.map((r) => textOf(r?.[i])).filter((c) => c !== '');
  const isBalance = (i: number) => BALANCE.test(plain(headers[i]));
  const firstBalance = headers.findIndex((_, i) => isBalance(i));

  const marks: number[] = [];
  const debits: number[] = [];
  const credits: number[] = [];
  /** Answered "says nothing", but a debit mark there still counts. */
  const setAside: number[] = [];
  /** Marks at or behind the balance: they may belong to it. */
  const nearBalance: number[] = [];
  const open: number[] = [];

  const ask = (i: number) => {
    const meaning = answers.meanings?.[headers[i]];
    // "Marks" is no answer when not one of its values is a known mark.
    if (meaning === 'marks' && cellsOf(i).some((c) => readMark(c)))
      marks.push(i);
    else if (meaning === 'none') setAside.push(i);
    else open.push(i);
  };

  headers.forEach((header, i) => {
    if (i === amountIndex || i === mapped.date) return;
    const cells = cellsOf(i);
    const isText = i === mapped.reference || i === mapped.payer;
    if (isBalance(i)) {
      if (cells.some((c) => readMark(c))) nearBalance.push(i);
      return;
    }
    const kind = kindOfLabel(header);
    if (kind === 'mark' && (!cells.length || cells.some((c) => readMark(c)))) {
      if (firstBalance >= 0 && i > firstBalance) nearBalance.push(i);
      else marks.push(i);
      return;
    }
    if (
      (kind === 'debit' || kind === 'credit') &&
      (!cells.length || cells.some((c) => parseAmount(c) != null))
    ) {
      (kind === 'debit' ? debits : credits).push(i);
      return;
    }
    if (!cells.length) return;
    const telling = isText
      ? cells.every((c) => readMark(c))
      : NO_LABEL.test(header) ||
        kind !== null ||
        TELLING_LABEL.test(plain(header)) ||
        cells.some((c) => readMark(c) || TELLING_TEXT.test(plain(c))) ||
        cells.every((c) => SHORT_CODE.test(c));
    if (telling) ask(i);
  });

  const chosen = kindOfLabel(headers[amountIndex]);
  // A lone Haben is an amount column like any other.
  if (chosen === 'credit' && (debits.length || credits.length))
    credits.unshift(amountIndex);
  const outgoingOnly = chosen === 'debit' && !credits.length;
  if (chosen === 'debit' && credits.length) debits.unshift(amountIndex);

  const suffixed = cellsOf(amountIndex).some((c) => readSuffix(c));
  const separate = debits.length + credits.length > 0;
  // "Betrag; S/H; Saldo; S/H": the second one belongs to the balance.
  if (!marks.length && !separate && !suffixed) nearBalance.forEach(ask);
  const rule: DirectionRule | null = marks.length
    ? 'marks'
    : separate
      ? 'columns'
      : suffixed
        ? 'suffix'
        : answers.amountSigned
          ? 'signed'
          : null;

  const questions: DirectionQuestion[] = open.map((i) => ({
    kind: 'column',
    header: headers[i],
    values: [...new Set(cellsOf(i))].slice(0, 8),
  }));
  if (!rule && !outgoingOnly && answers.amountSigned === undefined)
    questions.push({ kind: 'signed' });

  const amountColumns = [
    ...new Set([amountIndex, ...(separate ? [...debits, ...credits] : [])]),
  ];

  return {
    questions,
    amountColumns,
    read(cells) {
      const size = Math.abs(
        amountColumns.map((i) => parseAmount(cells[i])).find((n) => !!n) ?? 0
      );
      const given = parseAmount(cells[amountIndex]);
      const amount =
        size || amountColumns.some((i) => parseAmount(cells[i]) != null)
          ? size
          : null;
      const unknown = (reason: string): DirectionResult => ({
        direction: 'unknown',
        amount,
        rule: null,
        reason,
      });
      if (amount == null) return unknown('The amount could not be read.');
      for (const i of amountColumns)
        if (textOf(cells[i]) && !isClearAmount(cells[i]))
          return unknown(
            `The amount is written as "${textOf(cells[i])}", which can be read in more than one way.`
          );
      if (questions.length)
        return unknown('It is not known how the file shows the direction.');
      if (outgoingOnly)
        return unknown(
          `The amounts were taken from the column "${headers[amountIndex]}", which holds outgoing payments.`
        );
      if (amount === 0)
        return { direction: 'debit', amount: 0, rule, reason: null };

      const found = new Set<'credit' | 'debit'>();
      for (const i of marks) {
        const cell = textOf(cells[i]);
        const mark = readMark(cell);
        if (!mark)
          return unknown(
            cell
              ? `The column "${headers[i]}" says "${cell}", which is not a known mark for incoming or outgoing.`
              : `The column "${headers[i]}" is empty in this row.`
          );
        found.add(mark);
      }
      if (separate) {
        const filled = (columns: number[]) =>
          columns.filter((i) => parseAmount(cells[i]));
        const out = filled(debits);
        const into = filled(credits);
        if (out.length + into.length !== 1)
          return unknown(
            'The columns for incoming and outgoing amounts are both filled, or both empty.'
          );
        const value = parseAmount(cells[out[0] ?? into[0]])!;
        if (into.length && value < 0)
          return unknown('There is a minus in the column for incoming money.');
        if (Math.abs(value) !== size)
          return unknown('The amount columns do not show the same amount.');
        found.add(out.length ? 'debit' : 'credit');
      }
      if (suffixed) {
        const mark = readSuffix(textOf(cells[amountIndex]));
        if (mark) found.add(mark);
        else if (given && rule === 'suffix')
          return unknown('Other amounts have a mark (S/H), this one has none.');
      }
      if (given != null && given < 0) found.add('debit');
      else if (rule === 'signed') found.add('credit');
      // "D" may be a country.
      if (
        setAside.some((i) => {
          const cell = textOf(cells[i]);
          return readMark(cell) === 'debit' && !/^d$/i.test(cell);
        }) &&
        !found.has('debit')
      )
        return unknown(
          'Another column of this row says that the money went out.'
        );
      if (found.size !== 1)
        return unknown(
          found.size
            ? 'One part of this row says incoming and another outgoing.'
            : 'The file does not show whether this came in or went out.'
        );
      return found.has('debit')
        ? { direction: 'debit', amount: -size, rule, reason: null }
        : { direction: 'credit', amount: size, rule, reason: null };
    },
  };
}
