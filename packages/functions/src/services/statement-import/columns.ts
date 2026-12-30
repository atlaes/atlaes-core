/**
 * Account-statement column mapping. The firm's export layout is not known
 * yet (platform brief Part 2, E1), so the four fields we need — value
 * date, amount, payment reference, payer — are mapped to header labels:
 * auto-suggested from `STATEMENT_COLUMN_CANDIDATES`, confirmed or changed by
 * staff together with how the file shows outgoing payments (./direction.ts),
 * and remembered per firm and layout. Nothing is booked from a layout that
 * was never confirmed.
 */

import {
  directionReader,
  isKnownHeading,
  type Direction,
  type DirectionAnswers,
  type DirectionQuestion,
  type DirectionRule,
} from './direction';
import { balanceLine } from './balance-line';
import type { CellValue } from './xlsx';

export const STATEMENT_FIELDS = [
  'valueDate',
  'amount',
  'reference',
  'payer',
] as const;
export type StatementField = (typeof STATEMENT_FIELDS)[number];

/** Header label per field; `payer` may be left unmapped. */
export interface StatementColumnMap extends DirectionAnswers {
  valueDate: string;
  amount: string;
  reference: string;
  payer: string | null;
  /** `layoutKey` of the file staff confirmed it for; set by the server. */
  layout?: string;
}

/**
 * Configuration: header labels tried in order when suggesting a mapping
 * (case- and accent-insensitive, exact label first, then "contains").
 * Covers the usual German bank exports (Sparkasse CSV-CAMT / MT940 Excel)
 * and English labels. Adjust here once the firm's real export is known.
 */
export const STATEMENT_COLUMN_CANDIDATES: Record<StatementField, string[]> = {
  valueDate: [
    'Valutadatum',
    'Valuta',
    'Wertstellung',
    'Wertstellungsdatum',
    'Value date',
    'Buchungstag',
    'Buchungsdatum',
    'Datum',
    'Booking date',
    'Date',
  ],
  amount: [
    'Betrag',
    'Betrag (EUR)',
    'Umsatz',
    'Haben',
    'Gutschrift',
    'Amount',
    'Amount (EUR)',
    'Credit',
  ],
  reference: [
    'Verwendungszweck',
    'Buchungstext',
    'Zahlungsreferenz',
    'Payment reference',
    'Reference',
    'Purpose',
    'Description',
  ],
  payer: [
    'Beguenstigter/Zahlungspflichtiger',
    'Begünstigter/Zahlungspflichtiger',
    'Zahlungspflichtiger',
    'Auftraggeber',
    'Name Zahlungsbeteiligter',
    'Zahler',
    'Payer',
    'Counterparty',
    'Name',
  ],
};

export function normalizeLabel(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function cellText(v: CellValue | undefined): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}

/**
 * Header row = the first row (within the first 20) that matches at least
 * two candidate labels; statements often start with a title block.
 * Falls back to the first non-empty row.
 */
export function findHeaderRow(rows: CellValue[][]): number {
  const all = new Set(
    Object.values(STATEMENT_COLUMN_CANDIDATES).flat().map(normalizeLabel)
  );
  let firstNonEmpty = -1;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const labels = (rows[i] ?? []).map((c) => normalizeLabel(cellText(c)));
    if (firstNonEmpty < 0 && labels.some(Boolean)) firstNonEmpty = i;
    if (labels.filter((l) => l && all.has(l)).length >= 2) return i;
  }
  return Math.max(firstNonEmpty, 0);
}

