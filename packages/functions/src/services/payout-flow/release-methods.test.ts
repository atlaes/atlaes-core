import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  currencyName,
  lastFour,
  managedCurrency,
  planMethods,
  prefillFor,
  releaseFields,
  validateReleaseBank,
  type Destination,
  type ReleaseBankInput,
} from './release-methods';
import {
  INTAKE_PROFILES,
  PAYOUT_CURRENCIES,
  PAYOUT_REVIEW_COUNTRIES,
} from './intake-profiles';
import { buildQuote, illustrationDiffers, termsDiffer } from './quote';

const at = (country: string, currency: string): Destination => ({
  country,
  currency,
});
const states = (d: Destination, cleared = false) =>
  planMethods(d, cleared).methods.map((m) => `${m.route}:${m.state}`);
const holder = { accountHolder: 'Mei Tanaka', bank: 'Example Bank' };
const check = (
  route: 'A' | 'B' | 'C',
  d: Destination,
  input: Partial<ReleaseBankInput>
) => validateReleaseBank(route, d, { ...holder, ...input });

describe('payout methods (spec v1.5, screen 3)', () => {
  it('euros in a SEPA country: SEPA only', () => {
    expect(states(at('DE', 'EUR'))).toEqual(['A:ready']);
    expect(states(at('CH', 'EUR'))).toEqual(['A:ready']);
  });

  it('euros outside SEPA: SWIFT, and a SEPA account of the client’s own', () => {
    expect(states(at('AU', 'EUR'))).toEqual(['C:ready', 'A:ready']);
  });

  it('a local currency: managed conversion, SWIFT, SEPA', () => {
    expect(states(at('IN', 'INR'))).toEqual(['B:ready', 'C:ready', 'A:ready']);
    expect(states(at('US', 'USD'))).toEqual(['B:ready', 'C:ready', 'A:ready']);
  });

  it('PHP is supported; staff check its bank fields first', () => {
    expect(planMethods(at('PH', 'PHP')).unsupportedCurrency).toBeNull();
    expect(states(at('PH', 'PHP'))[0]).toBe('B:check');
    expect(states(at('PH', 'PHP'), true)[0]).toBe('B:ready');
  });

  it('a currency outside its own country is checked, never hidden', () => {
    expect(states(at('PH', 'USD'))[0]).toBe('B:check');
    expect(states(at('CN', 'CNY'))[0]).toBe('B:check');
  });

  it('keeps a currency we cannot send visible next to the fallbacks', () => {
    const p = planMethods(at('VE', 'VES'));
    expect(p.unsupportedCurrency).toBe('VES');
    expect(p.methods.map((m) => m.route)).not.toContain('B');
    expect(p.methods.map((m) => m.route)).toContain('A');
  });

  it('offers the conversion for currencies without an ECB reference rate', () => {
    for (const [country, cur] of [
      ['AE', 'AED'],
      ['QA', 'QAR'],
      ['KE', 'KES'],
    ]) {
      const p = planMethods(at(country, cur), true);
      expect(p.unsupportedCurrency).toBeNull();
      expect(p.methods[0]).toEqual({ route: 'B', state: 'ready' });
    }
  });

  it('offers nothing for a bank country under review', () => {
    for (const c of PAYOUT_REVIEW_COUNTRIES)
      for (const cur of ['EUR', 'USD'])
        expect(planMethods(at(c, cur), true)).toEqual({
          restricted: true,
          unsupportedCurrency: null,
          methods: [],
        });
  });

  it('every covered currency has a method in its own country', () => {
    for (const cur of PAYOUT_CURRENCIES) {
      if (cur === 'EUR') continue;
      const p = INTAKE_PROFILES[cur];
      const plan = planMethods(at(p?.bankCountry ?? 'AU', cur));
      if (managedCurrency(cur)) expect(plan.methods[0]?.route, cur).toBe('B');
      else expect(plan.methods.at(-1)?.route, cur).toBe('A');
    }
  });
});

describe('bank fields per method (spec v1.5, screen 3a)', () => {
  const keys = (route: 'A' | 'B' | 'C', d: Destination) =>
    releaseFields(route, d).map((f) => f.key + (f.required ? '' : '?'));

  it('SEPA asks for the IBAN only', () => {
    expect(keys('A', at('IN', 'INR'))).toEqual(['account']);
  });

  it('managed conversion asks for the currency’s own fields', () => {
    expect(keys('B', at('IN', 'INR'))).toEqual([
      'account',
      'routing',
      'accountType',
    ]);
    expect(keys('B', at('US', 'USD'))).toEqual([
      'account',
      'routing',
      'postalCode',
    ]);
    expect(keys('B', at('AU', 'AUD'))).toEqual([
      'account',
      'routing',
      'region',
      'postalCode',
    ]);
    expect(keys('B', at('BR', 'BRL'))).toEqual([
      'account',
      'bic',
      'taxId',
      'phone',
    ]);
    expect(keys('B', at('MX', 'MXN'))).toEqual([
      'account',
      'routing?',
      'bic?',
      'postalCode',
    ]);
  });

  it('SWIFT never asks for a local code or the account type', () => {
    for (const cur of PAYOUT_CURRENCIES) {
      const country = INTAKE_PROFILES[cur]?.bankCountry ?? 'AU';
      const k = keys('C', at(country, cur)).join();
      expect(k, cur).not.toMatch(/routing|accountType|taxId|phone/);
    }
    expect(keys('C', at('US', 'USD'))).toEqual([
      'account',
      'bic',
      'bankStreet',
      'bankCity',
      'bankPostalCode',
      'bankRegion',
    ]);
    expect(keys('C', at('AE', 'AED'))).toContain('bankPostalCode?');
  });

  it('shows clients no internal notes in the hints', () => {
    for (const [cur, p] of Object.entries(INTAKE_PROFILES))
      for (const f of releaseFields('B', at(p.bankCountry, cur)))
        expect(f.hint ?? '', cur).not.toMatch(/confirm|infer|export|MOD 97/i);
  });
});

