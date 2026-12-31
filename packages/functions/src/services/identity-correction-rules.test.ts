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
  contributionMonths: 38,
};
const changed = (field: string, before = 'x', after = 'y') => [
  { field, before, after },
];

describe('affectedPapers', () => {
  it('a name is on every paper, three of them signed', () => {
    expect(affectedPapers(changed('lastName'), claim)).toEqual({
      all: ['cover', 'v0901', 'a1310', 'poa', 'a1002'],
      signed: ['a1310', 'poa', 'a1002'],
    });
  });
  it('a passport date is on the A1002 only', () => {
    expect(affectedPapers(changed('passportExpiryDate'), claim)).toEqual({
      all: ['a1002'],
      signed: ['a1002'],
    });
    expect(
      affectedPapers(changed('passportExpiryDate'), {
        ...claim,
        certifiedA1002: false,
      }).signed
    ).toEqual([]);
  });
  it('nothing signed: everything is built again', () => {
    expect(
      affectedPapers(changed('dateOfBirth'), {
        ...claim,
        clientSigned: false,
        certifiedA1002: false,
      }).signed
    ).toEqual([]);
  });
  it('the direct route signs its own forms; the survivor pack is by hand', () => {
    expect(
      affectedPapers(changed('dateOfBirth'), { ...claim, direct: true }).signed
    ).toEqual(['direct_forms', 'a1002']);
    expect(
      affectedPapers(changed('dateOfBirth'), { ...claim, person: 'deceased' })
    ).toEqual({ all: ['survivor_pack'], signed: [] });
  });
});

it('a nationality that needs another reply form', () => {
  const signed = (before: string, after: string, months = 38) =>
    affectedPapers(changed('nationality', before, after), {
      ...claim,
      certifiedA1002: false,
      contributionMonths: months,
    }).signed;
  expect(signed('TH', 'IN')).toEqual(['reply']);
  expect(signed('IN', 'TH')).toEqual([]);
  expect(signed('IN', 'TH', 60)).toEqual(['reply']);
  expect(signed('TH', 'VN', 60)).toEqual([]);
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
  const birth = (d: string) =>
    correctionWarnings(change('dateOfBirth', d), on).join();
  expect(birth('1990-03-12')).not.toMatch(/VSNR/);
  expect(birth('1990-03-21')).toMatch(/VSNR/);
  expect(birth('1990-03-12')).toMatch(/eligibility check/);
  expect(correctionWarnings(change('passportNumber', 'X1'), on)).toEqual([]);
  expect(correctionWarnings(change('lastName', 'Example'), on)[0]).toMatch(
    /payout details stay/
  );
});
