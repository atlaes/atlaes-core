/** Intake checks of a GPR claim: rules and texts. */
import { describe, expect, it } from 'vitest';
import { LOCAL_ASK } from '../../../../apps/gpr/lib/eligibility-rules';
import {
  hasPoBox,
  identityDocumentType,
  intakeFindings,
  LOCAL_PENSION_COUNTRIES,
  staffNotes,
  v0901FromLocalPension,
  type IntakeFacts,
} from './intake-check-rules';
import { countryIso } from './law-firm-pack';
import { DEFAULT_INTAKE_CHECKS } from './ops-settings';

const clean: IntakeFacts = {
  nationalId: false,
  passportExpiryDate: '2027-01-10',
  addressLine1: '1 Specimen Street',
  addressLine2: null,
  localPension: null,
  today: '2027-01-10',
};

describe('what the scan is', () => {
  it('goes by the machine-readable line, then by the classification', () => {
    expect(identityDocumentType('national_id', 'P<UTOSPECIMEN<<A')).toBe(
      'passport'
    );
    expect(identityDocumentType('passport', 'I<UTOD231458907<<<')).toBe(
      'national_id'
    );
    expect(identityDocumentType('National ID', '')).toBe('national_id');
    expect(identityDocumentType('passport', undefined)).toBe('passport');
    expect(identityDocumentType('residence permit', '')).toBeNull();
  });
});

describe('PO box', () => {
  it.each([
    'P.O. Box 123',
    'PO BOX 9',
    'P O Box 77, Sample City',
    'Post Office Box 4',
    'Postfach 10 20 30',
    'POB 12',
    'Apartado 55',
    'Apartado aéreo 1234',
    'Caixa Postal 900',
    'Casilla 12',
    'Casella postale 3',
    'Boîte postale 8',
    'B.P. 1204',
    'BP 77',
    'Private Bag X12',
    'Locked Bag 5',
    'PMB 40',
    'Posta Kutusu 6',
    'P.K. 15',
  ])('finds %s', (line) => {
    expect(hasPoBox('Flat 2', line)).toBe(true);
  });
  it.each([
    '12 Boxwood Street',
    '5 Box Hill Road',
    'Postfachweg 3',
    'Poststraße 9',
    'Apartment 12, Tower B',
    'Casillas Street 4',
    'BPI Building 3',
    'Port Road 1',
    '',
  ])('leaves %s alone', (line) => {
    expect(hasPoBox(line, null)).toBe(false);
  });
});

describe('findings', () => {
  it('has none for a passport valid today and a street address', () => {
    expect(intakeFindings(clean, DEFAULT_INTAKE_CHECKS)).toEqual([]);
  });

  it('names each point at its step; warn is the default', () => {
    const found = intakeFindings(
      {
        ...clean,
        nationalId: true,
        passportExpiryDate: '2027-01-09',
        addressLine2: 'PO Box 1',
        localPension: { country: 'TR', answer: 'yes-currently' },
      },
      DEFAULT_INTAKE_CHECKS
    );
    expect(found.map((f) => [f.key, f.step, f.mode])).toEqual([
      ['national_id', 'passportUpload', 'warn'],
      ['expired_passport', 'passportUpload', 'warn'],
      ['po_box', 'currentAddress', 'warn'],
      ['paying_abroad', 'currentAddress', 'warn'],
    ]);
    for (const f of found) expect(f.text).toContain('You can continue.');
  });

  it('says so when the client cannot go on', () => {
    const [f] = intakeFindings(
      { ...clean, nationalId: true },
      { ...DEFAULT_INTAKE_CHECKS, national_id: 'refuse' }
    );
    expect(f.mode).toBe('refuse');
    expect(f.text).toContain('cannot continue');
    expect(f.text).not.toContain('You can continue');
  });

  it('tells staff about contributions that ended, not the client', () => {
    const facts: IntakeFacts = {
      ...clean,
      localPension: { country: 'RS', answer: 'not-any-more' },
    };
    const found = intakeFindings(facts, DEFAULT_INTAKE_CHECKS);
    expect(found).toEqual([]);
    expect(staffNotes(facts, found)[0]).toMatchObject({ key: 'paid_abroad' });
  });
});

describe('state pension abroad', () => {
  it('is asked for the countries of the eligibility check', () => {
    expect(Object.keys(LOCAL_PENSION_COUNTRIES)).toEqual(LOCAL_ASK);
    for (const iso of LOCAL_ASK) expect(countryIso(iso)).toBe(iso);
  });
  it('answers V0901 6.1 and 6.3', () => {
    expect(v0901FromLocalPension('no')).toEqual({});
    expect(v0901FromLocalPension(null)).toEqual({});
    expect(v0901FromLocalPension('not-any-more')).toEqual({
      foreignContributions: true,
    });
    expect(v0901FromLocalPension('yes-currently')).toEqual({
      foreignContributions: true,
      currentlyInsuredAbroad: true,
    });
  });
});
