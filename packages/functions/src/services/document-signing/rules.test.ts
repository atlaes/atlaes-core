import { describe, expect, it } from 'vitest';
import { DEFAULT_POSTAL_AGENT } from '../ops-settings';
import {
  completedSince,
  CONFIRMATION_TEXT,
  needsPaperOriginal,
  papersOnRoute,
  sameContent,
  SIGN_BUTTON,
  SIGNABLE_PAPERS,
  type PaperDetails,
} from './rules';

const signed: PaperDetails = {
  firstName: 'Asha',
  lastName: 'Specimen',
  dateOfBirth: '1990-03-12',
  placeOfBirth: 'Pune',
  nationality: 'IN',
  passportNumber: 'X0000000',
  currentAddressLine1: '1 Example Road',
  currentPostalCode: '411001',
  currentCity: 'Pune',
  currentCountry: 'IN',
  vsnr: '65120390S512',
  germanContributionMonths: 72,
};
const changedBy = (now: Partial<PaperDetails>, before: PaperDetails = signed) =>
  SIGNABLE_PAPERS.filter((p) => !sameContent(p, before, { ...before, ...now }));

describe('which documents a change touches', () => {
  it.each<[string, Partial<PaperDetails>]>([
    ['phone', { phone: '+91 20 0000000' }],
    ['answers', { v0901Answers: { foreignContributions: true } }],
    ['bank', { bankName: 'Other Bank' }],
    ['IBAN', { iban: 'DE02120300000000202051' }],
    ['BIC', { iban: 'GB82WEST12345698765432', swiftBic: 'WESTGB2L' }],
    ['account number', { iban: null, accountNumber: '000123' }],
    ['bank address', { bankCity: 'Bonn' }],
    ['agent', { postalAgent: { ...DEFAULT_POSTAL_AGENT, street: 'Weg 2' } }],
  ])('direct route: %s, and only its forms', (_, change) => {
    const before = {
      ...signed,
      bankName: 'Example Bank',
      iban: 'DE89370400440532013000',
      postalAgent: DEFAULT_POSTAL_AGENT,
    };
    expect(changedBy(change, before)).toEqual(['direct_forms']);
  });

  it('compares a detail filled in later from then on', () => {
    const before = { ...signed, vsnr: null };
    const filled = { ...before, vsnr: '65120390S512' };
    const completed = completedSince({ details: before }, filled);
    expect(completed).toEqual({ vsnr: '65120390S512' });
    expect(completedSince({ details: before, completed }, filled)).toBeNull();
    const same = (now: PaperDetails) =>
      sameContent('a1310', before, now, completed);
    expect(same(filled)).toBe(true);
    expect(same({ ...filled, vsnr: '65120390S520' })).toBe(false);
  });

  it('only those that print it', () => {
    expect(changedBy({ currentAddressLine1: '2 Example Road' })).toEqual([
      'a1310',
      'direct_forms',
    ]);
    expect(changedBy({ passportNumber: 'X1111111' })).toEqual(['poa']);
    expect(changedBy({ vsnr: '65120390S513' })).toEqual([
      'a1310',
      'reply',
      'direct_forms',
    ]);
    expect(changedBy({ firstName: 'Ashaa' })).toEqual([
      'a1310',
      'poa',
      'direct_forms',
    ]);
    expect(changedBy({ placeOfBirth: 'Goa' })).toEqual(['direct_forms']);
  });

  it('counts a corrected letter, not a blank or another way to write it', () => {
    expect(
      changedBy({
        lastName: ' Specimen ',
        currentCountry: 'India',
        vsnr: '65 120390 S 512',
        dateOfBirth: '1990-03-12T00:00:00.000Z',
      })
    ).toEqual([]);
  });

  it('a detail completed after the signature is not a change of it', () => {
    const before = { ...signed, vsnr: null, germanContributionMonths: null };
    expect(
      changedBy({ vsnr: '65120390S512', germanContributionMonths: 72 }, before)
    ).toEqual([]);
    // An address that was there is one.
    expect(changedBy({ currentAddressLine2: 'Flat 4' })).toEqual([
      'direct_forms',
    ]);
  });

  it('another reply form is a new document, also with the same details', () => {
    expect(changedBy({ germanContributionMonths: 40 })).toEqual([]);
    const without = { ...signed, nationality: 'NG' };
    expect(
      changedBy(
        { germanContributionMonths: 72 },
        { ...without, germanContributionMonths: 40 }
      )
    ).toEqual(['reply', 'direct_forms']);
  });
});

it('asks per route', () => {
  expect(papersOnRoute({ ...signed, handlingRoute: 'direct' })).toEqual([
    'direct_forms',
  ]);
  expect(papersOnRoute({ ...signed, handlingRoute: null })).toContain('poa');
});

it('keeps paper originals for Oldenburg-Bremen', () => {
  expect(needsPaperOriginal('poa', 'OLB')).toBe(true);
  expect(needsPaperOriginal('a1310', 'OLB')).toBe(true);
  expect(needsPaperOriginal('reply', 'OLB')).toBe(false);
  expect(needsPaperOriginal('poa', 'BUND')).toBe(false);
});

it('uses the texts of the handover word for word', () => {
  expect(CONFIRMATION_TEXT).toBe(
    'I confirm that the information provided is complete and correct and authorise the use of my previously provided signature on this document.'
  );
  expect(SIGN_BUTTON).toBe('Sign and send to our team');
});