/** Header labels, de-duplicated ("Betrag", "Betrag (2)") and non-empty. */
export function headerLabels(row: CellValue[]): string[] {
  const seen = new Map<string, number>();
  return row.map((c, i) => {
    const base = cellText(c) || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

/**
 * The labels of the whole table: a column with values but without a heading
 * cell counts too, else nobody would see that it is there.
 */
export function tableHeaders(
  grid: CellValue[][],
  headerRowIndex: number
): string[] {
  const row = [...(grid[headerRowIndex] ?? [])];
  for (const r of grid.slice(headerRowIndex + 1))
    for (let i = row.length; i < (r?.length ?? 0); i++)
      if (cellText(r[i])) while (row.length <= i) row.push(null);
  return headerLabels(row);
}

/**
 * A row below the header that is a heading again: a second table, perhaps
 * with its columns in another order. Reading it with the first heading would
 * swap Soll and Haben, so such a file is refused as a whole. A heading is
 * known by its labels, or by words where the other rows have their amounts
 * and dates.
 */
export function refuseSecondTable(
  grid: CellValue[][],
  headerRowIndex: number
): void {
  const own = new Set(
    [
      ...(grid[headerRowIndex] ?? []).map(cellText),
      ...Object.values(STATEMENT_COLUMN_CANDIDATES).flat(),
    ]
      .map(normalizeLabel)
      .filter(Boolean)
  );
  const isValue = (c: CellValue | undefined) =>
    !!parseStatementDate(c) || parseAmount(c) != null;
  const isWords = (c: CellValue | undefined) =>
    /\p{L}{2}/u.test(cellText(c)) && !isValue(c);
  const below = grid.slice(headerRowIndex + 1).map((r) => r ?? []);
  /** Columns in which at least half of the cells are read by `reads`. */
  const columnsOf = (reads: (c: CellValue | undefined) => boolean) =>
    tableHeaders(grid, headerRowIndex).flatMap((_, i) => {
      const cells = below.map((r) => r[i]).filter((c) => cellText(c));
      return cells.length && cells.filter(reads).length * 2 >= cells.length
        ? [i]
        : [];
    });
  const amounts = columnsOf((c) => parseAmount(c) != null);
  const values = [
    ...new Set([...amounts, ...columnsOf((c) => !!parseStatementDate(c))]),
  ];
  const firstPayment = below.findIndex((r) => r.some(isValue));
  const secondTable = (r: number, cells: CellValue[]) =>
    new Error(
      `Invalid file: it holds more than one table. Row ${r + 1} is a heading again (${cells.map(cellText).join(', ')}). Nothing was booked. Upload each table as a file of its own.`
    );
  for (let r = headerRowIndex + 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const cells = row.filter((c) => cellText(c));
    if (
      firstPayment >= 0 &&
      r > headerRowIndex + 1 + firstPayment &&
      amounts.some((i) => isWords(row[i])) &&
      values.filter((i) => isWords(row[i])).length >
        values.filter((i) => isValue(row[i])).length
    )
      throw secondTable(r, cells);
    // A payment has a date and an amount, a heading has neither.
    if (cells.some((c) => parseStatementDate(c) || parseAmount(c) != null))
      continue;
    const labels = new Set(
      cells
        .map(cellText)
        .filter((c) => own.has(normalizeLabel(c)) || isKnownHeading(c))
        .map((c) => normalizeLabel(c) || c)
    );
    if (labels.size >= 2) throw secondTable(r, cells);
  }
}

export function suggestColumnMap(
  headers: string[],
  preferred?: Partial<StatementColumnMap> | null
): Partial<StatementColumnMap> {
  const norm = headers.map(normalizeLabel);
  const used = new Set<number>();
  const pick = (field: StatementField): string | undefined => {
    const pref = preferred?.[field];
    if (pref && headers.includes(pref)) {
      used.add(headers.indexOf(pref));
      return pref;
    }
    const cands = STATEMENT_COLUMN_CANDIDATES[field].map(normalizeLabel);
    for (const c of cands) {
      const i = norm.findIndex((h, idx) => h === c && !used.has(idx));
      if (i >= 0) {
        used.add(i);
        return headers[i];
      }
    }
    for (const c of cands) {
      const i = norm.findIndex(
        (h, idx) => !used.has(idx) && h.length > 0 && h.includes(c)
      );
      if (i >= 0) {
        used.add(i);
        return headers[i];
      }
    }
    return undefined;
  };
  const out: Partial<StatementColumnMap> = {};
  // Reference before payer so "Name" does not steal a reference column.
  for (const f of ['valueDate', 'amount', 'reference', 'payer'] as const) {
    const v = pick(f);
    if (v) (out as Record<string, string>)[f] = v;
  }
  return out;
}

/** The columns of a table; a saved choice counts only for the very same. */
export const layoutKey = (headers: string[]): string => JSON.stringify(headers);

export function isCompleteMap(
  m: Partial<StatementColumnMap> | null | undefined
): m is StatementColumnMap {
  return !!(m && m.valueDate && m.amount && m.reference);
}

/**
 * Parse an amount cell: numbers as-is; strings in German ("3.038,49",
 * "-12,00", "1.234,00 S") or English ("3,038.49") notation, with optional
 * currency and Soll/Haben suffix. Returns null when unparseable.
 */
export function parseAmount(v: CellValue | undefined): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let s = v.trim().replace(/ /g, ' ');
  // A minus is a minus, however often it is written.
  let sign = 1;
  if (/\s*(S|Soll|D|DR|DBIT)$/i.test(s)) {
    sign = -1;
    s = s.replace(/\s*(S|Soll|D|DR|DBIT)$/i, '');
  } else s = s.replace(/\s*(H|Haben|C|CR|CRDT)$/i, '');
  s = s.replace(/EUR|€/gi, '').replace(/\s+/g, '');
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  if (s.endsWith('-')) {
    sign = -1;
    s = s.slice(0, -1);
  }
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1);
  } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^[\d.,']+$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized: string;
  if (lastComma > lastDot) {
    // German: dots (or apostrophes) group thousands, comma is decimal.
    normalized = s.replace(/[.']/g, '').replace(',', '.');
  } else if (lastDot > lastComma) {
    const decimals = s.length - lastDot - 1;
    // "3.038" with a single dot and three decimals is a German thousands
    // group without cents; anything else is an English decimal point.
    if (
      lastComma < 0 &&
      decimals === 3 &&
      (s.match(/\./g) ?? []).length >= 1 &&
      !/^0\./.test(s)
    ) {
      normalized = s.replace(/\./g, '');
    } else normalized = s.replace(/[,']/g, '');
  } else normalized = s.replace(/'/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(sign * n * 100) / 100 : null;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Parse a date cell to ISO yyyy-mm-dd (German, ISO and Excel serials). */
export function parseStatementDate(v: CellValue | undefined): string | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) {
    return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  }
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) {
      const d = new Date(Math.round((v - 25569) * 86400 * 1000));
      return d.toISOString().slice(0, 10);
    }
    return null;
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const mo = Number(m[2]);
    const d = Number(m[1]);
    if (
      mo < 1 ||
      mo > 12 ||
      d < 1 ||
      d > new Date(Date.UTC(y, mo, 0)).getUTCDate()
    )
      return null;
    return `${y}-${pad2(mo)}-${pad2(d)}`;
  }
  return null;
}

/** The bank's booking date, whatever column was chosen as value date. */
const BOOKING_DATE = ['Buchungstag', 'Buchungsdatum', 'Booking date'].map(
  normalizeLabel
);
export function bookingDateOf(raw: unknown): string | null {
  const cell = Object.entries((raw ?? {}) as Record<string, string>).find(
    ([label]) => BOOKING_DATE.includes(normalizeLabel(label))
  );
  return cell ? parseStatementDate(cell[1]) : null;
}

export interface StatementRow {
  /** 1-based line number within the statement (data rows after the header). */
  line: number;
  valueDate: string | null;
  /** Negative for a debit; without a sign while the direction is unknown. */
  amount: number | null;
  direction: Direction;
  /** What makes it incoming or outgoing; null while that is unknown. */
  rule: DirectionRule | null;
  /** Why the direction is unknown; for staff. */
  reason: string | null;
  reference: string;
  payer: string;
  raw: Record<string, string>;
}

export interface ParsedStatement {
  headers: string[];
  headerRowIndex: number;
  /** Where the amounts are: the chosen column, then separate Soll/Haben. */
  amountColumns: number[];
  pair: [string, string] | null;
  rule: DirectionRule | null;
  /** Staff have to answer these before any row counts. */
  questions: DirectionQuestion[];
  rows: StatementRow[];
}

/**
 * A total or a carry-over has no date: it is no payment, and says nothing
 * about how the file shows the direction.
 */
export function datedRows(
  grid: CellValue[][],
  headerRowIndex: number,
  dateIndex: number
): CellValue[][] {
  const rows = grid.slice(headerRowIndex + 1).map((r) => r ?? []);
  const dated = rows.filter((r) => parseStatementDate(r[dateIndex]));
  return dated.length ? dated : rows;
}

/** Apply a column map to the sheet grid. */
export function extractRows(
  grid: CellValue[][],
  map: StatementColumnMap,
  headerRowIndex = findHeaderRow(grid)
): ParsedStatement {
  const headers = tableHeaders(grid, headerRowIndex);
  const idx = (label: string | null) =>
    label == null ? -1 : headers.indexOf(label);
  const iDate = idx(map.valueDate);
  const iAmount = idx(map.amount);
  const iRef = idx(map.reference);
  const iPayer = idx(map.payer);
  const missing = (
    [
      ['value date', iDate],
      ['amount', iAmount],
      ['payment reference', iRef],
    ] as const
  ).filter(([, i]) => i < 0);
  if (missing.length) {
    throw new Error(
      `Invalid column mapping: ${missing.map(([n]) => n).join(', ')} not found in the file`
    );
  }
  const direction = directionReader(
    headers,
    datedRows(grid, headerRowIndex, iDate),
    iAmount,
    { date: iDate, reference: iRef, payer: iPayer },
    map,
    parseAmount
  );
  const rows: StatementRow[] = [];
  let line = 0;
  for (let r = headerRowIndex + 1; r < grid.length; r++) {
    const cells = grid[r] ?? [];
    if (cells.every((c) => cellText(c) === '')) continue;
    line++;
    const raw: Record<string, string> = {};
    headers.forEach((h, i) => {
      const t = cellText(cells[i]);
      if (t) raw[h] = t;
    });
    rows.push({
      line,
      valueDate: parseStatementDate(cells[iDate]),
      ...direction.read(cells),
      ...(balanceLine(cells)
        ? {
            direction: 'unknown' as const,
            amount: null,
            rule: null,
            reason: 'This row is a balance, not a payment.',
          }
        : {}),
      reference: cellText(cells[iRef]).replace(/\s+/g, ' '),
      payer: iPayer >= 0 ? cellText(cells[iPayer]).replace(/\s+/g, ' ') : '',
      raw,
    });
  }
  return {
    headers,
    headerRowIndex,
    amountColumns: direction.amountColumns,
    pair: direction.pair,
    rule: direction.rule,
    questions: direction.questions,
    rows,
  };
}
