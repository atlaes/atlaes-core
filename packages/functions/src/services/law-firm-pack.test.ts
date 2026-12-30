import { describe, expect, it } from 'vitest';
import {
  caseCopyFields,
  countryNameDe,
  countryIso,
  drvDirectPackClientFromClaim,
  drvPackClientFromClaim,
  submissionPackKey,
  type DrvClaimFields,
} from './law-firm-pack';

const full: DrvClaimFields = {
  firstName: 'Priya',
  lastName: 'Sharma',
  dateOfBirth: '1990-03-12',
  nationality: 'India',
  placeOfBirth: 'Pune',
  passportNumber: 'Z1234567',
  currentAddressLine1: '14 MG Road',
  currentAddressLine2: null,
  currentCity: 'Pune',
  currentPostalCode: '411001',
  currentCountry: 'IN',
  germanStreet: 'Musterstraße 1',
  germanPostalCode: '10115',
  germanCity: 'Berlin',
  moveOutDate: '2024-06-30',
  vsnr: '65 120390 S 512',
  sex: 'female',
  birthName: null,
  phone: null,
  germanContributionMonths: 38,
};

describe('countryIso', () => {
  it('accepts ISO codes and German or English names', () => {
    expect(countryIso('in')).toBe('IN');
    expect(countryIso('Indien')).toBe('IN');
    expect(countryIso('India')).toBe('IN');
    expect(countryIso('South Korea')).toBe('KR');
    expect(countryIso('Atlantis')).toBeNull();
    // What the passport OCR returns as the nationality (pre-UAT audit).
    expect(countryIso('PHL')).toBe('PH');
    expect(countryIso('IND')).toBe('IN');
    expect(countryIso('D')).toBe('DE');
    expect(countryIso('Indian')).toBe('IN');
    expect(countryIso('FILIPINO')).toBe('PH');
    expect(countryIso('Brazilian')).toBe('BR');
    expect(countryIso('Republic of the Philippines')).toBe('PH');
    expect(countryIso("People's Republic of China")).toBe('CN');
    expect(countryIso('Vietnam')).toBe('VN');
    expect(countryIso('Sri Lanka')).toBe('LK');
    expect(countryIso('UK')).toBe('GB');
    expect(countryIso(null)).toBeNull();
  });
});

describe('drvPackClientFromClaim', () => {
  it('maps a complete claim', () => {
    const m = drvPackClientFromClaim(full);
    expect(m.missing).toEqual([]);
    expect(m.client).toMatchObject({
      citizenshipIso: 'IN',
      residenceIso: 'IN',
      countryLabel: 'Indien',
      lastGermanAddress: 'Musterstraße 1, 10115 Berlin',
    });
  });

  it('carries the previous surnames (V0901 Geburtsname / Frühere Namen)', () => {
    const m = drvPackClientFromClaim({
      ...full,
      birthName: 'Mokoena',
      formerNames: 'Dlamini',
    });
    expect(m.client).toMatchObject({
      birthName: 'Mokoena',
      formerNames: 'Dlamini',
    });
  });

  it('lists what is missing instead of guessing', () => {
    const m = drvPackClientFromClaim({
      ...full,
      vsnr: null,
      passportNumber: ' ',
      sex: 'x',
      nationality: 'Atlantis',
    });
    expect(m.client).toBeNull();
    expect(m.missing).toEqual(
      expect.arrayContaining([
        'insurance number (VSNR)',
        'passport number',
        'sex (male/female/none/diverse)',
        'nationality as a recognised country',
      ])
    );
  });

  it('builds without a VSNR once ops allowed it', () => {
    const blocked = drvPackClientFromClaim({ ...full, vsnr: null });
    expect(blocked.missing).toEqual(['insurance number (VSNR)']);
    const m = drvPackClientFromClaim({
      ...full,
      vsnr: null,
      vsnrWaivedAt: new Date('2026-12-16T10:00:00Z'),
    });
    expect(m.missing).toEqual([]);
    expect(m.client?.vsnr).toBe('');
  });

  it('still flags a malformed VSNR when the waiver is set', () => {
    const m = drvPackClientFromClaim({
      ...full,
      vsnr: '12-34',
      vsnrWaivedAt: new Date(),
    });
    expect(m.missing).toEqual([
      'insurance number (VSNR) in the format 12345678A123',
    ]);
  });
});

