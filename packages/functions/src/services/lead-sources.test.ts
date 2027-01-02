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
  });

  it('keeps every time within the 90 days before the receipt', () => {
    const now = new Date('2027-01-05T00:00:00Z');
    const at = (value: string) => firstVisitOf({ at: value }, now)?.firstSeenAt;
    const oldest = new Date('2026-10-07T00:00:00Z');
    expect(at('2026-12-01T00:00:00Z')).toEqual(
      new Date('2026-12-01T00:00:00Z')
    );
    expect(at('2031-01-01T00:00:00Z')).toEqual(now);
    expect(at('1970-01-01T00:00:00Z')).toEqual(oldest);
    expect(at('-200000-01-01T00:00:00.000Z')).toEqual(oldest);
    expect(at('+275000-01-01T00:00:00.000Z')).toEqual(now);
    expect(at('yesterday')).toBeUndefined();
  });

  it.each([
    '/claims/0b7c1f0e-1111-4222-8333-444455556666',
    '/claims/new',
    '/account/sign/4711',
    '/auth/magic-link?token=secret',
    '/check/3-step/4711',
    '/stored/eyJhbGciOiJIUzI1NiJ9',
    '/john-smith',
  ])('%s: no landing page, last page, entry or placement', (path) => {
    const at = '2027-01-04T10:00:00.000Z';
    const visit = firstVisitOf(
      { touches: [{ at, landingPage: path, referrer: 'google.com' }] },
      new Date('2027-01-05T00:00:00Z')
    );
    expect(visit).toMatchObject({ landingPage: null, referrer: 'google.com' });
    expect(
      claimStartField.parse({
        at,
        placement: path + '#fees',
        lastContentPage: path,
      })
    ).toBeNull();
  });

  it('keeps public pages, short links and block names', () => {
    const at = '2027-01-04T10:00:00.000Z';
    const visit = (o: object) =>
      firstVisitOf({ at, ...o }, new Date('2027-01-05T00:00:00Z'));
    expect(visit({ landingPage: '/check/3-step' })?.landingPage).toBe(
      '/check/3-step'
    );
    expect(visit({ entryPath: '/Simple_Germany' })?.entryPath).toBe(
      '/Simple_Germany'
    );
    expect(visit({ entryPath: '/claims/4711' })?.entryPath).toBeNull();
    for (const placement of ['faq-opening', '/pricing#fees', '/#top'])
      expect(claimStartField.parse({ placement })?.placement).toBe(placement);
    expect(
      claimStartField.parse({ lastContentPage: '/check/3-step' })
    ).toBeNull();
  });
});