describe('validation per method', () => {
  it('SEPA: a valid IBAN from a SEPA country, whatever was chosen before', () => {
    const ok = check('A', at('IN', 'INR'), {
      account: 'de89370400440532013000',
      routing: 'HDFC0001234',
    });
    expect(ok.account).toEqual({
      ...holder,
      country: 'DE',
      currency: 'EUR',
      iban: 'DE89 3704 0044 0532 0130 00',
      bic: null,
      accountNumber: 'DE89 3704 0044 0532 0130 00',
      routingLabel: null,
      routingValue: null,
    });
    expect(
      check('A', at('DE', 'EUR'), { account: 'DE89370400440532013001' }).errors
        .account
    ).toBe('Enter a valid IBAN');
    expect(
      check('A', at('DE', 'EUR'), { account: 'BR1800360305000010009795493C1' })
        .errors.account
    ).toMatch(/SEPA country/);
  });

  it('managed INR: account, IFSC and account type', () => {
    const d = at('IN', 'INR');
    expect(check('B', d, {}).errors).toEqual({
      account: 'Enter a valid account number',
      routing: 'Enter a valid IFSC',
      accountType: 'Choose one',
    });
    const r = check('B', d, {
      account: '5010 0123 456789',
      routing: 'hdfc0001234',
      accountType: 'Resident',
      bankStreet: 'left over from SWIFT',
    });
    expect(r.account).toMatchObject({
      accountNumber: '50100123456789',
      iban: null,
      routingLabel: 'IFSC',
      routingValue: 'HDFC0001234',
      accountType: 'Resident',
      bic: null,
    });
    expect(r.account).not.toHaveProperty('bankAddress');
  });

  it('managed USD: ACH checksum and the home postal code', () => {
    const d = at('US', 'USD');
    const base = { account: '123456789', postalCode: '10001' };
    expect(check('B', d, { ...base, routing: '021000022' }).ok).toBe(false);
    expect(
      check('B', d, { ...base, routing: '021000021' }).account
    ).toMatchObject({ postalCode: '10001', routingValue: '021000021' });
    expect(
      check('B', d, { account: '123456789', routing: '021000021' }).errors
    ).toEqual({ postalCode: 'Enter a valid postal code' });
  });

  it('MXN needs the bank code or the BIC, one is enough', () => {
    const d = at('MX', 'MXN');
    const base = { account: '032180000118359719', postalCode: '01000' };
    expect(check('B', d, base).errors.bic).toMatch(/or the SWIFT\/BIC/);
    expect(check('B', d, { ...base, bic: 'BCMRMXMM' }).ok).toBe(true);
    expect(check('B', d, { ...base, routing: '40012' }).ok).toBe(true);
  });

  it('BRL and BDT check the tax ID and the phone number', () => {
    const brl = {
      account: 'BR1800360305000010009795493C1',
      bic: 'BOFAUS3NXXX',
      taxId: '123.456.789-09',
      phone: '+55 11 91234 5678',
    };
    expect(check('B', at('BR', 'BRL'), brl).account).toMatchObject({
      taxId: '12345678909',
      phone: '+5511912345678',
    });
    expect(
      check('B', at('BR', 'BRL'), { ...brl, taxId: '123' }).errors.taxId
    ).toBe('Enter a valid CPF');
    expect(
      check('B', at('BR', 'BRL'), { ...brl, phone: '11912345678' }).errors.phone
    ).toBe('Enter a valid mobile number');
  });

  it('SWIFT: BIC, bank address and the confirmation', () => {
    const d = at('IN', 'INR');
    const base = {
      account: '50100123456789',
      bic: 'HDFCINBB',
      bankStreet: '12 Example Road',
      bankCity: 'Chennai',
      bankPostalCode: '600001',
      routing: 'HDFC0001234',
    };
    expect(check('C', d, base).errors).toEqual({
      eurConfirmed: 'Confirm that this account can receive euros',
    });
    expect(check('C', d, { ...base, eurConfirmed: true }).account).toEqual({
      ...holder,
      country: 'IN',
      currency: 'INR',
      iban: null,
      bic: 'HDFCINBB',
      accountNumber: '50100123456789',
      routingLabel: null,
      routingValue: null,
      bankAddress: {
        street: '12 Example Road',
        city: 'Chennai',
        postalCode: '600001',
        region: null,
      },
    });
  });

  it('never accepts an account number as the bank’s name', () => {
    for (const bank of ['50100123456789', 'DE89370400440532013000', ' '])
      expect(
        check('A', at('DE', 'EUR'), { bank, account: 'DE89370400440532013000' })
          .errors.bank
      ).toBeDefined();
  });
});