describe('submissionPackKey', () => {
  it('is unique per generation and safe for S3', () => {
    const key = submissionPackKey('abc', new Date('2026-09-22T09:14:05.123Z'));
    expect(key).toBe('claims/abc/submission-pack/2026-09-22T09-14-05-123Z.pdf');
  });
});

describe('firm copy fields (owner order, 20 Oct 2026)', () => {
  const base = {
    firstName: 'Priya',
    lastName: 'Sharma',
    currentAddressLine1: 'MG Road 12a',
    currentAddressLine2: null,
    currentPostalCode: '411001',
    currentCity: 'Pune',
    currentCountry: 'India',
    dateOfBirth: '1990-03-12',
    nationality: 'India',
    moveOutDate: '2024-06-30',
    lawFirmRef: '06152-26',
    identifier: { label: 'Versicherungsnummer', value: '65 120390 S 512' },
    carrier: { name: 'DRV Nord', address: 'Musterweg 1, 12345 Musterstadt' },
  };

  it('orders name, street, house number, postal code, city, country (German)', () => {
    const f = caseCopyFields(base);
    expect(f.address.map((x) => [x.key, x.value])).toEqual([
      ['firstName', 'Priya'],
      ['lastName', 'Sharma'],
      ['street', 'MG Road'],
      ['houseNumber', '12a'],
      ['postalCode', '411001'],
      ['city', 'Pune'],
      ['country', 'Indien'],
    ]);
    expect(f.details.map((x) => [x.key, x.value])).toEqual([
      ['dateOfBirth', '12.03.1990'],
      ['nationality', 'Indien'],
      ['identifier', '65 120390 S 512'],
      ['carrier', 'DRV Nord'],
      ['carrierAddress', 'Musterweg 1, 12345 Musterstadt'],
    ]);
    expect(f.german.map((x) => [x.key, x.value])).toEqual([
      ['leftGermany', '30.06.2024'],
      ['aktenzeichen', '06152-26'],
    ]);
  });

  it('uses the labels and the order of the handover (ch. 11)', () => {
    const f = caseCopyFields(base);
    expect(
      [...f.address, ...f.details, ...f.german].map((x) => x.label)
    ).toEqual([
      'Vorname',
      'Nachname',
      'Straße',
      'Hausnummer',
      'PLZ',
      'Ort',
      'Land',
      'Geburtsdatum',
      'Staatsangehörigkeit',
      'Versicherungsnummer',
      'Zuständiger Rentenversicherungsträger',
      'Versandanschrift',
      'Wegzug aus Deutschland',
      'Aktenzeichen',
    ]);
  });

  it('splits leading house numbers and keeps an address supplement', () => {
    const f = caseCopyFields({
      ...base,
      currentAddressLine1: '111 Abbey Road',
      currentAddressLine2: 'Flat 4',
    });
    expect(f.address.slice(2, 5).map((x) => [x.key, x.value])).toEqual([
      ['street', 'Abbey Road'],
      ['houseNumber', '111'],
      ['addressSupplement', 'Flat 4'],
    ]);
  });

  it('leaves the house number empty when the line has none', () => {
    const f = caseCopyFields({ ...base, currentAddressLine1: 'Rua Augusta' });
    expect(f.address[2].value).toBe('Rua Augusta');
    expect(f.address[3].value).toBeNull();
  });
});

describe('countryNameDe', () => {
  it('uses the register name, then ICU, then the stored value', () => {
    expect(countryNameDe('India')).toBe('Indien');
    expect(countryNameDe('BR')).toBe('Brasilien');
    expect(countryNameDe('Brasilien')).toBe('Brasilien');
    expect(countryNameDe('MZ')).toBe('Mosambik');
    expect(countryNameDe('Atlantis')).toBe('Atlantis');
    expect(countryNameDe('')).toBeNull();
  });
});

describe('drvDirectPackClientFromClaim', () => {
  it('needs the client bank account for the direct pack', () => {
    const m = drvDirectPackClientFromClaim(full);
    expect(m.client).toBeNull();
    expect(m.missing).toEqual([
      'bank: client bank account (IBAN or account number)',
    ]);
  });

  it('maps the confirmed account to its V0901 branch', () => {
    const m = drvDirectPackClientFromClaim({
      ...full,
      iban: 'DE89 3704 0044 0532 0130 00',
      bankName: 'Commerzbank',
      accountHolderName: 'Priya Sharma',
    });
    expect(m.missing).toEqual([]);
    expect(m.client).not.toBeNull();
    expect(m.bankMapping.branch).toBe('germany');
    expect(m.bankMapping.warnings).toEqual([]);
  });
});
