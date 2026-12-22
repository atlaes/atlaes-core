import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  INTAKE_PROFILES,
  intakePlan,
  routingLabelFor,
  suggestedCurrency,
  validateIntakeBank,
} from './intake-profiles';

const base = { accountHolderName: 'Joseph Okafor', bankName: 'Westpac' };

describe('intakePlan (GPR-Payout-Fields-v2 routing examples)', () => {
  it.each([
    ['AU', 'AUD', 'mapped', 'AUD'],
    ['DE', 'EUR', 'eur', 'EUR'],
    ['NG', 'NGN', 'unmapped', 'NGN'],
    ['GB', 'USD', 'unmapped', 'USD'],
    ['KZ', 'KZT', 'unmapped', 'KZT'],
    ['UA', 'UAH', 'unmapped', 'UAH'],
    // v1.6: supported; staff check the fields (no profile yet).
    ['PH', 'PHP', 'unmapped', 'PHP'],
    ['QA', 'QAR', 'unmapped', 'QAR'],
    ['MW', 'MWK', 'unsupported', 'EUR'],
    ['KZ', 'MWK', 'unsupported', 'EUR'],
    ['KZ', 'EUR', 'eur', 'EUR'],
    ['RU', 'RUB', 'restricted_review', null],
    ['SD', 'SDG', 'restricted_review', null],
    ['BY', 'BYN', 'restricted_review', null],
  ])('%s + %s → %s (%s)', (country, currency, branch, transfer) => {
    const plan = intakePlan(country, currency);
    expect(plan.branch).toBe(branch);
    expect(plan.transferCurrency).toBe(transfer);
    expect(plan.requestedCurrency).toBe(currency);
  });

  it('asks only the profile fields: AUD BSB + account, no SWIFT', () => {
    expect(intakePlan('AU', 'AUD').fields.map((f) => f.label)).toEqual([
      'Account number',
      'BSB',
    ]);
    expect(intakePlan('ZA', 'ZAR').fields.map((f) => f.label)).toEqual([
      'Account number',
    ]);
    expect(intakePlan('IN', 'INR').fields.map((f) => f.key)).toEqual([
      'account',
      'routing',
      'accountType',
    ]);
  });

  it('MXN and SGD: routing optional (release accepts a BIC instead)', () => {
    const mx = intakePlan('MX', 'MXN').fields.find((f) => f.key === 'routing');
    expect(mx?.required).toBe(false);
  });

  it('EUR outside SEPA: SWIFT/BIC + one identifier and the EUR notice', () => {
    const plan = intakePlan('MW', 'MWK');
    expect(plan.eurMethod).toBe('direct_eur_swift');
    expect(plan.fields.map((f) => f.key)).toEqual(['swiftBic', 'identifier']);
    expect(plan.notice?.title).toBe('Can your account receive euros?');
    expect(plan.notice?.body).toContain('in MWK');
    // Without Wise, every non-SEPA country outside review gets EUR SWIFT.
    expect(intakePlan('PH', 'EUR').eurMethod).toBe('direct_eur_swift');
  });

  it('EUR to a SEPA account: IBAN only', () => {
    const plan = intakePlan('FR', 'EUR');
    expect(plan.eurMethod).toBe('own_sepa');
    expect(plan.fields.map((f) => f.key)).toEqual(['iban']);
  });

  it('GHS profile is disabled pending provider confirmation → unmapped', () => {
    expect(INTAKE_PROFILES.GHS.disabled).toBe(true);
    expect(intakePlan('GH', 'GHS').branch).toBe('unmapped');
  });

  it('no confirmed EUR route (former provider exclusions) → review', () => {
    expect(intakePlan('AF', 'AFN').branch).toBe('restricted_review');
    expect(intakePlan('AF', 'EUR').branch).toBe('restricted_review');
  });

  it('incomplete until both country and currency are chosen', () => {
    expect(intakePlan('', 'AUD').branch).toBe('incomplete');
    expect(intakePlan('AU', '').canSave).toBe(false);
  });
});

