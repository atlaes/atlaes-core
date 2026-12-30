import { describe, expect, it } from 'vitest';
import { extractRows } from './columns';
import { countFile, rawCents } from './file-check';
import { readStatementGrid } from './parse';
import { makeXlsx, makeZip } from './test-zip';

/** Direction and amount per row, for these extra columns. */
const read = (labels: string[], amount: string, ...rows: string[][]) =>
  extractRows(
    [
      ['Valuta', 'Zweck', ...labels],
      ...rows.map((r) => ['01.12.26', 'REF', ...r]),
    ],
    { valueDate: 'Valuta', reference: 'Zweck', amount, payer: null },
    0
  ).rows.map((r) => [r.direction, r.amount]);

describe('direction of a row', () => {
  it('by the sign alone when nothing else says it', () => {
    expect(
      read(
        ['Betrag'],
        'Betrag',
        ['5,00'],
        ['-5,00'],
        ['5,00 S'],
        ['5,00 H'],
        ['5,00-']
      )
    ).toEqual([
      ['credit', 5],
      ['debit', -5],
      ['debit', -5],
      ['credit', 5],
      ['debit', -5],
    ]);
  });

  it('by a mark, under any of its names; unclear marks are unknown', () => {
    for (const label of [
      'Soll/Haben',
      'S/H',
      'Kennzeichen',
      'Soll-Haben-Kennzeichen',
      'Debit/Credit',
      'D/C',
      '',
    ])
      expect(
        read(
          ['Betrag', label],
          'Betrag',
          ['5,00', 'S'],
          ['5,00', 'H'],
          ['-5,00', 'S'],
          ['5,00', ''],
          ['-5,00', 'H'],
          ['5,00 S', 'H']
        ),
        label
      ).toEqual([
        ['debit', -5],
        ['credit', 5],
        ['debit', -5],
        ['unknown', 5],
        ['unknown', 5],
        ['unknown', 5],
      ]);
    expect(
      read(['Betrag', 'Soll/Haben'], 'Betrag', ['5,00', 'X'], ['5,00', '2'])
    ).toEqual([
      ['unknown', 5],
      ['unknown', 5],
    ]);
  });

  it('by separate columns, whichever of them was chosen', () => {
    for (const chosen of ['Soll', 'Haben'])
      expect(
        read(
          ['Soll', 'Haben'],
          chosen,
          ['', '7,00'],
          ['6,00', ''],
          ['7,00', '7,00'],
          ['0,00', '7,00'],
          ['6,00', '0,00']
        ),
        chosen
      ).toEqual([
        ['credit', 7],
        ['debit', -6],
        ['unknown', 7],
        ['credit', 7],
        ['debit', -6],
      ]);
  });

  it('the mark of the balance is not the mark of the payment', () => {
    expect(
      read(
        ['Betrag', 'S/H', 'Saldo', 'S/H'],
        'Betrag',
        ['5,00', 'H', '9,00', 'S'],
        ['5,00', 'S', '9,00', 'H']
      )
    ).toEqual([
      ['credit', 5],
      ['debit', -5],
    ]);
  });

  it('a currency code is no mark', () => {
    expect(
      read(['Betrag', 'Währungskennzeichen'], 'Betrag', ['5,00', 'EUR'])
    ).toEqual([['credit', 5]]);
  });
});

describe('the file counted a second time', () => {
  const count = (buf: Buffer, name: string, amountColumn: number) => {
    const { kind, grid, delimiter } = readStatementGrid(name, buf);
    return countFile({ kind, buf, delimiter }, grid, 0, [amountColumn]);
  };

  it('reads amounts without the sign', () => {
    expect(
      ['1.234,56', '-1,234.56', '12,00 S', '5', '3.038', 'EUR 0,5', 'x'].map(
        rawCents
      )
    ).toEqual([123456, 123456, 1200, 500, 303800, 50, 0]);
  });

  it('agrees with a good CSV, quotes and line breaks included', () => {
    const text =
      'Valuta;Zweck;Betrag\n01.12.26;"A; ""b""\nc";"1.000,50"\n;;\n02.12.26;;-2,25\n';
    expect(count(Buffer.from(text), 'a.csv', 2)).toEqual({
      rows: 2,
      cents: 100275,
    });
    expect(
      count(Buffer.from('Date,Text,Amount\n1,a,"1,000.50"\n'), 'a.csv', 2)
    ).toEqual({ rows: 1, cents: 100050 });
  });

  it('sees an Excel row that the parser overwrites', () => {
    const row = (r: number, amount: string) =>
      `<row r="${r}"><c r="A${r}" t="s"><v>0</v></c><c r="B${r}"><v>${amount}</v></c></row>`;
    const buf = makeXlsx(row(1, '0') + row(2, '10.5') + row(2, '20'), ['x']);
    expect(readStatementGrid('a.xlsx', buf).grid).toHaveLength(2);
    expect(count(buf, 'a.xlsx', 1)).toEqual({ rows: 2, cents: 3050 });
  });
});

describe('workbooks with several sheets', () => {
  const sheet = (text: string) =>
    `<worksheet><sheetData>${text && `<row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row>`}</sheetData></worksheet>`;
  const book = (...texts: string[]) =>
    makeZip(
      Object.fromEntries(
        texts.map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(t)])
      )
    );

  it('are refused when more than one has data, never read in part', () => {
    expect(() => readStatementGrid('a.xlsx', book('Nov', 'Dez'))).toThrow(
      /^Invalid file: 2 sheets of this workbook contain data/
    );
    expect(readStatementGrid('a.xlsx', book('', 'Dez', '')).grid).toEqual([
      ['Dez'],
    ]);
    expect(() => readStatementGrid('a.xlsx', book('', ''))).toThrow(/empty/);
  });
});
