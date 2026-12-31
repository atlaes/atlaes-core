import { describe, expect, it } from 'vitest';
import {
  OLD_PROCESS_COLUMNS,
  oldProcessHash,
  oldProcessHit,
  oldProcessHits,
  parseOldProcessFile,
  type Person,
} from './match';

const person = (over: Partial<Person> = {}): Person => ({
  firstName: 'Maria',
  lastName: 'Garcia',
  vsnr: null,
  lawFirmRef: null,
  ...over,
});
const head = OLD_PROCESS_COLUMNS.join(';');
const read = (...lines: string[]) =>
  parseOldProcessFile([head, ...lines].join('\r\n'));
const errors = (...lines: string[]) =>
  (read(...lines) as { errors: string[] }).errors;

describe('which case an entry may be', () => {
  it.each([
    [
      'the same VSNR',
      { firstName: 'X', lastName: 'Y', vsnr: '12 010190 G 123' },
      { vsnr: '12010190G123' },
      'vsnr',
    ],
    [
      'the same Aktenzeichen',
      { firstName: 'X', lastName: 'Y', lawFirmRef: '06393/26' },
      { lawFirmRef: '06393-26' },
      'az',
    ],
    [
      'zeroes of the bank in front',
      {
        firstName: 'X',
        lastName: 'Y',
        lawFirmRef: '000000000000000000-06393-26',
      },
      { lawFirmRef: '06393-26' },
      'az',
    ],
    ['the full name', {}, {}, 'name'],
    ['more given names there', { firstName: 'Maria Ann' }, {}, 'name'],
    ['more given names here', {}, { firstName: 'Maria Ann' }, 'name'],
    ['accents', { lastName: 'García' }, {}, 'name'],
    [
      'a typing error in the VSNR',
      { vsnr: '12010190G124' },
      { vsnr: '12010190G123' },
      'name',
    ],
    ['another first name', { firstName: 'Mario' }, {}, null],
    ['an initial', { firstName: 'M' }, {}, null],
    [
      'a short number',
      { firstName: 'X', lastName: 'Y', vsnr: '12' },
      { vsnr: '12' },
      null,
    ],
  ] as const)('%s', (_name, entry, claim, by) => {
    const [e, c] = [person(entry), person(claim)];
    expect(oldProcessHit(e, c)).toBe(by);
    // The list finds the same as comparing two people.
    expect(oldProcessHits([e], [c]).map((h) => h.by)).toEqual(by ? [by] : []);
  });

  it('finds names written as one word or two', () => {
    const hits = oldProcessHits(
      [person({ lastName: 'Al Masri' }), person({ lastName: 'Almasri' })],
      [person({ lastName: 'Almasri' }), person({ lastName: 'Al-Masri' })]
    );
    expect(hits).toHaveLength(4);
  });
});

describe('the file', () => {
  it('is read with German and ISO numbers and dates', () => {
    expect(
      read(
        'Maria;Müller;12 010190 M 123;06393-26;3.038,49;03.11.2026;R 1;',
        'John;"Doe; Jr";;;1200.50;2026-11-04;;"by ""hand"""',
        ';;;;;;;'
      )
    ).toEqual({
      rows: [
        {
          firstName: 'Maria',
          lastName: 'Müller',
          vsnr: '12 010190 M 123',
          lawFirmRef: '06393-26',
          amount: 3038.49,
          receivedOn: '2026-11-03',
          reference: 'R 1',
          note: null,
        },
        {
          firstName: 'John',
          lastName: 'Doe; Jr',
          vsnr: null,
          lawFirmRef: null,
          amount: 1200.5,
          receivedOn: '2026-11-04',
          reference: null,
          note: 'by "hand"',
        },
      ],
    });
  });

  it('is refused as a whole, with the line', () => {
    expect(
      errors(
        'Maria;Garcia;;;abc;31.02.2026;;',
        ';Garcia;;;;;;',
        'Maria;Garcia;;;-5;;;',
        'Maria;Garcia'
      )
    ).toEqual([
      'Line 2: the amount cannot be read.',
      'Line 2: the date cannot be read (YYYY-MM-DD or DD.MM.YYYY).',
      'Line 3: first name and last name are needed.',
      'Line 4: the amount cannot be read.',
      'Line 5: 2 columns instead of 8.',
    ]);
    expect(errors('M�ller;x;;;;;;')[0]).toContain('UTF-8');
    expect(errors()).toEqual(['The file has no rows.']);
    expect(
      (parseOldProcessFile('name;amount\nx;1') as { errors: string[] })
        .errors[0]
    ).toContain('exactly these columns');
  });

  it('knows an entry again however it is written', () => {
    const e = {
      ...person({ vsnr: '12 010190 G 123' }),
      firstName: 'Maria',
      lastName: 'Garcia',
      amount: 10,
      receivedOn: null,
      reference: null,
      note: 'a',
    };
    expect(
      oldProcessHash({
        ...e,
        lastName: 'GARCIA',
        vsnr: '12010190G123',
        note: 'b',
      })
    ).toBe(oldProcessHash(e));
    expect(oldProcessHash({ ...e, amount: 10.01 })).not.toBe(oldProcessHash(e));
  });
});
