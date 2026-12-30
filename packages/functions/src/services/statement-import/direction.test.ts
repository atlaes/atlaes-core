import { describe, expect, it } from 'vitest';
import { extractRows, type StatementColumnMap } from './columns';
import { countFile, rawCents } from './file-check';
import { readStatementGrid } from './parse';
import { makeXlsx, makeZip } from './test-zip';
import type { CellValue } from './xlsx';

const table = (
  labels: string[],
  staff: Partial<StatementColumnMap>,
  ...rows: CellValue[][]
) =>
  extractRows(
    [
      ['Valuta', 'Zweck', ...labels],
      ...rows.map((r) => ['01.12.26', 'REF', ...r]),
    ],
    {
      valueDate: 'Valuta',
      reference: 'Zweck',
      amount: 'Betrag',
      payer: null,
      ...staff,
    },
    0
  );
/** Direction and amount per row, for these extra columns. */
const read = (...args: Parameters<typeof table>) =>
  table(...args).rows.map((r) => [r.direction, r.amount]);
const asked = (...args: Parameters<typeof table>) =>
  table(...args).questions.map((q) =>
    q.kind === 'signed'
      ? '±'
      : q.kind === 'pair'
        ? q.headers.join('|')
        : q.header
  );
const signed = { amountSigned: true };

