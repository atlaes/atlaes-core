import { describe, expect, it } from 'vitest';
import type { PartnerTermsRow } from '../drizzle/schema/partners';
import {
  buildPartnerReport,
  currentQuarter,
  netCents,
  parseQuarter,
  termsView,
  type ClaimFact,
  type ContactFact,
} from './partner-report';
import { termsOn } from './partner-terms';

const range = parseQuarter('2026-Q4')!;
const terms = (o: Partial<PartnerTermsRow>): PartnerTermsRow => ({
  id: 't',
  partner: 'creet',
  placement: null,
  ratePercent: null,
  rateEur: null,
  countedEvent: null,
  startsOn: null,
  note: null,
  backdatedReason: null,
  createdBy: null,
  createdAt: new Date('2026-01-01'),
  withdrawnAt: null,
  withdrawnBy: null,
  withdrawnReason: null,
  ...o,
});
const contact = (o: Partial<ContactFact>): ContactFact => ({
  person: 'p1',
  account: false,
  partner: 'creet',
  placement: 'creet',
  on: '2026-11-02',
  guideOnly: false,
  websiteOnly: false,
  ...o,
});
let n = 0;
// Each a refund of its own, unless a test says otherwise.
const claim = (o: Partial<ClaimFact>): ClaimFact => ({
  person: 'p1',
  refund: `r${n++}`,
  own: true,
  corrected: false,
  introducedOn: null,
  createdOn: '2026-11-02',
  partner: 'creet',
  placement: 'creet',
  orderedOn: '2026-11-03',
  open: false,
  onHold: false,
  websiteOnly: false,
  releases: [],
  ...o,
});
const report = (
  contacts: ContactFact[],
  claims: ClaimFact[] = [],
  all: PartnerTermsRow[] = [],
  when = range
) =>
  buildPartnerReport({
    range: when,
    partners: [
      { id: 'creet', label: 'Creet', terms: 'paid' },
      { id: 'phoebe', label: 'Phoebe', terms: 'paid' },
      { id: 'iamexpat', label: 'IamExpat', terms: 'track' },
    ],
    terms: all,
    contacts,
    claims,
    staffNames: new Map([['m1', 'Test Manager']]),
  });
const build = (...args: Parameters<typeof report>) =>
  Object.fromEntries(report(...args).rows.map((r) => [r.partner, r]));

