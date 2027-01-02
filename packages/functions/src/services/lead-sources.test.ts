import { describe, expect, it } from 'vitest';
import { claimStartField, firstVisitOf, outcomeOf } from './lead-sources';

const lead = (o: Partial<Parameters<typeof outcomeOf>[0]>) => ({
  type: 'gpr-elig-signup',
  result: null,
  verdict: null,
  blockReason: null,
  canApplyFrom: null,
  ...o,
});

describe('result of the check', () => {
  it.each([
    [{ result: 'PROCEED' }, 'eligible'],
    [{ result: 'PROCEED_FROM_DATE' }, 'waiting'],
    [{ result: 'NOT_NOW', blockReason: 'citizenship' }, 'ineligible'],
    [
      {
        type: 'gpr-elig-review',
        result: 'NOT_NOW',
        blockReason: 'sixty-months',
      },
      'review',
    ],
    // The dates passed, but the calculator found no refundable month.
    [{ type: 'gpr-elig-review', result: 'PROCEED' }, 'review'],
    [
      {
        type: 'gpr-elig-review',
        result: 'NOT_NOW',
        blockReason: 'service-excluded',
      },
      'ineligible',
    ],
    [{ type: 'claim-lead', verdict: 'ok' }, 'eligible'],
    [{ type: 'claim-lead', verdict: 'no' }, 'ineligible'],
    [
      { type: 'claim-lead', verdict: 'warn', canApplyFrom: '2028-01' },
      'waiting',
    ],
    [{ type: 'claim-lead' }, null],
  ])('%o → %s', (row, want) => {
    expect(outcomeOf(lead(row as never))).toBe(want);
  });
});

describe('what the browser sends', () => {
  it('keeps paths and names, drops everything else', () => {
    expect(
      claimStartField.parse({
        at: '2027-01-04T10:00:00.000Z',
        kind: 'button',
        placement: 'india-hero',
        lastContentPage: '/india?email=a@b.test#x',
        salary: 5000,
      })
    ).toEqual({
      at: '2027-01-04T10:00:00.000Z',
      kind: 'button',
      placement: 'india-hero',
      lastContentPage: '/india',
    });
    expect(
      claimStartField.parse({
        kind: 'other',
        placement: 'a@b.test',
        lastContentPage: '/x/a%40b.test',
      })
    ).toBeNull();
    for (const bad of [undefined, null, 'x', 7, []])
      expect(claimStartField.parse(bad)).toBeNull();
  });

  it('reads the first visit, never one without a time', () => {
    const now = new Date('2027-01-05T00:00:00Z');
    expect(
      firstVisitOf(
        {
          touches: [
            {
              at: '2027-01-04T10:00:00.000Z',
              landingPage: '/india?x=1',
              referrer: 'https://www.google.com/search?q=private',
              gclid: 'G1',
            },
            { at: '2027-01-04T11:00:00.000Z', utmSource: 'later' },
          ],
        },
        now
      )
    ).toMatchObject({
      landingPage: '/india',
      referrer: 'google.com',
      paidClick: 'gclid',
      utmSource: null,
    });
    expect(
      firstVisitOf({ touches: [{ utmSource: 'google' }] }, now)
    ).toBeNull();
    expect(firstVisitOf(null, now)).toBeNull();
    // A browser clock that runs ahead.
    expect(
      firstVisitOf({ at: '2031-01-01T00:00:00Z' }, now)?.firstSeenAt
    ).toEqual(now);
  });
});
