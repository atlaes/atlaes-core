/**
 * What a statement file holds, counted a second time and apart from the
 * parser: "compare row counts and amounts with the actual file" (handover
 * v1.2 ch. 07). It works on the raw text or sheet XML and shares no code
 * with csv.ts, columns.ts or the cell reader of xlsx.ts, so a row or amount
 * they lose or misread shows up as a difference.
 */

import { decodeText } from './csv';
import { dataSheet, type CellValue } from './xlsx';

interface RawRow {
  /** Text of the cell in this column. */
  cell(index: number): string;
}

export interface FileCount {
  /** Rows with any content below the header. */
  rows: number;
  /** Their amounts without the sign, in cents. */
  cents: number;
}

/** "1.234,56", "-1,234.56", "12,00 S", "EUR 5" → cents without a sign. */
export function rawCents(text: string): number {
  const digits = text
    .replace(/EUR|€/gi, '')
    .replace(/(Soll|Haben|DBIT|CRDT|DR|CR|S|H|D|C)\s*$/i, '')
    .replace(/[\s()+-]/g, '');
  const m = /^([\d.,']*?)(?:[.,](\d{1,2}))?$/.exec(digits);
  if (!m || !/\d/.test(digits)) return 0;
  const whole = m[1].replace(/\D/g, '') || '0';
  return Number(whole) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

function csvRows(buf: Buffer, delimiter: string, columns: number): RawRow[] {
  const count = (s: string, ch: string) => s.split(ch).length - 1;
  const records: string[] = [];
  let open = false;
  for (const line of decodeText(buf).split(/\r\n|\n|\r/)) {
    // A line with all its columns is a row, even after a stray quote.
    const whole = columns > 1 && count(line, delimiter) >= columns - 1;
    if (open && !whole) records[records.length - 1] += `\n${line}`;
    else {
      records.push(line);
      open = false;
    }
    if (count(line, '"') % 2) open = !open;
  }
  return records
    .filter((r) => r.split(delimiter).join('').replace(/["\s]/g, ''))
    .map((r) => {
      const d = delimiter === '\t' ? '\\t' : delimiter;
      const fields = [
        ...`${delimiter}${r}`.matchAll(
          new RegExp(`${d}("(?:[^"]|"")*"|[^${d}]*)`, 'g')
        ),
      ].map((m) => m[1].replace(/^"|"$/g, ''));
      return { cell: (i) => fields[i] ?? '' };
    });
}

function letters(index: number): string {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function xlsxRows(buf: Buffer): RawRow[] {
  const { sheet, shared } = dataSheet(buf);
  const plain = (xml: string) => xml.replace(/<[^>]*>/g, '');
  const strings = shared
    .split(/<si[\s>]/)
    .slice(1)
    .map((s) => plain(`<${s}`));
  const text = (cell: string) => {
    const value = /<v>([^<]*)<\/v>/.exec(cell)?.[1];
    if (/^[^>]*\st="s"/.test(cell)) return strings[Number(value)] ?? '';
    return value ?? plain(/<is>.*<\/is>/s.exec(cell)?.[0] ?? '');
  };
  return sheet
    .split(/<row[\s>]/)
    .slice(1)
    .map((row) => row.split(/<c(?=\s)/).slice(1))
    .filter((cells) => cells.some((c) => text(c).trim()))
    .map((cells) => ({
      cell: (i) => {
        const at = new RegExp(`^[^>]*\\sr="${letters(i)}\\d+"`);
        const named = cells.some((c) => /^[^>]*\sr="/.test(c));
        const cell = named ? cells.find((c) => at.test(c)) : cells[i];
        const value = cell ? text(cell) : '';
        // Excel writes 0.1 + 0.2 as 0.30000000000000004.
        return /^-?\d+\.\d{3,}(E-?\d+)?$/.test(value)
          ? Number(value).toFixed(2)
          : value;
      },
    }));
}

/**
 * `grid` and `headerRowIndex` as the parser saw them: only to leave out the
 * title and the header. `amountColumns`: the first with a value counts.
 */
export function countFile(
  file: { kind: 'xlsx' | 'csv'; buf: Buffer; delimiter: string },
  grid: CellValue[][],
  headerRowIndex: number,
  amountColumns: number[]
): FileCount {
  const above = grid
    .slice(0, headerRowIndex + 1)
    .filter((r) => r?.some((c) => c != null && String(c).trim() !== '')).length;
  const all =
    file.kind === 'xlsx'
      ? xlsxRows(file.buf)
      : csvRows(file.buf, file.delimiter, grid[headerRowIndex]?.length ?? 1);
  const rows = all.slice(above);
  return {
    rows: rows.length,
    cents: rows.reduce(
      (sum, r) =>
        sum +
        (amountColumns.map((i) => rawCents(r.cell(i).trim())).find(Boolean) ??
          0),
      0
    ),
  };
}
