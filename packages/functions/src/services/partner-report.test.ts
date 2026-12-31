import { describe, expect, it } from 'vitest';
import type { PartnerTermsRow } from '../drizzle/schema/partners';
import {
  buildPartnerReport,
  currentQuarter,
  netCents,
  parseQuarter,
  termsOn,
  termsView,
  type ClaimFact,
  type ContactFact,
} from './partner-report';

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
const claim = (o: Partial<ClaimFact>): ClaimFact => ({
  person: 'p1',
  partner: 'creet',
  placement: 'creet',
  orderedOn: '2026-11-03',
  open: false,
  onHold: false,
  websiteOnly: false,
  releases: [],
  ...o,
});
const build = (
  contacts: ContactFact[],
  claims: ClaimFact[] = [],
  all: PartnerTermsRow[] = []
) => {
  const rows = buildPartnerReport({
    range,
    partners: [
      { id: 'creet', label: 'Creet', terms: 'paid' },
      { id: 'phoebe', label: 'Phoebe', terms: 'paid' },
      { id: 'iamexpat', label: 'IamExpat', terms: 'track' },
    ],
    terms: all,
    contacts,
    claims,
  });
  return Object.fromEntries(rows.map((r) => [r.partner, r]));
};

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
