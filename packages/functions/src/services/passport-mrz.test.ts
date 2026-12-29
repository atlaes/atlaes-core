import { describe, expect, it } from 'vitest';
import specimens from '../../../../apps/vbl/e2e-staging/fixtures/specimens.json';
import {
  mrzCheckDigit,
  readMrz,
  verifyPassportFields,
  type PassportFields,
} from './passport-mrz';

const NOW = new Date('2026-12-29T00:00:00Z');

// Invented person with the pattern of the reported case: a Thai passport
// whose country code runs into a surname that starts with a vowel.
const yy = { birth: '850318', expiry: '310608' };
const number = 'AB1234567';
const LINE1 = 'P<THAINSPEC<<SOMCHAI'.padEnd(44, '<');
const LINE2 =
  `${number}${mrzCheckDigit(number)}THA${yy.birth}${mrzCheckDigit(yy.birth)}M${yy.expiry}${mrzCheckDigit(yy.expiry)}`.padEnd(
    44,
    '<'
  );
const PRINTED = `KINGDOM OF THAILAND
Surname
INSPEC
Title / Name
MR. SOMCHAI
Date of Birth 18 MAR 1985
Place of Birth
CHIANG MAI
Date of Issue 09 JUN 2021
Date of Expiry 08 JUN 2031
Passport No. ${number}`;

const answer = (over: Partial<PassportFields> = {}): PassportFields => ({
  firstName: 'SOMCHAI',
  lastName: 'INSPEC',
  dateOfBirth: '1985-03-18',
  gender: 'male',
  placeOfBirth: 'CHIANG MAI',
  nationality: 'THA',
  passportNumber: number,
  passportIssueDate: '2021-06-09',
  passportExpiryDate: '2031-06-08',
  issuingCountry: 'THA',
  ...over,
});
const verify = (text: string, over: Partial<PassportFields> = {}) =>
  verifyPassportFields(answer(over), text, NOW);

describe('readMrz', () => {
  it('reads every specimen passport', () => {
    for (const p of Object.values(specimens.passports)) {
      expect(readMrz(p.ocrText, NOW)).toMatchObject({
        surname: p.surname,
        givenNames: p.givenNames,
        nationality: p.nationality,
        passportNumber: p.passportNumber,
        dateOfBirth: p.dateOfBirth,
        expiryDate: p.dateOfExpiry,
        gender: p.sex === 'F' ? 'female' : 'male',
      });
    }
  });

  it('copes with spaces, escapes, joined lines and O for 0', () => {
    const messy = [
      `${LINE1.replace(/</g, '&lt;')}\n${LINE2}`,
      `\`${LINE1}\` ${LINE2}`,
      `${LINE1}\n\n${LINE2.replace('THA', ' THA ')}`,
      `${LINE1}\n${LINE2.replace('310608', '31O6O8')}`,
    ];
    for (const text of messy) {
      expect(readMrz(text, NOW)).toMatchObject({
        surname: 'INSPEC',
        expiryDate: '2031-06-08',
      });
    }
  });

  it('refuses a line whose check digits are wrong', () => {
    expect(
      readMrz(`${LINE1}\n${LINE2.replace('310608', '310609')}`, NOW)
    ).toBeNull();
  });

  it('does not guess the surname when the country codes differ', () => {
    const mrz = readMrz(`${LINE1.replace('THA', 'THB')}\n${LINE2}`, NOW);
    expect(mrz).toMatchObject({ surname: null, dateOfBirth: '1985-03-18' });
  });

  it('reads the one-letter German code', () => {
    const line2 = LINE2.replace('THA', 'D<<');
    expect(readMrz(`P<D<<MUSTER<<MAX<<<<<<<<\n${line2}`, NOW)).toMatchObject({
      nationality: 'D',
      surname: 'MUSTER',
    });
  });
});

describe('verifyPassportFields', () => {
  it('fixes the reported case: only the MRZ was read, the rest made up', () => {
    const { data, check } = verify(`![img](img-0.jpeg)\n${LINE1}\n${LINE2}`, {
      lastName: 'THAINSPEC',
      placeOfBirth: '',
      passportIssueDate: '2015-06-02',
      passportExpiryDate: '2028-01-18',
    });
    expect(data).toMatchObject({
      firstName: 'SOMCHAI',
      lastName: 'INSPEC',
      dateOfBirth: '1985-03-18',
      passportNumber: number,
      passportExpiryDate: '2031-06-08',
      passportIssueDate: '',
      placeOfBirth: '',
    });
    expect(check).toMatchObject({
      mrzFound: true,
      printedChars: 0,
      corrected: ['passportExpiryDate', 'lastName'],
      dropped: ['passportIssueDate'],
    });
  });

  it('leaves a correct answer alone', () => {
    const { data, check } = verify(`${PRINTED}\n${LINE1}\n${LINE2}`);
    expect(data).toMatchObject(answer());
    expect(check).toMatchObject({ corrected: [], dropped: [] });
  });

  it('leaves the specimen passports alone', () => {
    for (const p of Object.values(specimens.passports)) {
      const { check } = verifyPassportFields(
        {
          firstName: p.givenNames,
          lastName: p.surname,
          dateOfBirth: p.dateOfBirth,
          gender: p.sex === 'F' ? 'female' : 'male',
          placeOfBirth: p.placeOfBirth,
          nationality: p.nationalityName,
          passportNumber: p.passportNumber,
          passportIssueDate: p.dateOfIssue,
          passportExpiryDate: p.dateOfExpiry,
          issuingCountry: p.countryName,
        },
        p.ocrText,
        NOW
      );
      expect(check).toMatchObject({ corrected: [], dropped: [] });
    }
  });

  it('keeps accents, drops a title and undoes swapped names', () => {
    const line1 = 'P<THAMUELLER<<JOSE'.padEnd(44, '<');
    const text = `Müller\nJosé\n${line1}\n${LINE2}`;
    expect(
      verify(text, { lastName: 'Müller', firstName: 'Mr. José' }).data
    ).toMatchObject({ lastName: 'Müller', firstName: 'José' });
    expect(
      verify(text, { lastName: 'José', firstName: 'Müller' }).data
    ).toMatchObject({ lastName: 'MUELLER', firstName: 'JOSE' });
  });

  it('without a readable MRZ keeps only what is printed', () => {
    expect(verify(PRINTED).check.dropped).toEqual([]);
    const { data } = verify(PRINTED, {
      passportIssueDate: '2015-06-02',
      placeOfBirth: 'BANGKOK',
      passportNumber: 'ZZ9999999',
    });
    expect(data).toMatchObject({
      passportIssueDate: '',
      placeOfBirth: '',
      passportNumber: '',
      passportExpiryDate: '2031-06-08',
    });
  });

  it.each([
    '09.06.2021',
    '2021-06-09',
    '09 JUN/JUIN 21',
    '9 มิ.ย. 2021',
    'JUN 09, 2021',
    '09062021',
  ])('finds an issue date printed as %s', (printed) => {
    const { data } = verify(`Issued ${printed}\n${LINE1}\n${LINE2}`);
    expect(data.passportIssueDate).toBe('2021-06-09');
  });
});
