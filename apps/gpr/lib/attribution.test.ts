import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_QUERY_KEYS,
  attributionToQuery,
  parseAttributionParams,
  partnerVisitRecord,
} from './attribution';

describe('attribution helpers', () => {
  it('reads utm_*, gclid, fbclid and via from a query string', () => {
    const a = parseAttributionParams(
      '?utm_source=google&utm_medium=cpc&utm_campaign=in&utm_term=refund&utm_content=a1&gclid=G1&fbclid=F1&via=partner&other=x'
    );
    expect(a).toEqual({
      utmSource: 'google',
      utmMedium: 'cpc',
      utmCampaign: 'in',
      utmTerm: 'refund',
      utmContent: 'a1',
      gclid: 'G1',
      fbclid: 'F1',
      via: 'partner',
    });
  });

  it('ignores empty values and clips long ones', () => {
    const a = parseAttributionParams('utm_source=&gclid=' + 'x'.repeat(300));
    expect(a.utmSource).toBeUndefined();
    expect(a.gclid).toHaveLength(255);
  });

  it('round-trips into the hand-off query keys only', () => {
    const q = attributionToQuery({
      utmSource: 'google',
      via: 'partner',
      referrer: 'https://example.com/',
      landingPage: '/',
      capturedAt: '2026-09-25T00:00:00.000Z',
    });
    expect(q.toString()).toBe('utm_source=google&via=partner');
    expect(ATTRIBUTION_QUERY_KEYS).toEqual([
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'gclid',
      'fbclid',
      'via',
    ]);
    expect(attributionToQuery(null).toString()).toBe('');
  });
});

// GPR_Creet_Page brief 2026-12-02 § 3 and checks 3–4.
describe('partnerVisitRecord', () => {
  const origin = 'https://www.germanypensionrefund.com';
  const now = new Date('2026-12-07T10:00:00.000Z');

  it("keeps the visit's own utm values and tags the partner", () => {
    const r = partnerVisitRecord(
      'creet',
      '/creet',
      '?utm_source=test',
      'https://creet.in/tools',
      origin,
      now
    );
    expect(r).toEqual({
      utmSource: 'test',
      partner: 'creet',
      landingPage: '/creet?utm_source=test',
      referrer: 'https://creet.in/tools',
      capturedAt: '2026-12-07T10:00:00.000Z',
    });
  });

  it('stores the Creet defaults when the visit has no utm_source', () => {
    const r = partnerVisitRecord('creet', '/creet', '', '', origin, now);
    expect(r.partner).toBe('creet');
    expect(r.utmSource).toBe('creet');
    expect(r.utmMedium).toBe('tool');
    expect(r.utmCampaign).toBe('affiliates');
    expect(r.landingPage).toBe('/creet');
    expect(r.referrer).toBeUndefined();
  });

  it('tags other partner pages without inventing utm values', () => {
    const r = partnerVisitRecord(
      'refundsib',
      '/refundsib',
      '',
      origin + '/',
      origin,
      now
    );
    expect(r.partner).toBe('refundsib');
    expect(r.utmSource).toBeUndefined();
    expect(r.referrer).toBeUndefined();
  });
});
