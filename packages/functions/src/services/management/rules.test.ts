import { describe, expect, it } from 'vitest';
import type { ClaimFacts } from '../claims-list/rule';
import {
  bucketOf,
  drvPerformance,
  drvState,
  filingBuckets,
  firstDecision,
  median,
  openSixMonths,
  payoutMetric,
  reportingMonth,
  sectionOf,
  type DrvCase,
} from './rules';

const today = '2026-12-29';

describe('reporting month', () => {
  it('is a month up to this one', () => {
    expect(reportingMonth('2026-12', today)).toBe('2026-12');
    expect(reportingMonth('2025-01', today)).toBe('2025-01');
    for (const wrong of ['2027-01', '2026-13', '2026-1', 'x', '', undefined])
      expect(reportingMonth(wrong, today), String(wrong)).toBeNull();
  });
});

describe('earliest filing months', () => {
  it('three months, the next three together, and later', () => {
    expect(filingBuckets(today).map((b) => [b.key, b.from, b.to])).toEqual([
      ['m0', '2026-12', '2026-12'],
      ['m1', '2027-01', '2027-01'],
      ['m2', '2027-02', '2027-02'],
      ['m3', '2027-03', '2027-03'],
      ['m4', '2027-04', '2027-06'],
      ['later', '2027-07', null],
    ]);
  });

  it('puts every case in one of them: the 184 of the handover', () => {
    const dates = [
      ...Array(18).fill('2027-01-01'),
      ...Array(24).fill('2027-02-28'),
      ...Array(21).fill('2027-03-01'),
      ...Array(20).fill('2027-04-01'),
      ...Array(23).fill('2027-06-30'),
      ...Array(77).fill('2027-07-01'),
      '2029-01-01',
    ];
    const count = (key: string) =>
      dates.filter((d) => bucketOf(d, today) === key).length;
    const counts = filingBuckets(today).map((b) => count(b.key));
    expect(counts).toEqual([0, 18, 24, 21, 43, 78]);
    expect(counts.reduce((a, b) => a + b)).toBe(184);
    expect(bucketOf('2026-12-31', today)).toBe('m0');
  });
});

describe('six months with the pension office', () => {
  const facts = (postedOn: string | null, rejection: object | null = null) =>
    ({ today, postedOn, rejection }) as unknown as ClaimFacts;
  const office = { view: 'office' } as const;

  it('calendar months from the posting, the day itself included', () => {
    expect(openSixMonths(office, facts('2026-06-29'))).toBe(true);
    expect(openSixMonths(office, facts('2026-06-30'))).toBe(false);
    expect(openSixMonths(office, facts(null))).toBe(false);
    expect(openSixMonths({ view: 'payout' }, facts('2026-01-01'))).toBe(false);
  });

  it('not after a rejection, unless it was filed again since', () => {
    const rejection = { state: 'recorded', decisionDate: '2026-05-01' };
    expect(openSixMonths(office, facts('2026-02-01', rejection))).toBe(false);
    expect(openSixMonths(office, facts('2026-06-01', rejection))).toBe(true);
    expect(
      openSixMonths(office, facts('2026-02-01', { state: 'possible' }))
    ).toBe(true);
  });
});

describe('where a payout stands', () => {
  const base = {
    matched: true,
    signed: true,
    caseHeld: false,
    signedOn: today,
    method: 'SEPA' as const,
    transfer: 'not_sent' as const,
    held: null,
    returned: false,
  };
  it('is one place', () => {
    expect(payoutMetric(base)).toBe('awaiting_transfer');
    expect(payoutMetric({ ...base, transfer: 'funding' })).toBe(
      'awaiting_transfer'
    );
    expect(payoutMetric({ ...base, signed: false })).toBe('awaiting_ze');
    expect(payoutMetric({ ...base, signed: false, matched: false })).toBeNull();
    expect(payoutMetric({ ...base, caseHeld: true })).toBe('payout_on_hold');
    expect(payoutMetric({ ...base, held: { reason: null } })).toBe(
      'payout_on_hold'
    );
    // A payment that came back is held as well: it counts once.
    expect(
      payoutMetric({ ...base, held: { reason: null }, returned: true })
    ).toBe('investigations');
    expect(payoutMetric({ ...base, transfer: 'not_received' })).toBe(
      'investigations'
    );
    for (const transfer of ['sent', 'done'] as const)
      expect(payoutMetric({ ...base, transfer, caseHeld: true })).toBeNull();
  });
});