describe('direction of a row', () => {
  it('a signed amount counts only after staff confirmed the sign', () => {
    const rows = [['5,00'], ['-5,00'], ['0,00']];
    expect(asked(['Betrag'], {}, ...rows)).toEqual(['±']);
    expect(read(['Betrag'], {}, ...rows).map(([d]) => d)).not.toContain(
      'credit'
    );
    expect(read(['Betrag'], signed, ...rows)).toEqual([
      ['credit', 5],
      ['debit', -5],
      ['debit', 0],
    ]);
    // "It does not show them": no question left, and nothing is received.
    expect(asked(['Betrag'], { amountSigned: false }, ...rows)).toEqual([]);
    expect(read(['Betrag'], { amountSigned: false }, ['5,00'])).toEqual([
      ['unknown', 5],
    ]);
  });

  it('an amount that can be read in two ways is unknown', () => {
    for (const cell of [
      '5,00-',
      '(5,00)',
      '(-5,00)',
      '-5,00-',
      '--5,00',
      '1.234',
      '1,234',
      '5,00 -',
      '5,000.00,1',
      'S 5,00',
      '\u22125,00',
    ])
      expect(read(['Betrag'], signed, [cell])[0][0], cell).toBe('unknown');
    for (const cell of [
      '5',
      '+5,00',
      '1.234,56',
      '1,234.56',
      "1'234.56",
      'EUR 5,0',
      1.234,
    ])
      expect(read(['Betrag'], signed, [cell])[0][0], String(cell)).toBe(
        'credit'
      );
  });

  it('by a mark, under any of its names; unclear marks are unknown', () => {
    for (const label of [
      'Soll/Haben',
      'S/H',
      'Kennzeichen',
      'Soll-Haben-Kennzeichen',
      'Debit/Credit',
      'D/C',
      '+/-',
    ])
      expect(
        // The confirmed sign does not help a row without a mark.
        read(
          ['Betrag', label],
          signed,
          ['5,00', 'S'],
          ['5,00', 'H'],
          ['-5,00', 'S'],
          ['5,00', ''],
          ['-5,00', 'H'],
          ['5,00 S', 'H'],
          ['5,00', 'X']
        ),
        label
      ).toEqual([
        ['debit', -5],
        ['credit', 5],
        ['debit', -5],
        ['unknown', 5],
        ['unknown', 5],
        ['unknown', 5],
        ['unknown', 5],
      ]);
    // No mark in the whole column: no row is received.
    expect(read(['Betrag', 'S/H'], signed, ['5,00', ''])).toEqual([
      ['unknown', 5],
    ]);
    for (const [out, into] of [
      ['Ausgehend', 'Eingehend'],
      ['Zahlungsausgang', 'Zahlungseingang'],
      ['Lastschrift', 'Gutschrift'],
      ['DBIT', 'CRDT'],
      ['Soll', 'Haben'],
    ])
      expect(
        read(['Betrag', 'S/H'], {}, ['5,00', out], ['5,00', into])
      ).toEqual([
        ['debit', -5],
        ['credit', 5],
      ]);
  });

  it('a column that is not understood is asked about', () => {
    const cases: [label: string, ...values: string[]][] = [
      ['', 'S', 'H'],
      ['', 'S', 'X'],
      ['', 'irgendwas'],
      ['Typ', 'Zahlung'],
      ['Umsatzart', 'Überweisung'],
      ['Buchungstext', 'SEPA-Lastschrift'],
      ['Info', 'Eingehende Zahlung', 'Beleg 4'],
      ['Code', 'A', 'E'],
      ['Code', '0', '1'],
      ['Kennzeichen', 'foo', 'bar'],
      ['Zahlungsausgang', 'ja'],
    ];
    for (const [label, ...values] of cases) {
      const header = label || 'Column 4';
      const rows = values.map((v) => ['5,00', v]);
      const name = `${header}: ${values}`;
      expect(asked(['Betrag', label], signed, ...rows), name).toEqual([header]);
      expect(
        read(['Betrag', label], signed, ...rows).every(
          ([d]) => d === 'unknown'
        ),
        name
      ).toBe(true);
    }
    // An answer that cannot be true is no answer.
    expect(
      asked(['Betrag', 'Code'], { meanings: { Code: 'marks' } }, ['5,00', 'A'])
    ).toContain('Code');
    // Not asked about: these cannot tell anything.
    expect(
      asked(['Betrag', 'Waehrung', 'Saldo', 'Filiale', 'Beleg'], signed, [
        '5,00',
        'EUR',
        '-9,00',
        'Mitte',
        '4711',
      ])
    ).toEqual([]);
  });

  it('"says nothing" does not hide a mark for outgoing', () => {
    const staff = { ...signed, meanings: { Info: 'none' as const } };
    expect(
      read(
        ['Betrag', 'Info'],
        staff,
        ['5,00', 'Ausgehend'],
        ['5,00', 'Überweisung'],
        ['5,00', 'Gutschr. Überweisung'],
        ['-5,00', 'Ausgehend']
      )
    ).toEqual([
      ['unknown', 5],
      ['unknown', 5],
      ['credit', 5],
      ['debit', -5],
    ]);
  });

  it('a value in a debit column counts in every row, whatever staff said', () => {
    const head = ['Betrag', 'Lastschriftbetrag', 'Lastschrift'];
    const staff = { ...signed, meanings: { Lastschrift: 'none' as const } };
    expect(
      read(
        head,
        staff,
        ['5,00', '', ''],
        ['5,00', '0,00', ''],
        ['5,00', '5,00', ''],
        ['5,00', '', 'x'],
        ['-3,50', '', '']
      )
    ).toEqual([
      ['credit', 5],
      ['credit', 5],
      ['unknown', 5],
      ['unknown', 5],
      ['debit', -3.5],
    ]);
  });

  it('"D" is a country only in a column without credit marks', () => {
    const staff = { ...signed, meanings: { Land: 'none' as const } };
    expect(
      read(['Betrag', 'Land'], staff, ['5,00', 'D'], ['5,00', 'CH'])
    ).toEqual([
      ['credit', 5],
      ['credit', 5],
    ]);
    expect(
      read(['Betrag', 'Land'], staff, ['5,00', 'D'], ['5,00', 'C'])
    ).toEqual([
      ['unknown', 5],
      ['credit', 5],
    ]);
  });

  it('asks which of two columns is incoming when they are never both filled', () => {
    const head = ['Spalte A', 'Spalte B'];
    const rows = [
      ['5,00', ''],
      ['', '7,00'],
    ];
    expect(asked(head, { ...signed, amount: 'Spalte A' }, ...rows)).toEqual([
      'Spalte A|Spalte B',
    ]);
    expect(read(head, { ...signed, amount: 'Spalte A' }, ...rows)).toEqual([
      ['unknown', 5],
      ['unknown', null],
    ]);
    expect(
      read(head, { amount: 'Spalte A', incomingColumn: 'Spalte B' }, ...rows)
    ).toEqual([
      ['debit', -5],
      ['credit', 7],
    ]);
  });

  it('by separate columns, whichever of them was chosen', () => {
    for (const [out, into] of [
      ['Soll', 'Haben'],
      ['Zahlungsausgang', 'Zahlungseingang'],
      ['Paid out', 'Paid in'],
      ['Money out', 'Money in'],
      ['Belastungen', 'Gutschriften'],
    ])
      for (const amount of [out, into])
        expect(
          read(
            [out, into],
            { amount },
            ['', '7,00'],
            ['6,00', ''],
            ['7,00', '7,00'],
            ['0,00', '7,00'],
            ['6,00', '0,00'],
            ['', '-7,00'],
            ['(6,00)', '']
          ),
          amount
        ).toEqual([
          ['credit', 7],
          ['debit', -6],
          ['unknown', 7],
          ['credit', 7],
          ['debit', -6],
          ['unknown', 7],
          ['unknown', 6],
        ]);
  });

  it('a chosen column of outgoing payments is never received', () => {
    const { rows, questions } = table(
      ['Zahlungsausgang'],
      { amount: 'Zahlungsausgang', ...signed },
      ['5,00']
    );
    expect(questions).toEqual([]);
    expect(rows[0]).toMatchObject({
      direction: 'unknown',
      reason: expect.stringContaining('holds outgoing payments'),
    });
  });

  it('a Haben column alone still needs the confirmation', () => {
    expect(asked(['Haben'], { amount: 'Haben' }, ['5,00'])).toEqual(['±']);
    // Without a Soll column an empty Haben says nothing.
    expect(
      read(['Betrag', 'Haben'], signed, ['5,00', '5,00'], ['6,00', ''])
    ).toEqual([
      ['credit', 5],
      ['unknown', 6],
    ]);
    expect(read(['Betrag', 'Haben'], signed, ['5,00', '4,00'])).toEqual([
      ['unknown', 5],
    ]);
  });

  it('a mark behind the balance may be the one of the balance', () => {
    expect(
      read(
        ['Betrag', 'S/H', 'Saldo', 'S/H'],
        {},
        ['5,00', 'H', '9,00', 'S'],
        ['5,00', 'S', '9,00', 'H']
      )
    ).toEqual([
      ['credit', 5],
      ['debit', -5],
    ]);
    const only = ['Betrag', 'Saldo', 'S/H'];
    expect(asked(only, signed, ['5,00', '9,00', 'H'])).toEqual(['S/H']);
    expect(
      read(only, { meanings: { 'S/H': 'marks' } }, ['5,00', '9,00', 'S'])
    ).toEqual([['debit', -5]]);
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