describe('validateIntakeBank', () => {
  it('AUD: maps BSB to bank_routing_code and bsb, accepts XXX-XXX', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'AU',
      currency: 'AUD',
      account: '1234 4821',
      routing: '062-000',
    });
    expect(r.errors).toEqual({});
    expect(r.record).toMatchObject({
      preferredCurrency: 'AUD',
      requestedCurrency: 'AUD',
      accountNumber: '12344821',
      bankRoutingCode: '062000',
      bsb: '062000',
      iban: '',
      swiftBic: '',
    });
  });

  it('rejects a BSB of the wrong length with the profile format', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'AU',
      currency: 'AUD',
      account: '12344821',
      routing: '0620',
    });
    expect(r.ok).toBe(false);
    expect(r.errors.routing).toContain('6 digits');
  });

  it('INR: uppercases the IFSC and needs the account type', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'IN',
      currency: 'INR',
      account: '00123456789',
      routing: 'sbin0001234',
    });
    expect(r.errors.accountType).toBeDefined();
    const ok = validateIntakeBank({
      ...base,
      bankCountry: 'IN',
      currency: 'INR',
      account: '00123456789',
      routing: 'sbin0001234',
      accountType: 'Non-Resident',
    });
    expect(ok.record).toMatchObject({
      bankRoutingCode: 'SBIN0001234',
      bankAccountType: 'Non-Resident',
      accountNumber: '00123456789',
      bsb: '',
    });
  });

  it('keeps leading zeros (ZAR account number)', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'ZA',
      currency: 'ZAR',
      account: '0123 456 789',
    });
    expect(r.record?.accountNumber).toBe('0123456789');
  });

  it('IBAN-profile currency (CHF) stores the IBAN, checks the checksum', () => {
    const bad = validateIntakeBank({
      ...base,
      bankCountry: 'CH',
      currency: 'CHF',
      account: 'CH93 0076 2011 6238 5295 8',
    });
    expect(bad.ok).toBe(false);
    const good = validateIntakeBank({
      ...base,
      bankCountry: 'CH',
      currency: 'CHF',
      account: 'CH93 0076 2011 6238 5295 7',
    });
    expect(good.record).toMatchObject({
      iban: 'CH9300762011623852957',
      accountNumber: '',
    });
  });

  it('EUR fallback: stores EUR as transfer, MWK as requested, SWIFT kept', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'MW',
      currency: 'MWK',
      swiftBic: 'nbmamwmw',
      identifier: '0012 3456 7890',
    });
    expect(r.record).toMatchObject({
      preferredCurrency: 'EUR',
      requestedCurrency: 'MWK',
      swiftBic: 'NBMAMWMW',
      accountNumber: '001234567890',
      iban: '',
    });
  });

  it('EUR via SEPA: the IBAN must belong to the bank country', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'FR',
      currency: 'EUR',
      iban: 'DE89 3704 0044 0532 0130 00',
    });
    expect(r.errors.iban).toContain('bank country');
  });

  it('unmapped: the identifier is optional and the currency is kept', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'NG',
      currency: 'NGN',
    });
    expect(r.ok).toBe(true);
    expect(r.record).toMatchObject({
      preferredCurrency: 'NGN',
      accountNumber: '',
      iban: '',
    });
  });

  it('restricted review cannot be saved', () => {
    const r = validateIntakeBank({
      ...base,
      bankCountry: 'RU',
      currency: 'RUB',
    });
    expect(r.ok).toBe(false);
    expect(r.plan.branch).toBe('restricted_review');
  });

  it('holder and bank name are always required', () => {
    const r = validateIntakeBank({
      bankCountry: 'AU',
      currency: 'AUD',
      accountHolderName: ' ',
      bankName: '',
      account: '1',
      routing: '062000',
    });
    expect(Object.keys(r.errors).sort()).toEqual([
      'accountHolderName',
      'bankName',
    ]);
  });
});

describe('helpers', () => {
  it('routingLabelFor: release labels for the four it can prefill', () => {
    expect(routingLabelFor('AUD')).toBe('BSB');
    expect(routingLabelFor('USD')).toBe('Routing number');
    expect(routingLabelFor('INR')).toBe('IFSC');
    expect(routingLabelFor('GBP')).toBe('Sort code');
    expect(routingLabelFor('CAD')).toBe('Canadian routing number');
    expect(routingLabelFor('ZAR')).toBeNull();
  });

  it('suggestedCurrency only when unambiguous', () => {
    expect(suggestedCurrency('AU')).toBe('AUD');
    expect(suggestedCurrency('DE')).toBe('EUR');
    expect(suggestedCurrency('PH')).toBeNull();
    expect(suggestedCurrency('GB')).toBe('GBP');
  });
});

describe('GPR app copy', () => {
  it('apps/gpr keeps a verbatim copy of this file', () => {
    const here = fs.readFileSync(
      path.join(__dirname, 'intake-profiles.ts'),
      'utf8'
    );
    const copy = fs
      .readFileSync(
        path.join(
          __dirname,
          '../../../../../apps/gpr/components/account/payout/intake-profiles.ts'
        ),
        'utf8'
      )
      .split('\n')
      .slice(2)
      .join('\n');
    expect(copy).toBe(here);
  });
});
