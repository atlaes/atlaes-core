import { describe, expect, it } from 'vitest';
import {
  lateSpouseSchema,
  marriageCertificateIssuedAfterDeath,
  readingsDiffer,
  survivorReviewNotes,
  validateSurvivorIntake,
  type LateSpouseDetails,
} from './survivor-claim';
import {
  normalizeDeathCertificate,
  normalizeMarriageCertificate,
} from './survivor-ocr';
import { drvPackClientFromClaim } from './law-firm-pack';

const NOW = new Date('2026-12-22T10:00:00Z');

const lateSpouse: LateSpouseDetails = {
  firstName: 'Thabo',
  lastName: 'Mokoena',
  birthName: '',
  dateOfBirth: '1961-04-02',
  placeOfBirth: 'Durban',
  nationality: 'South Africa',
  gender: 'male',
  dateOfDeath: '2025-11-03',
  causeOfDeath: 'Heart failure',
  deathFromAccident: false,
};

const ALL_DOCS = [
  'passport',
  'death_certificate',
  'deceased_passport',
  'marriage_certificate',
];

describe('survivor intake validation', () => {
  it('accepts a complete survivor intake', () => {
    expect(
      validateSurvivorIntake(
        { lateSpouse, marriageCertificateIssueDate: '2025-12-01' },
        ALL_DOCS,
        NOW
      )
    ).toEqual([]);
  });

  it('needs every survivor document', () => {
    const errors = validateSurvivorIntake(
      { lateSpouse, marriageCertificateIssueDate: '2025-12-01' },
      ['passport'],
      NOW
    );
    expect(errors).toEqual([
      'Death certificate is required',
      'Late spouse’s passport is required',
      'Marriage certificate is required',
    ]);
  });

  it('refuses a marriage certificate issued on or before the date of death', () => {
    for (const issued of ['2025-11-03', '1990-06-16']) {
      expect(
        validateSurvivorIntake(
          { lateSpouse, marriageCertificateIssueDate: issued },
          ALL_DOCS,
          NOW
        )
      ).toEqual([
        'The marriage certificate must have been issued after the date of death',
      ]);
    }
    expect(
      marriageCertificateIssuedAfterDeath('2025-11-04', '2025-11-03')
    ).toBe(true);
    expect(marriageCertificateIssuedAfterDeath(null, '2025-11-03')).toBe(false);
  });

  it('never infers the accident answer and accepts an unknown cause', () => {
    const errors = validateSurvivorIntake(
      {
        lateSpouse: {
          ...lateSpouse,
          causeOfDeath: '',
          causeUnknown: true,
          deathFromAccident: null,
        },
        marriageCertificateIssueDate: '2025-12-01',
      },
      ALL_DOCS,
      NOW
    );
    expect(errors).toEqual([
      'Please answer whether your late spouse died as a result of an accident',
    ]);
  });

  it('checks the dates of death against today and the date of birth', () => {
    expect(
      validateSurvivorIntake(
        {
          lateSpouse: { ...lateSpouse, dateOfDeath: '2027-01-01' },
          marriageCertificateIssueDate: '2027-02-01',
        },
        ALL_DOCS,
        NOW
      )
    ).toContain('Date of death cannot be in the future');
    expect(
      validateSurvivorIntake(
        {
          lateSpouse: { ...lateSpouse, dateOfDeath: '1960-01-01' },
          marriageCertificateIssueDate: '2025-12-01',
        },
        ALL_DOCS,
        NOW
      )
    ).toContain('Date of death cannot be before the date of birth');
  });

  it('rejects unknown keys in the late spouse payload', () => {
    expect(lateSpouseSchema.safeParse({ ...lateSpouse }).success).toBe(true);
    expect(
      lateSpouseSchema.safeParse({ ...lateSpouse, passportNumber: 'X1' })
        .success
    ).toBe(false);
  });
});

describe('survivor review notes', () => {
  it('flags an unknown cause and details that differ between the two sources', () => {
    expect(
      survivorReviewNotes({
        lateSpouse: { ...lateSpouse, causeUnknown: true },
        deathCertificate: {
          firstName: 'Thabo',
          lastName: 'Mokoena',
          dateOfBirth: '1961-04-02',
        },
        deceasedPassport: {
          firstName: 'THABO',
          lastName: 'Mokwena',
          dateOfBirth: '1961-02-04',
        },
      })
    ).toEqual([
      'Cause of death unknown: check the death certificate before filing.',
      'Surname differs between the death certificate and the late spouse’s passport.',
      'Date of birth differs between the death certificate and the late spouse’s passport.',
    ]);
  });

  it('ignores case and accents when comparing names', () => {
    expect(
      survivorReviewNotes({
        deathCertificate: { firstName: 'José', lastName: 'Müller' },
        deceasedPassport: { firstName: 'JOSE', lastName: 'MULLER' },
      })
    ).toEqual([]);
  });
});

describe('comparing readings', () => {
  it('compares names in other scripts and ignores a missing value', () => {
    expect(readingsDiffer('Ivanov', 'IVANOV ')).toBe(false);
    expect(readingsDiffer('Иванов', 'Петров')).toBe(true);
    expect(readingsDiffer('1961-04-02', '1961-02-04')).toBe(true);
    expect(readingsDiffer('Mokoena', null)).toBe(false);
  });
});

describe('survivor OCR normalisation', () => {
  it('keeps only real dates from a death certificate', () => {
    const data = normalizeDeathCertificate({
      firstName: ' Thabo ',
      lastName: 'Mokoena',
      dateOfBirth: '1961-04-02',
      dateOfDeath: 'unknown',
      causeOfDeath: 'Heart failure',
    });
    expect(data.firstName).toBe('Thabo');
    expect(data.dateOfBirth).toBe('1961-04-02');
    expect(data.dateOfDeath).toBe('');
    expect(data.causeOfDeath).toBe('Heart failure');
  });

  it('does not prefill a marriage certificate issue date that is the wedding date', () => {
    expect(
      normalizeMarriageCertificate({
        issueDate: '1990-06-16',
        marriageDate: '1990-06-16',
      }).issueDate
    ).toBe('');
    expect(
      normalizeMarriageCertificate({
        issueDate: '2025-12-01',
        marriageDate: '1990-06-16',
      }).issueDate
    ).toBe('2025-12-01');
  });
});

describe('DRV pack for survivor claims', () => {
  it('is never built automatically', () => {
    const mapping = drvPackClientFromClaim({
      claimType: 'surviving_spouse',
      firstName: 'Naledi',
      lastName: 'Mokoena',
      dateOfBirth: '1964-01-01',
      nationality: 'South Africa',
      placeOfBirth: 'Durban',
      passportNumber: 'A0000000',
      currentAddressLine1: '1 Example Road',
      currentAddressLine2: null,
      currentCity: 'Durban',
      currentPostalCode: '4001',
      currentCountry: 'South Africa',
      germanStreet: 'Beispielstraße 1',
      germanPostalCode: '10115',
      germanCity: 'Berlin',
      moveOutDate: '2000-01-01',
      vsnr: null,
      vsnrWaivedAt: new Date(),
      sex: 'female',
      birthName: null,
      phone: null,
      germanContributionMonths: 30,
    });
    expect(mapping.client).toBeNull();
    expect(mapping.missing.join(' ')).toMatch(/survivor pack/);
  });
});
