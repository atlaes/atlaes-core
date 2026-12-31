import { describe, expect, it } from 'vitest';
import { computeFeeSplit, DEFAULT_FEE_CONFIG as CFG } from '../drv-pack/fee';
import type { MandateTerms } from '../../drizzle/schema/payout-customers';
import {
  addPrior,
  bookingTerms,
  mandateTermsOf,
  termsConflict,
  termsExceptions,
  termsSchema,
} from './terms';

const standard: MandateTerms = {
  rate: 0.0975,
  capEur: 2500,
  agreement: 'Agreement of May 2024, page 2',
  minimumFee: false,
  prior: null,
  deregistration: null,
  exceptionReason: null,
};

describe('terms of a mandate', () => {
  it('standard terms with an agreement are no exception', () => {
    expect(termsExceptions(standard)).toEqual([]);
  });

  it('a missing agreement, a minimum fee, another rate or cap are', () => {
    expect(termsExceptions({ ...standard, agreement: null })).toHaveLength(1);
    expect(termsExceptions({ ...standard, minimumFee: true })).toHaveLength(1);
    expect(termsExceptions({ ...standard, rate: 0.12 })).toEqual([
      'the rate is not 9.75%',
    ]);
    expect(termsExceptions({ ...standard, capEur: 2000 })).toHaveLength(1);
  });

  it('nothing is taken over unless staff confirmed the check', () => {
    const typed = {
      ratePercent: 9.75,
      capEur: 2500,
      agreement: 'Agreement 2024',
      prior: null,
      deregistration: null,
    };
    expect(termsSchema.safeParse(typed).success).toBe(false);
    const ok = termsSchema.parse({ ...typed, verified: true });
    expect(mandateTermsOf(ok).rate).toBe(0.0975);
  });

  it('refuses the EUR 50 twice and earlier fees above the cap', () => {
    const prior = { feeEur: 400, deregistration: true, note: 'invoice 1' };
    expect(termsConflict({ ...standard, prior })).toBeNull();
    expect(
      termsConflict({ ...standard, prior, deregistration: 'mail' })
    ).toMatch(/Choose one/);
    expect(
      termsConflict({ ...standard, prior: { ...prior, feeEur: 2600 } })
    ).toMatch(/above the cap/);
  });

  it('an earlier fee uses up the cap and the share of the law firm', () => {
    const b = bookingTerms(
      {
        ...standard,
        prior: { feeEur: 2400, deregistration: false, note: 'invoice 1' },
      },
      CFG
    );
    const split = computeFeeSplit(
      10_000,
      { ...CFG, ...b.config },
      { prior: b.prior }
    );
    expect(split).toMatchObject({
      percentageFee: 100,
      lawFirmFee: 0,
      capped: true,
      clientAmount: 9900,
    });
  });

  it('adds fees from before the platform to those charged here', () => {
    const a = { percentageFee: 100, lawFirmFee: 0, deregistration: 0 };
    const b = { percentageFee: 900.5, lawFirmFee: 178.5, deregistration: 50 };
    expect(addPrior(null, null)).toBeNull();
    expect(addPrior(a, null)).toBe(a);
    expect(addPrior(a, b)).toEqual({
      percentageFee: 1000.5,
      lawFirmFee: 178.5,
      deregistration: 50,
    });
  });
});
