import { describe, expect, it } from 'vitest';
import type { IntroductionFacts } from '../drizzle/schema/partners';
import {
  accountIntroduction,
  claimIntroduction,
  compareIntroductions,
} from './refund-introductions';

const facts = (
  partner: string | null,
  day: string | null,
  origin: IntroductionFacts['origin'] = 'introduction'
): IntroductionFacts => ({
  partner,
  placement: partner && `${partner}-1`,
  introducedAt: day && `${day}T12:00:00.000Z`,
  origin,
  matchedBy: null,
  reference: null,
});
const result = (
  a: IntroductionFacts,
  b: IntroductionFacts,
  ordered: string | null = null
) => compareIntroductions(a, b, ordered).result;

describe('which introduction counts', () => {
  const current = facts('creet', '2026-05-10', 'visit');

  it('keeps the earliest, whatever comes later and however long it takes', () => {
    expect(result(current, facts('afarly', '2027-12-01'))).toBe('later');
    expect(result(current, facts('creet', '2027-12-01'))).toBe('same');
  });

  it('lets an earlier documented introduction take its place', () => {
    const r = compareIntroductions(
      current,
      facts('afarly', '2026-05-09'),
      null
    );
    expect(r.result).toBe('replaced');
    expect(r.next).toMatchObject({ partner: 'afarly', placement: 'afarly-1' });
  });

  it('asks a manager where it cannot know', () => {
    const cases = [
      [current, facts('afarly', '2026-05-10')],
      [current, facts('afarly', '2026-01-01', 'import')],
      [facts('creet', null, 'visit'), facts('afarly', '2026-01-01')],
      [facts('creet', '2026-05-10', 'staff'), facts('afarly', '2026-01-01')],
      [facts(null, null, 'staff'), facts('afarly', '2026-01-01')],
      [current, facts('afarly', '2026-05-09', 'visit')],
    ];
    for (const [a, b] of cases) {
      const r = compareIntroductions(a, b, null);
      expect(r.result).toBe('conflict');
      expect(r.next).toBe(a);
    }
  });

  it('only notes a visit that is not clearly earlier', () => {
    expect(result(current, facts('afarly', '2026-05-10', 'visit'))).toBe(
      'later'
    );
    expect(result(current, facts('afarly', null, 'visit'))).toBe('later');
  });

  it('takes the earlier day of the same partner', () => {
    const r = compareIntroductions(
      current,
      facts('creet', '2026-01-02', 'import'),
      null
    );
    expect(r.result).toBe('earlier_date');
    expect(r.next).toMatchObject({
      placement: 'creet-1',
      origin: 'visit',
      introducedAt: '2026-01-02T12:00:00.000Z',
    });
  });

  it('does not credit an introduction from after an order without a partner', () => {
    const none = facts(null, null, 'visit');
    expect(result(none, facts('creet', '2026-06-01'), '2026-06-01')).toBe(
      'applied'
    );
    expect(result(none, facts('creet', '2026-06-02'), '2026-06-01')).toBe(
      'after_order'
    );
  });

  it('prefers anything documented to the website alone, before the order', () => {
    const site = (p: string, day: string) => ({
      ...facts(p, day, 'visit'),
      matchedBy: 'referrer_domain',
    });
    const old = site('expatica', '2026-01-01');
    const tag = facts('creet', '2026-05-10', 'visit');
    expect(compareIntroductions(old, tag, null)).toEqual({
      result: 'replaced',
      next: tag,
    });
    expect(result(old, tag, '2026-05-09')).toBe('after_order');
    expect(result(tag, old)).toBe('website_only');
    expect(result(old, site('iamexpat', '2026-05-10'))).toBe('later');
  });

  it('compares days in Berlin', () => {
    const late = { ...current, introducedAt: '2026-05-10T22:30:00.000Z' };
    expect(result(late, facts('afarly', '2026-05-11'))).toBe('conflict');
  });
});

describe('claims from before', () => {
  const resolution = {
    partner: 'creet',
    touchIndex: 1,
    matchedBy: 'utm_source',
  };
  const stored = {
    touches: [{ at: '2026-04-01T10:00:00Z' }, { at: '2026-04-02T10:00:00Z' }],
    resolution,
  };
  const claim = {
    id: 'c1',
    partner: 'creet',
    placement: 'creet',
    attribution: null as unknown,
    createdAt: new Date('2026-05-01T00:00:00Z'),
  };
  const account = {
    partner: 'creet',
    placement: 'creet',
    attribution: stored as unknown,
  };

  it('take the day of the credited visit, never later than the claim', () => {
    expect(claimIntroduction(claim, account)).toMatchObject({
      partner: 'creet',
      introducedAt: '2026-04-02T10:00:00.000Z',
      origin: 'visit',
    });
    const ahead = {
      ...stored,
      touches: [{}, { at: '2031-01-01T00:00:00Z' }],
    };
    expect(
      claimIntroduction(claim, { ...account, attribution: ahead }).introducedAt
    ).toBe('2026-05-01T00:00:00.000Z');
  });

  it('take the enquiry when the visit has no time, else no day', () => {
    const flat = { touches: [{}, {}], resolution };
    expect(
      accountIntroduction({
        ...account,
        attribution: { ...flat, recordedAt: '2026-03-03T08:00:00Z' },
      }).introducedAt
    ).toBe('2026-03-03T08:00:00.000Z');
    expect(
      accountIntroduction({ ...account, attribution: flat }).introducedAt
    ).toBeNull();
  });

  it('take a correction only for the claims it was made for', () => {
    const staff = (claimIds?: string[]) => ({
      ...account,
      attribution: {
        ...stored,
        staff: [
          {
            partner: 'creet',
            placement: null,
            introducedOn: '2026-01-01',
            claimIds,
          },
        ],
      },
    });
    expect(claimIntroduction(claim, staff()).origin).toBe('staff');
    expect(claimIntroduction(claim, staff(['c1'])).origin).toBe('staff');
    expect(claimIntroduction(claim, staff(['c2'])).origin).toBe('visit');
  });
});
