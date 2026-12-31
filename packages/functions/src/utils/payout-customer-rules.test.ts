import { describe, expect, it } from 'vitest';
import {
  customerBody,
  customerProblems,
  EMPTY_CUSTOMER,
  emptyTerms,
  figure,
  matchGate,
  personBody,
  searchKey,
  splitName,
  termsBody,
  termsExceptions,
  termsPreview,
  termsProblems,
  termsWarnings,
  type CustomerForm,
  type CustomerMatch,
  type FoundRecords,
  type TermsForm,
} from '../../../../apps/admin/lib/payout-customer-rules';
import { customerSchema, personSchema } from '../services/payout-customers';
import { computeFeeSplit, DEFAULT_FEE_CONFIG } from '../services/drv-pack/fee';
import {
  bookingTerms,
  mandateTermsOf,
  termsExceptions as serverExceptions,
  termsSchema,
} from '../services/payout-customers/terms';

const source = { lineId: '11111111-1111-4111-8111-111111111111' };
const form = (over: Partial<CustomerForm> = {}): CustomerForm => ({
  ...EMPTY_CUSTOMER,
  firstName: ' Test ',
  lastName: 'Person',
  email: 'person@e2e.test',
  line1: '1 Test Street',
  postalCode: '2000',
  city: 'Sydney',
  country: 'Australia',
  billingConfirmed: true,
  submissionUnknown: true,
  citizenship: 'Australia',
  residenceUnknown: true,
  ...over,
});
const match = (over: Partial<CustomerMatch> = {}): CustomerMatch => ({
  claimId: '22222222-2222-4222-8222-222222222222',
  name: 'Test Person',
  email: null,
  status: 'processing',
  payoutOnly: false,
  lawFirmRef: null,
  vsnr: null,
  reasons: ['name'],
  strong: false,
  hold: null,
  payouts: [],
  ...over,
});
const found = (over: Partial<FoundRecords> = {}): FoundRecords => ({
  matches: [],
  oldProcess: [],
  outside: [],
  ...over,
});

describe('the person', () => {
  it('splits the name of the decision', () => {
    expect(splitName('Person, Test Anna')).toEqual({
      firstName: 'Test Anna',
      lastName: 'Person',
    });
    expect(splitName(' Test  Anna Person ')).toEqual({
      firstName: 'Test Anna',
      lastName: 'Person',
    });
    expect(splitName(null)).toEqual({ firstName: '', lastName: '' });
  });

  it('is searched with a body the server accepts, without half an address', () => {
    const body = personBody(form({ email: 'person@', vsnr: ' ' }))!;
    expect(body.email).toBeNull();
    expect(personSchema.strict().safeParse(body).success).toBe(true);
    expect(personBody(form({ lastName: ' ' }))).toBeNull();
    expect(personBody(form({ survivor: true }))).toBeNull();
  });

  it('is searched again after another number, not after another street', () => {
    const key = searchKey(form());
    expect(searchKey(form({ line1: '2 Other Street' }))).toBe(key);
    expect(searchKey(form({ az: '12/27' }))).not.toBe(key);
    expect(searchKey(form({ email: 'other@e2e.test' }))).not.toBe(key);
  });
});

describe('the form', () => {
  it('asks for an answer to each statistics field, "not known" included', () => {
    expect(customerProblems(form())).toEqual([]);
    expect(
      customerProblems(
        form({
          submissionUnknown: false,
          citizenship: '',
          residenceUnknown: false,
        })
      )
    ).toHaveLength(3);
    expect(customerProblems(form({ billingConfirmed: false }))).toHaveLength(1);
  });

  it('builds the body of the server, unknown as null', () => {
    const body = customerBody(
      form({ residence: 'typed before', submissionDate: '2020-01-01' }),
      source,
      found({ matches: [match()] }),
      'another person',
      null
    )!;
    const parsed = customerSchema.parse(body);
    expect(parsed).toMatchObject({
      firstName: 'Test',
      originalSubmissionDate: null,
      residence: null,
      citizenship: 'Australia',
      seen: [match().claimId],
      matchReason: 'another person',
      insured: null,
    });
    expect(
      customerBody(form({ city: '' }), source, found(), '', null)
    ).toBeNull();
  });

  it('offers the existing mandate first', () => {
    expect(matchGate(found(), false)).toBe('free');
    expect(matchGate(found({ matches: [match()] }), false)).toBe('reason');
    const strong = found({ matches: [match(), match({ strong: true })] });
    expect(matchGate(strong, false)).toBe('manager');
    expect(matchGate(strong, true)).toBe('reason');
    expect(
      matchGate(
        found({ outside: [{ reference: 'X', responsible: 'Team' }] }),
        true
      )
    ).toBe('outside');
  });
});