describe('partner report', () => {
  it('uses Berlin calendar quarters', () => {
    expect(range).toMatchObject({ from: '2026-10-01', to: '2026-12-31' });
    expect(currentQuarter(new Date('2026-12-31T22:59:00Z'))).toBe('2026-Q4');
    expect(currentQuarter(new Date('2026-12-31T23:00:00Z'))).toBe('2027-Q1');
  });

  it('counts a person once, for one partner, in the quarter of the first enquiry', () => {
    const r = build([
      contact({ person: 'a', on: '2026-10-05' }),
      contact({ person: 'a', on: '2026-11-05' }),
      // The account's partner beats the one of an enquiry.
      contact({ person: 'b', partner: 'phoebe', on: '2026-10-01' }),
      contact({ person: 'b', account: true, on: '2026-10-09' }),
      // First enquiry in the quarter before.
      contact({ person: 'c', on: '2026-09-30' }),
      contact({ person: 'c', on: '2026-10-02' }),
    ]);
    expect(r.creet.persons).toBe(2);
    expect(r.phoebe.persons).toBe(0);
  });

  it('does not count a guide alone', () => {
    const r = build([
      contact({ person: 'a', guideOnly: true }),
      contact({ person: 'b', guideOnly: true, on: '2026-09-01' }),
      contact({ person: 'b', on: '2026-10-02' }),
    ]);
    expect(r.creet).toMatchObject({ persons: 1, guideOnly: 1 });
  });

  it('completes a refund with the confirmed receipt only', () => {
    const paid = { feeNetCents: 40966 };
    const r = build(
      [],
      [
        claim({
          releases: [
            {
              ...paid,
              receiptConfirmedOn: '2026-12-31',
              closedUnconfirmedOn: null,
            },
          ],
        }),
        claim({
          releases: [
            {
              ...paid,
              receiptConfirmedOn: null,
              closedUnconfirmedOn: '2026-12-01',
            },
          ],
        }),
        claim({
          releases: [
            {
              ...paid,
              receiptConfirmedOn: '2027-01-01',
              closedUnconfirmedOn: '2026-12-01',
            },
          ],
        }),
      ]
    );
    expect(r.creet).toMatchObject({
      completed: 1,
      closedUnconfirmed: 1,
      feeNetEur: '409.66',
      orders: 3,
    });
  });

  it('leaves a disputed introduction out of what counts', () => {
    const r = build(
      [contact({})],
      [
        claim({
          onHold: true,
          releases: [
            {
              receiptConfirmedOn: '2026-12-01',
              closedUnconfirmedOn: null,
              feeNetCents: 100,
            },
          ],
        }),
      ]
    );
    expect(r.creet).toMatchObject({
      persons: 1,
      personsCounted: 0,
      orders: 1,
      ordersCounted: 0,
      completed: 1,
      completedCounted: 0,
      feeNetEur: '0.00',
      onHold: 1,
    });
  });

  it('counts nothing that is known from the website alone', () => {
    const r = build(
      [
        contact({ person: 'a', websiteOnly: true }),
        contact({ person: 'b', websiteOnly: true, on: '2026-10-01' }),
        contact({ person: 'b' }),
      ],
      [
        claim({
          person: 'a',
          websiteOnly: true,
          releases: [
            {
              receiptConfirmedOn: '2026-12-01',
              closedUnconfirmedOn: null,
              feeNetCents: 100,
            },
          ],
        }),
      ]
    );
    expect(r.creet).toMatchObject({
      persons: 2,
      personsCounted: 1,
      websiteOnly: 1,
      orders: 1,
      ordersCounted: 0,
      completed: 1,
      completedCounted: 0,
      feeNetEur: '0.00',
    });
  });

  it('follows a correction to no partner', () => {
    const r = report(
      [contact({}), contact({ account: true })],
      [claim({ partner: null, placement: null, corrected: true })]
    );
    expect(r.rows[0]).toMatchObject({ persons: 0, personsCounted: 0 });
    expect(r.totals).toMatchObject({ persons: 0, orders: 0 });
    // The same where only the account was corrected.
    expect(
      build([contact({}), contact({ account: true, partner: null })]).creet
        .persons
    ).toBe(0);
  });

  it('moves person and order together to the corrected partner', () => {
    // The account stays with Creet, because of a VBL claim.
    const r = build(
      [contact({}), contact({ account: true })],
      [
        claim({
          partner: 'phoebe',
          placement: null,
          corrected: true,
          introducedOn: '2026-10-20',
        }),
      ]
    );
    expect(r.creet).toMatchObject({ persons: 0, orders: 0 });
    expect(r.phoebe).toMatchObject({ persons: 1, orders: 1 });
  });

  it('shows a person with refunds under two partners at each, once in total', () => {
    const r = report(
      [contact({ account: true })],
      [claim({}), claim({ own: false, partner: 'phoebe', placement: null })]
    );
    expect(r.rows[0]).toMatchObject({ persons: 1, orders: 1 });
    expect(r.rows[1]).toMatchObject({ persons: 1, orders: 1 });
    expect(r.totals).toMatchObject({
      persons: 1,
      personsCounted: 1,
      orders: 2,
    });
    // Two refunds under one partner, at two placements.
    const two = report(
      [contact({ account: true })],
      [claim({}), claim({ own: false, placement: 'creet-blog' })]
    );
    expect(two.rows[0]).toMatchObject({ persons: 1, orders: 2 });
    expect(two.rows[0].placements.map((p) => p.persons)).toEqual([1, 1]);
  });

  it('counts several claims for one refund once', () => {
    const paid = {
      receiptConfirmedOn: '2026-12-01',
      closedUnconfirmedOn: null,
      feeNetCents: 100,
    };
    const claims = [
      claim({ refund: 'own', orderedOn: '2026-10-01', open: true }),
      claim({ refund: 'own', orderedOn: '2026-12-01', releases: [paid] }),
    ];
    expect(build([contact({})], claims).creet).toMatchObject({
      persons: 1,
      orders: 1,
      ordersCounted: 1,
      pending: 0,
      completed: 1,
      feeNetEur: '1.00',
    });
    // Ordered again a quarter later: not a new order.
    expect(
      build([], [{ ...claims[0], orderedOn: '2026-09-30' }, claims[1]]).creet
        .orders
    ).toBe(0);
    // One of them disputed: the refund does not count.
    expect(
      build([contact({})], [{ ...claims[0], onHold: true }, claims[1]]).creet
    ).toMatchObject({
      personsCounted: 0,
      orders: 1,
      ordersCounted: 0,
      completedCounted: 0,
      feeNetEur: '0.00',
      onHold: 1,
    });
  });

  it('shows a quarter with the terms of each part of it', () => {
    const q2 = parseQuarter('2026-Q2')!;
    const first = terms({
      id: 'a',
      rateEur: '75.00',
      countedEvent: 'order',
      startsOn: '2026-01-01',
      createdAt: new Date('2025-12-20'),
    });
    const second = terms({
      id: 'b',
      rateEur: '20.00',
      countedEvent: 'order',
      startsOn: '2026-05-15',
      createdAt: new Date('2026-05-10'),
    });
    const at = (quarter: string, all: PartnerTermsRow[]) =>
      build([], [], all, parseQuarter(quarter)!).creet;
    const r = at('2026-Q2', [first, second]);
    expect(r.termsPeriods.map((p) => [p.from, p.to, p.terms.rateEur])).toEqual([
      [q2.from, '2026-05-14', '75.00'],
      ['2026-05-15', q2.to, '20.00'],
    ]);
    // Agreed ahead of time, so nothing was changed afterwards.
    expect(r.termsChanges).toEqual([]);

    // Entered in August, for a time from 15 May.
    const late = {
      ...second,
      createdAt: new Date('2026-08-03T10:00:00Z'),
      createdBy: 'm1',
      backdatedReason: 'Contract signed late',
    };
    expect(at('2026-Q2', [first, late]).termsChanges).toMatchObject([
      {
        action: 'added',
        at: '2026-08-03T10:00:00.000Z',
        by: 'Test Manager',
        reason: 'Contract signed late',
        terms: { rateEur: '20.00', startsOn: '2026-05-15' },
      },
    ]);
    expect(at('2026-Q1', [first, late]).termsChanges).toEqual([]);
    expect(at('2026-Q4', [first, late]).termsChanges).toEqual([]);

    // Withdrawn later: the quarter goes back, and says so.
    const gone = {
      ...second,
      withdrawnAt: new Date('2026-09-01T10:00:00Z'),
      withdrawnBy: 'm1',
      withdrawnReason: 'Typed wrongly',
    };
    const back = at('2026-Q2', [first, gone]);
    expect(back.termsPeriods).toHaveLength(1);
    expect(back.termsChanges).toMatchObject([
      { action: 'withdrawn', by: 'Test Manager', reason: 'Typed wrongly' },
    ]);
  });

  it('takes VAT out to the cent', () => {
    expect(netCents(48750)).toBe(40966);
    expect(netCents(0)).toBe(0);
  });

  it('says which terms are missing and never fills them in', () => {
    const r = build([contact({})]);
    expect(r.creet.terms).toMatchObject({
      status: 'missing',
      missing: ['terms'],
      ratePercent: null,
      rateEur: null,
      countedEvent: null,
    });
    expect(r.iamexpat.terms.status).toBe('not_paid');
    expect(termsView('paid', terms({ rateEur: '20.00' }))).toMatchObject({
      status: 'missing',
      missing: ['counted_event', 'start_date'],
    });
  });

  it('keeps older versions for their time and prefers the placement', () => {
    const all = [
      terms({ id: 'old', startsOn: '2026-01-01' }),
      terms({ id: 'new', startsOn: '2026-12-01' }),
      terms({ id: 'city', startsOn: '2026-02-01', placement: 'city' }),
      terms({
        id: 'gone',
        startsOn: '2026-12-15',
        withdrawnAt: new Date(),
      }),
    ];
    const on = (day: string, placement: string | null = null) =>
      termsOn(all, 'creet', placement, day)?.id;
    expect(on('2026-11-30')).toBe('old');
    expect(on('2026-12-20')).toBe('new');
    expect(on('2026-12-20', 'city')).toBe('city');
    expect(on('2026-01-15', 'city')).toBe('old');
    expect(on('2025-12-31')).toBeUndefined();
  });
});
