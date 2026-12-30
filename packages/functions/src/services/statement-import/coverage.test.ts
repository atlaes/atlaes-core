import { describe, expect, it } from 'vitest';
import {
  rowPeriod,
  statedPeriod,
  statementCoverage,
  statementOverdue,
} from './coverage';
import { certainColumnMap, parseStatementDate } from './columns';

const p = (from: string, to: string) => ({ from, to });

describe('period covered by the statements', () => {
  it('is joined over weekends and holidays, in any order of upload', () => {
    // Fri 18 Dec → Mon 21 Dec; Wed 23 → Mon 28 over Christmas needs the 24th.
    expect(
      statementCoverage([
        p('2026-12-21', '2026-12-24'),
        p('2026-12-07', '2026-12-18'),
        p('2026-12-28', '2026-12-30'),
        p('2026-12-08', '2026-12-10'),
      ])
    ).toEqual({
      from: '2026-12-07',
      through: '2026-12-30',
      unbrokenThrough: '2026-12-30',
      gaps: [],
    });
  });

  it('names the missing working days', () => {
    expect(
      statementCoverage([
        p('2026-12-01', '2026-12-04'),
        p('2026-12-09', '2026-12-10'),
        p('2026-12-14', '2026-12-15'),
      ])
    ).toEqual({
      from: '2026-12-01',
      through: '2026-12-15',
      unbrokenThrough: '2026-12-04',
      gaps: [p('2026-12-07', '2026-12-08'), p('2026-12-11', '2026-12-11')],
    });
    expect(statementCoverage([]).through).toBeNull();
  });

  it('an old file uploaded today covers no new day', () => {
    const before = statementCoverage([p('2026-12-01', '2026-12-15')]);
    expect(
      statementCoverage([
        p('2026-12-01', '2026-12-15'),
        p('2026-12-01', '2026-12-04'),
      ])
    ).toEqual(before);
  });

  it('is overdue on the day the limit is reached', () => {
    expect(statementOverdue('2026-12-23', '2026-12-29', 7)?.overdue).toBe(
      false
    );
    expect(statementOverdue('2026-12-23', '2026-12-30', 7)).toEqual({
      days: 7,
      overdue: true,
    });
    expect(statementOverdue(null, '2026-12-30', 7)).toBeNull();
  });

  it('believes a stated period only if it holds all rows', () => {
    const head = ['Kontoauszug', 'Zeitraum: 01.12.2026 - 15.12.2026'];
    expect(
      statedPeriod(head, p('2026-12-03', '2026-12-14'), '2026-12-30')
    ).toEqual(p('2026-12-01', '2026-12-15'));
    expect(
      statedPeriod(head, p('2026-11-30', '2026-12-14'), '2026-12-30')
    ).toBeNull();
    expect(
      statedPeriod(['Erstellt am 16.12.2026'], null, '2026-12-30')
    ).toBeNull();
  });
});

describe('days a file can cover', () => {
  it('ends on the day of the upload, whatever the file states', () => {
    const head = ['Zeitraum: 01.12.2026 - 31.12.2027'];
    const rows = p('2026-12-03', '2026-12-14');
    expect(statedPeriod(head, rows, '2026-12-30')).toEqual(
      p('2026-12-01', '2026-12-30')
    );
    expect(statedPeriod(head, null, '2026-11-30')).toBeNull();
  });

  it('goes by the booking dates, not by a backdated value date', () => {
    const row = (bookingDate: string | null, valueDate: string | null) => ({
      bookingDate,
      valueDate,
    });
    const rows = [
      row('2026-12-14', '2026-11-04'),
      row('2026-12-15', '2026-12-15'),
      row(null, '2026-10-01'),
      row('2027-01-04', '2026-12-15'),
    ];
    expect(rowPeriod(rows, '2026-12-30')).toEqual(
      p('2026-12-14', '2026-12-15')
    );
    expect(
      rowPeriod(
        rows.map((r) => ({ ...r, bookingDate: null })),
        '2026-12-30'
      )
    ).toEqual(p('2026-10-01', '2026-12-15'));
    expect(rowPeriod([row('2027-01-04', null)], '2026-12-30')).toBeNull();
  });
});

describe('columns chosen without asking', () => {
  it('only when every label is a known one, or as confirmed last time', () => {
    expect(
      certainColumnMap(['Valutadatum', 'Verwendungszweck', 'Betrag'])
    ).toEqual({
      valueDate: 'Valutadatum',
      reference: 'Verwendungszweck',
      amount: 'Betrag',
      payer: null,
    });
    expect(
      certainColumnMap(['Datum Valuta neu', 'Verwendungszweck', 'Betrag'])
    ).toBeNull();
    const last = { valueDate: 'A', amount: 'B', reference: 'C', payer: null };
    expect(certainColumnMap(['A', 'B', 'C'], last)).toEqual(last);
    expect(certainColumnMap(['A', 'B', 'X'], last)).toBeNull();
  });

  it('not when debit and credit are told apart by another column', () => {
    expect(
      certainColumnMap(['Valuta', 'Verwendungszweck', 'Betrag', 'Soll/Haben'])
    ).toBeNull();
  });

  it('a day that does not exist is no date', () => {
    expect(parseStatementDate('30.02.2026')).toBeNull();
    expect(parseStatementDate('28.02.2026')).toBe('2026-02-28');
  });
});
