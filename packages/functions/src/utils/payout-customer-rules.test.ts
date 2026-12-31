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
  termsProblems,
  type CustomerForm,
  type CustomerMatch,
  type FoundRecords,
  type TermsForm,
} from '../../../../apps/admin/lib/payout-customer-rules';
import { customerSchema, personSchema } from '../services/payout-customers';
import {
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
  const standard = { ratePercent: 9.75, capEur: 2500 };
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
});