describe('posting to Bescheid', () => {
  let n = 0;
  const c = (
    postedOn: string,
    decisionDate: string | null = null,
    over: Partial<DrvCase> = {}
  ): DrvCase => ({
    claimId: String((n += 1)),
    postedOn,
    decisionDate,
    decided: !!decisionDate,
    ended: null,
    ...over,
  });

  it('takes the middle of the known times', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 100])).toBe(5);
    expect(median([10, 20, 5, 100])).toBe(15);
  });

  it('keeps missing and impossible dates apart from open cases', () => {
    expect(drvState(c('2026-06-01'), today)).toBe('open');
    expect(drvState(c('2026-06-01', '2026-08-01'), today)).toBe('decided');
    expect(drvState(c('2026-06-01', '2026-05-01'), today)).toBe('undated');
    expect(drvState(c('2026-06-01', '2027-05-01'), today)).toBe('undated');
    expect(drvState(c('2026-06-01', null, { decided: true }), today)).toBe(
      'undated'
    );
    expect(drvState(c('2026-06-01', null, { ended: 'withdrawn' }), today)).toBe(
      'withdrawn'
    );
    expect(drvState(c('2026-06-01', null, { ended: 'closed' }), today)).toBe(
      'closed'
    );
  });

  it('takes the first decision, never the date of a later letter', () => {
    const first = (...letters: [string | null, string | null][]) =>
      firstDecision(
        letters.map(([date, receivedOn]) => ({ date, receivedOn })),
        '2026-02-01',
        today
      );
    expect(first()).toBeNull();
    expect(first(['2026-11-20', '2026-11-25'], ['2026-04-10', null])).toBe(
      '2026-04-10'
    );
    // The first letter has no date, or one before the posting.
    expect(
      first([null, '2026-04-01'], ['2026-11-20', '2026-11-25'])
    ).toBeNull();
    expect(
      first(['2026-01-05', '2026-04-01'], ['2026-11-20', '2026-11-25'])
    ).toBe('2026-01-05');
    // The same letter twice: its date is known.
    expect(first([null, '2026-04-12'], ['2026-04-10', '2026-04-12'])).toBe(
      '2026-04-10'
    );
  });

  it('counts a window only for cases that old: 5 of 8, 2 pending', () => {
    const p = drvPerformance(
      [
        // Five in time, the last on day 90.
        ...Array.from({ length: 4 }, () => c('2026-03-01', '2026-04-10')),
        c('2026-03-01', '2026-05-30'),
        // Late by a day, and two old ones without a decision.
        c('2026-03-01', '2026-05-31'),
        c('2026-02-01'),
        c('2026-09-30'),
        // Too recent, one of them decided quickly.
        c('2026-12-01', '2026-12-20'),
        c('2026-10-01'),
        // In no rate.
        c('2026-03-01', null, { decided: true }),
        c('2026-03-01', null, { ended: 'withdrawn' }),
        c('2026-03-01', null, { ended: 'closed' }),
      ],
      '2026-12',
      today
    );
    expect(p.windows[0]).toEqual({ days: 90, within: 5, of: 8, pending: 2 });
    expect(p.windows[1]).toEqual({ days: 180, within: 6, of: 7, pending: 3 });
    expect(p.rows.drv_90).toHaveLength(5);
    expect(p.rows.drv_90_base).toHaveLength(8);
    expect(p.rows.drv_posted).toHaveLength(13);
    expect(p.rows.drv_undated).toHaveLength(1);
    expect(p.rows.drv_withdrawn).toHaveLength(1);
    expect(p.rows.drv_closed).toHaveLength(1);
    // 19, 40 ×4, 90, 91 days.
    expect(p.medianDays).toBe(40);
  });

  it('takes the twelve months that end with the reporting month', () => {
    const p = drvPerformance(
      [c('2025-10-31'), c('2025-11-01'), c('2026-10-31'), c('2026-11-01')],
      '2026-10',
      today
    );
    expect([p.from, p.to]).toEqual(['2025-11', '2026-10']);
    expect(p.rows.drv_posted.map((x) => x.postedOn)).toEqual([
      '2025-11-01',
      '2026-10-31',
    ]);
  });
});

it('knows the section of a figure', () => {
  expect(sectionOf('orders')).toBe('month');
  expect(sectionOf('drv_180_base')).toBe('drv');
  expect(sectionOf('toString')).toBeNull();
});