describe('prefill', () => {
  const saved = check('B', at('IN', 'INR'), {
    account: '50100123456789',
    routing: 'HDFC0001234',
    accountType: 'Resident',
  }).account;

  it('fills only what fits the method and the bank country', () => {
    expect(prefillFor('B', at('IN', 'INR'), saved)).toMatchObject({
      account: '50100123456789',
      routing: 'HDFC0001234',
      accountType: 'Resident',
    });
    // The Indian account is no euro account: an empty SEPA form.
    expect(prefillFor('A', at('IN', 'INR'), saved)).toEqual({
      accountHolder: 'Mei Tanaka',
      bank: '',
    });
    const swift = prefillFor('C', at('IN', 'INR'), saved);
    expect(swift).toMatchObject({ account: '50100123456789', bankStreet: '' });
    expect(swift).not.toHaveProperty('routing');
    expect(
      prefillFor('B', at('US', 'USD'), saved, { postalCode: '1' })
    ).toEqual({ accountHolder: 'Mei Tanaka', bank: '', postalCode: '1' });
  });

  it('last four characters and currency names', () => {
    expect(lastFour(saved)).toBe('6789');
    expect(lastFour(null)).toBeNull();
    expect(currencyName('INR')).toBe('Indian rupees');
  });
});

describe('estimate (spec v1.5, acceptance figures)', () => {
  const now = new Date('2026-12-02T08:00:00Z');
  const ref = { rate: 99, date: '2026-12-01' };

  it('applies the tier in the rate and rounds the payout only', () => {
    const q = buildQuote(3835.62, 'INR', ref, now)!;
    expect(q).toMatchObject({
      tier: 0.015,
      costEur: 57.53,
      estimate: 374030.48,
      referenceRate: 99,
      rateDate: '2026-12-01',
    });
    expect(q.clientRate).toBeCloseTo(97.515, 10);
  });

  it('uses the full amount for the tier and the currency’s decimals', () => {
    expect(buildQuote(14999.99, 'INR', ref, now)?.tier).toBe(0.015);
    expect(buildQuote(15000, 'INR', ref, now)?.tier).toBe(0.01);
    expect(buildQuote(25000.01, 'INR', ref, now)?.tier).toBe(0.007);
    const jpy = buildQuote(3835.62, 'JPY', { ...ref, rate: 162.37 }, now)!;
    expect(Number.isInteger(jpy.estimate)).toBe(true);
  });

  it('keeps the agreed cost and shows no estimate without a current rate', () => {
    for (const r of [
      null,
      { rate: 99, date: '2026-11-20' },
      { rate: 0, date: '2026-12-01' },
      { rate: NaN, date: '2026-12-01' },
    ])
      expect(buildQuote(3835.62, 'QAR', r, now)).toMatchObject({
        tier: 0.015,
        costEur: 57.53,
        amountEur: 3835.62,
        currency: 'QAR',
        source: null,
        rateDate: null,
        referenceRate: null,
        clientRate: null,
        estimate: null,
      });
    expect(buildQuote(0, 'QAR', null, now)).toBeNull();
  });

  it('has no expiry; only another cost needs a new review', () => {
    const q = buildQuote(3835.62, 'INR', ref, now)!;
    expect(q).not.toHaveProperty('expiresAt');
    const rate = buildQuote(3835.62, 'INR', { ...ref, rate: 98.9 }, now)!;
    expect(termsDiffer(q, rate)).toBe(false);
    expect(illustrationDiffers(q, rate)).toBe(true);
    const none = buildQuote(3835.62, 'INR', null, now)!;
    expect(termsDiffer(q, none)).toBe(false);
    expect(illustrationDiffers(q, none)).toBe(true);
    expect(illustrationDiffers(q, { ...q, quotedAt: 'later' })).toBe(false);
    for (const x of [{ tier: 0.01 }, { costEur: 1 }, { amountEur: 1 }])
      expect(termsDiffer(q, { ...q, ...x })).toBe(true);
    expect(termsDiffer(q, { ...q, currency: 'USD' })).toBe(true);
  });
});

describe('GPR app copies', () => {
  it.each(['release-methods.ts', 'bank-validation.ts', 'currency-routing.ts'])(
    'apps/gpr keeps a verbatim copy of %s',
    (file) => {
      const here = fs.readFileSync(path.join(__dirname, file), 'utf8');
      const copy = fs
        .readFileSync(
          path.join(
            __dirname,
            '../../../../../apps/gpr/components/account/payout',
            file
          ),
          'utf8'
        )
        .split('\n')
        .slice(2)
        .join('\n');
      expect(copy).toBe(here);
    }
  );
});
