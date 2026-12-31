/** Intake checks of a GPR claim: rules and texts. */
import { describe, expect, it } from 'vitest';
import { LOCAL_ASK } from '../../../../apps/gpr/lib/eligibility-rules';
import {
  hasPoBox,
  identityDocumentType,
  intakeFindings,
  LOCAL_PENSION_COUNTRIES,
  passportScan,
  staffNotes,
  v0901FromLocalPension,
  type IntakeFacts,
} from './intake-check-rules';
import { countryIso } from './law-firm-pack';
import { DEFAULT_INTAKE_CHECKS } from './ops-settings';

const clean: IntakeFacts = {
  scan: { nationalId: false, expiry: null, unreadAfter: null },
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
    for (const type of [
      'id_card',
      'identity_card',
      'ID card',
      'National ID card',
    ])
      expect(identityDocumentType(type, '')).toBe('national_id');
    expect(identityDocumentType('other', '')).toBeNull();
    expect(identityDocumentType('passport', undefined)).toBe('passport');
    expect(identityDocumentType('residence permit', '')).toBeNull();
  });
});

describe('the passport files', () => {
  const file = (documentType: string | null, more = {}) => ({
    passportExpiryDate: '2030-01-01',
    ...(documentType ? { documentType } : {}),
    ...more,
  });
  it('a date is certain only from the machine-readable line', () => {
    // The specimen of ICAO 9303.
    const mrz2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';
    const scan = (more: object) =>
      passportScan([file('passport', more)], []).expiry;
    expect(scan({ mrz2, passportExpiryDate: '2012-04-15' })?.certain).toBe(
      true
    );
    expect(scan({ mrz2, passportExpiryDate: '2030-01-01' })?.certain).toBe(
      false
    );
    expect(scan({ passportExpiryDate: 'soon' })).toBeNull();
  });
  it('a passport beside the card counts', () => {
    expect(
      passportScan([file('national_id'), file('passport')], []).nationalId
    ).toBe(false);
  });
  it('an unread file after the order is named, not one before it', () => {
    expect(passportScan([null], []).unreadAfter).toBeNull();
    expect(passportScan([null], [file('national_id')]).unreadAfter).toBe(
      'national_id'
    );
    expect(passportScan([null], [file('passport')]).unreadAfter).toBe('other');
    expect(
      passportScan([file('passport')], [file('national_id')]).unreadAfter
    ).toBeNull();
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
    'GPO Box 1234',
    'G.P.O. Box 12',
    'P.O.B. 45',
    'PK 34',
    'P.K 34',
    'Поштански фах 12',
    'Поштенски фах 3',
    'П. фах 7',
    'Postboks 55',
    'Mail Bag 3',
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
    'Postfachstraße 2',
    'Postfachgasse 4',
    'Boxhagener Straße 12',
    'P.O. Boxhagen GmbH',
    'P.O. Trading Ltd',
    'Post Office Road 3',
    'BP Road 3',
    'Block PK, House 3',
    'Lahore, PK 54000',
    'Bagatelle Mail 3',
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
        scan: { ...clean.scan, nationalId: true },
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
      { ...clean, scan: { ...clean.scan, nationalId: true } },
      { ...DEFAULT_INTAKE_CHECKS, national_id: 'refuse' }
    );
    expect(f.mode).toBe('refuse');
    expect(f.text).toContain('cannot continue');
    expect(f.text).not.toContain('You can continue');
  });

  const REFUSE = {
    national_id: 'refuse',
    expired_passport: 'refuse',
    po_box: 'refuse',
    paying_abroad: 'refuse',
  } as const;
  const expired = (certain: boolean, typed: string | null): IntakeFacts => ({
    ...clean,
    passportExpiryDate: typed,
    scan: { ...clean.scan, expiry: { date: '2020-01-01', certain } },
  });

  it('goes by the expiry date of the scan, typed or not', () => {
    for (const typed of [null, '', '2020-01-01'])
      expect(intakeFindings(expired(false, typed), REFUSE)).toMatchObject([
        { key: 'expired_passport', mode: 'refuse' },
      ]);
    // The machine-readable line is not outvoted by a typed date.
    expect(intakeFindings(expired(true, '2040-01-01'), REFUSE)).toMatchObject([
      { mode: 'refuse' },
    ]);
    // The printed text may be misread: on, with both dates for staff.
    const facts = expired(false, '2040-01-01');
    const found = intakeFindings(facts, REFUSE);
    expect(found).toMatchObject([{ key: 'expired_passport', mode: 'warn' }]);
    expect(staffNotes(facts, found).map((n) => n.key)).toEqual([
      'expired_passport',
      'expiry_differs',
    ]);
    expect(staffNotes(facts, found)[1].text).toMatch(/2020-01-01.*2040-01-01/);
  });

  it('tells staff about two different dates, both in the future', () => {
    const facts: IntakeFacts = {
      ...clean,
      scan: { ...clean.scan, expiry: { date: '2030-01-01', certain: true } },
    };
    expect(intakeFindings(facts, REFUSE)).toEqual([]);
    expect(staffNotes(facts, [])).toMatchObject([{ key: 'expiry_differs' }]);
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
