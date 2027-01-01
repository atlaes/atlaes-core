import { describe, expect, it } from 'vitest';
import {
  affiliateTotals,
  eligibilityOf,
  leadPage,
  leadTotal,
  leadsOf,
  matching,
  sourceGroups,
  sourceOf,
  type Contact,
  type Eligibility,
} from './lead-rules';
import { resolvePeriod } from './periods';

let n = 0;
const contact = (over: Partial<Contact> = {}): Contact => {
  n++;
  return {
    id: `c${String(n).padStart(4, '0')}`,
    at: '2026-12-05T10:00:00',
    via: 'review',
    email: `lead${n}@example.com`,
    userId: null,
    name: null,
    source: {},
    eligibility: 'undetermined',
    ...over,
  };
};
const december = resolvePeriod(
  'month',
  '2026-12-29',
  new Date('2026-12-29T14:00:00Z')
);

describe('one lead per person and refund', () => {
  it('keeps the first contact, its source and its eligibility', () => {
    const [lead, ...more] = leadsOf([
      contact({
        email: 'mei@example.com',
        at: '2027-02-01T09:00:00',
        via: 'signup',
        userId: 'u1',
        eligibility: 'now',
        claim: { id: 'claim', survivor: false },
        source: { partner: 'creet' },
      }),
      contact({
        email: 'Mei@Example.com',
        at: '2026-12-05T10:00:00',
        source: { partner: 'simplegermany', placement: 'simplegermany-blog' },
        eligibility: 'later',
      }),
      contact({ email: 'mei@example.com', at: '2027-01-02T10:00:00' }),
    ]);
    expect(more).toEqual([]);
    expect(lead).toMatchObject({
      at: '2026-12-05T10:00:00',
      via: 'review',
      eligibility: 'later',
      claimId: 'claim',
      source: { key: 'partner:simplegermany', detailKey: 'simplegermany-blog' },
    });
  });

  it('joins an old address and a new one through the account', () => {
    expect(
      leadsOf([
        contact({ email: 'old@example.com' }),
        contact({ email: 'new@example.com', userId: 'u2' }),
        contact({ email: 'old@example.com', userId: 'u2' }),
      ])
    ).toHaveLength(1);
  });

  it('counts the refund of a late spouse as a second lead', () => {
    const claim = (id: string, survivor: boolean, at: string) =>
      contact({
        email: 'two@example.com',
        at,
        via: 'signup',
        claim: { id, survivor },
      });
    const found = leadsOf([
      contact({ email: 'two@example.com', at: '2026-11-01T10:00:00' }),
      claim('own', false, '2026-11-02T10:00:00'),
      claim('again', false, '2026-11-20T10:00:00'),
      claim('spouse', true, '2026-12-03T10:00:00'),
    ]);
    expect(found.map((l) => [l.refund, l.claimId, l.at.slice(0, 10)])).toEqual([
      ['survivor', 'spouse', '2026-12-03'],
      ['own', 'own', '2026-11-01'],
    ]);
  });

  it('follows a staff correction of the partner', () => {
    const source = { partner: 'creet', utmSource: 'news' };
    const [a] = leadsOf([
      contact({
        source,
        corrected: { partner: 'phoebe', placement: 'phoebe-youtube' },
      }),
    ]);
    expect(a.source.key).toBe('partner:phoebe');
    const [b] = leadsOf([
      contact({ source, corrected: { partner: null, placement: null } }),
    ]);
    expect(b.source.key).toBe('utm:news');
  });
});

