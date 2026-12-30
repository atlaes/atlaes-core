import { describe, expect, it } from 'vitest';
import {
  affectedPapers,
  cleanValue,
  correctionWarnings,
  fieldsOf,
} from './identity-correction-rules';

const today = '2026-12-31';
const claim = {
  person: 'applicant' as const,
  survivor: false,
  direct: false,
  clientSigned: true,
  certifiedA1002: true,
};

describe('affectedPapers', () => {
  it('a name is on every paper, three of them signed', () => {
    expect(affectedPapers(['lastName'], claim)).toEqual({
      all: ['cover', 'v0901', 'a1310', 'poa', 'a1002'],
      signed: ['a1310', 'poa', 'a1002'],
    });
  });
  it('a passport date is on the A1002 only', () => {
    expect(affectedPapers(['passportExpiryDate'], claim)).toEqual({
      all: ['a1002'],
      signed: ['a1002'],
    });
    expect(
      affectedPapers(['passportExpiryDate'], {
        ...claim,
        certifiedA1002: false,
      }).signed
    ).toEqual([]);
  });
  it('nothing signed: everything is built again', () => {
    expect(
      affectedPapers(['dateOfBirth'], {
        ...claim,
        clientSigned: false,
        certifiedA1002: false,
      }).signed
    ).toEqual([]);
  });
  it('the direct route signs its own forms; the survivor pack is by hand', () => {
    expect(
      affectedPapers(['dateOfBirth'], { ...claim, direct: true }).signed
    ).toEqual(['direct_forms', 'a1002']);
    expect(
      affectedPapers(['dateOfBirth'], { ...claim, person: 'deceased' })
    ).toEqual({ all: ['survivor_pack'], signed: [] });
  });
});

describe('cleanValue', () => {
  it('trims, and empties only the optional names', () => {
    expect(cleanValue('firstName', '  Asha   Devi ', today)).toEqual({
      value: 'Asha Devi',
    });
    expect(cleanValue('birthName', ' ', today)).toEqual({ value: null });
    expect(cleanValue('lastName', '', today)).toHaveProperty('problem');
  });
  it('checks dates and countries', () => {
    expect(cleanValue('dateOfBirth', '12.03.1990', today)).toHaveProperty(
      'problem'
    );
    expect(cleanValue('passportExpiryDate', '2030-01-01', today)).toEqual({
      value: '2030-01-01',
    });
    expect(cleanValue('nationality', 'IN', today)).toEqual({ value: 'IN' });
    expect(cleanValue('nationality', 'Atlantis', today)).toHaveProperty(
      'problem'
    );
  });
});

it('the late spouse has no passport fields', () => {
  expect(fieldsOf('deceased')).not.toContain('passportNumber');
  expect(fieldsOf('applicant')).toContain('passportNumber');
});

it('warns about the insurance number and the payout', () => {
  const change = (field: string, after: string) => [
    { field, before: 'x', after },
  ];
  const on = { vsnr: '65 120390 S 512', payout: true };
  expect(correctionWarnings(change('dateOfBirth', '1990-03-12'), on)).toEqual(
    []
  );
  expect(
    correctionWarnings(change('dateOfBirth', '1990-03-21'), on)[0]
  ).toMatch(/VSNR/);
  expect(correctionWarnings(change('lastName', 'Example'), on)[0]).toMatch(
    /payout details stay/
  );
});