describe('the terms', () => {
  const standard = {
    ratePercent: 9.75,
    capEur: 2500,
    lawFirmFeeEur: 178.5,
    deregistrationEur: 50,
  };
  const terms = (over: Partial<TermsForm> = {}): TermsForm => ({
    ...emptyTerms(standard),
    agreement: 'signed agreement in the folder',
    charged: 'no',
    verified: true,
    ...over,
  });

  it('reads German and English figures', () => {
    expect(figure('9,75')).toBe(9.75);
    expect(figure('2.500')).toBe(2500);
    expect(figure('2,500.00')).toBe(2500);
    expect(figure('1.234,5')).toBe(1234.5);
    expect(figure('0')).toBe(0);
    for (const bad of ['', 'ten', '1.23.4', '-5', '12,34,56'])
      expect(figure(bad)).toBeNull();
  });

  it('are never complete by themselves', () => {
    expect(termsProblems(emptyTerms(standard), standard)).toHaveLength(3);
    expect(termsBody(emptyTerms(standard), standard)).toBeNull();
    expect(termsProblems(terms({ charged: '' }), standard)).toHaveLength(1);
    expect(termsProblems(terms({ verified: false }), standard)).toHaveLength(1);
  });

  it('need the proof of earlier fees and of the EUR 50', () => {
    expect(termsProblems(terms({ charged: 'yes' }), standard)).toHaveLength(2);
    expect(
      termsProblems(
        terms({ charged: 'yes', priorFee: '2600', priorNote: 'invoice 1' }),
        standard
      )
    ).toHaveLength(1);
    expect(
      termsProblems(terms({ deregistration: true }), standard)
    ).toHaveLength(1);
    expect(
      termsProblems(
        terms({
          charged: 'yes',
          priorFee: '100',
          priorNote: 'invoice 1',
          priorDeregistration: true,
          deregistration: true,
          deregistrationEvidence: 'agreed by e-mail',
        }),
        standard
      )
    ).toHaveLength(1);
  });

  it('name the same exceptions as the server and want a reason', () => {
    const cases = [
      terms(),
      terms({ noAgreement: true }),
      terms({ minimumFee: true }),
      terms({ ratePercent: '8' }),
      terms({ capEur: '2.000,00' }),
    ];
    for (const f of cases) {
      const body = termsBody({ ...f, exceptionReason: 'agreed' }, standard)!;
      const server = serverExceptions(mandateTermsOf(termsSchema.parse(body)));
      expect(termsExceptions(f, standard)).toHaveLength(server.length);
      expect(termsProblems(f, standard)).toHaveLength(server.length);
      expect(body.exceptionReason).toBe(server.length ? 'agreed' : null);
    }
  });

  const earlier = (priorFee: string, over: Partial<TermsForm> = {}) =>
    terms({ charged: 'yes', priorFee, priorNote: 'invoice 1', ...over });

  it('show before saving exactly what the server will book', () => {
    const dereg = {
      deregistration: true,
      deregistrationEvidence: 'agreed by e-mail',
    };
    const forms = [
      terms(),
      terms(dereg),
      terms({ ratePercent: '8,5', capEur: '300' }),
      terms({ ratePercent: '0' }),
      terms({ capEur: '0', ...dereg }),
      terms({ capEur: '150' }),
      earlier('300'),
      earlier('300', { priorDeregistration: true }),
      earlier('300', dereg),
      earlier('2400,50'),
      earlier('2.500,00'),
    ];
    for (const f of forms)
      for (const received of [
        0.5, 40, 1830.77, 1830.78, 5000, 25641.03, 90000,
      ]) {
        const body = termsBody({ ...f, exceptionReason: 'agreed' }, standard)!;
        const b = bookingTerms(
          mandateTermsOf(termsSchema.parse(body)),
          DEFAULT_FEE_CONFIG
        );
        const split = computeFeeSplit(
          received,
          { ...DEFAULT_FEE_CONFIG, ...b.config },
          {
            deregistrationSurchargeEur: b.deregistration ? 50 : 0,
            prior: b.prior,
          }
        );
        expect(termsPreview(f, standard, received)).toMatchObject({
          percentageFee: split.percentageFee,
          deregistration: split.deregistrationSurcharge,
          clientReceives: split.clientAmount,
          smallRefund: split.smallRefund,
        });
      }
  });

  it('show the earlier invoice to compare, with and without the EUR 50', () => {
    expect(
      termsPreview(
        earlier('300', { priorDeregistration: true }),
        standard,
        5000
      )
    ).toMatchObject({
      percentageFee: 487.5,
      clientReceives: 4512.5,
      capLeft: 1712.5,
      earlierInvoice: 350,
      earlierRefund: 3076.92,
    });
    expect(termsPreview(earlier('300'), standard, 5000)).toMatchObject({
      earlierInvoice: 300,
    });
    // Nothing is shown for half an answer.
    expect(termsPreview(earlier(''), standard, 5000)).toBeNull();
    expect(termsPreview(terms({ capEur: 'x' }), standard, 5000)).toBeNull();
  });

  it('warn about figures that are more often a slip', () => {
    const first = (f: TermsForm, received = 5000) =>
      termsWarnings(f, standard, received)[0] ?? '';
    expect(termsWarnings(terms(), standard, 5000)).toEqual([]);
    expect(termsWarnings(earlier('300'), standard, 5000)).toEqual([]);
    expect(first(earlier('2550'))).toMatch(/without the EUR 50\.00/);
    expect(first(earlier('9000'))).toMatch(/above the cap/);
    expect(first(earlier('50'))).toMatch(/Was only the deregistration/);
    expect(first(earlier('2500'))).toMatch(/used up the cap/);
    expect(first(terms({ ratePercent: '0,09' }))).toMatch(
      /Enter percent: 9\.75, not 0\.0975/
    );
    expect(first(terms({ ratePercent: '25' }))).toMatch(/above 15%/);
    expect(first(terms({ capEur: '100' }))).toMatch(/not above the law firm/);
    // B2: no fee is not a small refund, and the text says so.
    expect(termsWarnings(terms({ ratePercent: '0' }), standard, 5000)).toEqual([
      expect.stringMatching(/not part of the annual settlement/),
    ]);
    expect(first(terms(), 1000)).toMatch(/small refund, settled/);
  });
});