describe('sources', () => {
  it('calls only a tagged ad paid, never a hostname', () => {
    expect(sourceOf({ referrer: 'https://www.google.com/' })).toMatchObject({
      kind: 'other',
      key: 'site:google.com',
    });
    expect(sourceOf({ fbclid: 'x' })).toMatchObject({ kind: 'other' });
    expect(
      sourceOf({
        utmSource: 'google',
        utmMedium: 'cpc',
        utmCampaign: 'refund-de',
        utmTerm: 'rente',
      })
    ).toMatchObject({
      kind: 'paid',
      detailLabel: 'google · refund-de · “rente”',
    });
    expect(sourceOf({ gclid: 'x' }).detailLabel).toBe(
      'google · campaign not recorded · keyword not recorded'
    );
  });

  it.each([
    ['gclid', 'google'],
    ['gbraid', 'google'],
    ['wbraid', 'google'],
    ['msclkid', 'microsoft'],
  ])('a click marked only with %s is a paid one of %s', (mark, platform) => {
    const label = `${platform} · campaign not recorded · keyword not recorded`;
    expect(sourceOf({ [mark]: 'x' })).toMatchObject({
      kind: 'paid',
      detailKey: JSON.stringify([platform, '', '']),
      detailLabel: label,
    });
    expect(sourceOf({ [mark]: 'x', utmMedium: 'social' }).kind).toBe('paid');
    // A partner stays the source, and an empty mark says nothing.
    expect(sourceOf({ [mark]: 'x', partner: 'creet' }).kind).toBe('affiliate');
    expect(sourceOf({ [mark]: ' ' }).kind).toBe('unknown');
  });

  it('keeps unknown sources and does not name our own site', () => {
    expect(sourceOf({}).kind).toBe('unknown');
    expect(sourceOf({ referrer: 'new.germanypensionrefund.com' }).kind).toBe(
      'unknown'
    );
  });

  it('reads the result of the check', () => {
    expect(eligibilityOf({ result: 'PROCEED' })).toBe('now');
    expect(eligibilityOf({ result: 'PROCEED_FROM_DATE' })).toBe('later');
    expect(eligibilityOf({ result: 'NOT_NOW' })).toBe('not_eligible');
    expect(eligibilityOf({ verdict: 'ok' })).toBe('now');
    expect(eligibilityOf({ verdict: 'warn', canApplyFrom: '1 May 2027' })).toBe(
      'later'
    );
    expect(eligibilityOf({ verdict: 'warn' })).toBe('undetermined');
    expect(eligibilityOf({})).toBe('undetermined');
  });
});

/** The handover's example: 41 affiliate leads, 14 of Simple Germany. */
describe('affiliates', () => {
  const make = (
    count: number,
    partner: string,
    placement: string | null,
    eligibility: Eligibility
  ) =>
    Array.from({ length: count }, () =>
      contact({ source: { partner, placement }, eligibility })
    );
  const leads = leadsOf([
    ...make(8, 'simplegermany', 'simplegermany-blog', 'now'),
    ...make(4, 'simplegermany', 'simplegermany-youtube', 'later'),
    ...make(2, 'simplegermany', 'simplegermany-widget', 'later'),
    ...make(17, 'creet', null, 'now'),
    ...make(10, 'allaboutberlin', 'aab', 'later'),
    contact(),
    contact({ at: '2026-11-29T14:59:59' }),
    contact({ at: '2026-11-29T15:00:00' }),
  ]);

  it('adds up to the total, per affiliate and per placement', () => {
    const groups = sourceGroups(leads, december);
    expect(affiliateTotals(groups)).toEqual({
      now: 25,
      later: 16,
      undetermined: 0,
      not_eligible: 0,
      total: 41,
    });
    const simple = groups.find((g) => g.label === 'Simple Germany')!;
    expect(simple.total).toBe(14);
    expect(simple.details.map((d) => [d.key, d.total])).toEqual([
      ['simplegermany-blog', 8],
      ['simplegermany-youtube', 4],
      ['simplegermany-widget', 2],
    ]);
    expect(groups[groups.length - 1]).toMatchObject({
      kind: 'unknown',
      total: 1,
    });
  });

  it('opens exactly the counted leads on every page', () => {
    for (const g of sourceGroups(leads, december)) {
      expect(matching(leads, december, { source: g.key })).toHaveLength(
        g.total
      );
      for (const d of g.details)
        expect(
          matching(leads, december, {
            source: g.key,
            detail: d.key,
            eligibility: 'later',
          })
        ).toHaveLength(d.later);
    }
    const filter = { affiliates: true };
    const one = leadPage(leads, december, filter, 1);
    const two = leadPage(leads, december, filter, 2);
    expect([one.total, one.rows.length, two.rows.length]).toEqual([41, 25, 16]);
    expect(new Set([...one.rows, ...two.rows].map((l) => l.id)).size).toBe(41);
  });

  it('compares through the same local time', () => {
    expect(leadTotal(leads, december)).toMatchObject({
      count: 42,
      previousCount: 1,
    });
  });

  it('says that there are no records rather than zero', () => {
    const november = resolvePeriod(
      'month',
      '2026-11-30',
      new Date('2026-12-29T14:00:00Z')
    );
    expect(leadTotal(leads, november)).toMatchObject({
      count: 2,
      previousCount: null,
      change: { kind: 'unavailable' },
    });
    expect(leadTotal([], december).change).toEqual({ kind: 'unavailable' });
  });
});
