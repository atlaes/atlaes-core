import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_QUERY_KEYS,
  attributionToQuery,
  addTouch,
  cookieCopy,
  externalReferrerHost,
  parseAttributionParams,
  touchFor,
  widgetParams,
  type Attribution,
} from './attribution';

describe('attribution helpers', () => {
  it('reads utm_*, gclid, fbclid and via from a query string', () => {
    const a = parseAttributionParams(
      '?utm_source=google&utm_medium=cpc&utm_campaign=in&utm_term=refund&utm_content=a1&utm_id=I1&gclid=G1&gbraid=GB&wbraid=WB&msclkid=M1&fbclid=F1&via=partner&other=x&email=a@b.c'
    );
    expect(a).toEqual({
      utmSource: 'google',
      utmMedium: 'cpc',
      utmCampaign: 'in',
      utmTerm: 'refund',
      utmContent: 'a1',
      utmId: 'I1',
      gclid: 'G1',
      gbraid: 'GB',
      wbraid: 'WB',
      msclkid: 'M1',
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
      'utm_id',
      'gclid',
      'gbraid',
      'wbraid',
      'msclkid',
      'fbclid',
      'via',
    ]);
    expect(attributionToQuery(null).toString()).toBe('');
  });
});

// Partner attribution (Johannes 16 Dec 2026 § 1, § 5 check 4).
describe('touches', () => {
  const host = 'www.germanypensionrefund.com';
  const t0 = new Date('2026-12-01T10:00:00.000Z');
  const t1 = new Date('2026-12-05T10:00:00.000Z');

  it('keeps only the referring hostname', () => {
    expect(
      externalReferrerHost('https://www.allaboutberlin.com/guides/x?id=1', host)
    ).toBe('allaboutberlin.com');
    expect(
      externalReferrerHost('https://de.germanypensionrefund.com/', host)
    ).toBe('');
    expect(externalReferrerHost('not a url', host)).toBe('');
  });

  it('records a partner entry route with its utm values', () => {
    expect(
      touchFor({
        pathname: '/',
        search: '?utm_source=vg&utm_medium=youtube&gclid=G',
        referrer: 'https://www.youtube.com/',
        host,
        entryPath: '/vg',
        now: t0,
      })
    ).toEqual({
      at: t0.toISOString(),
      landingPage: '/',
      utmSource: 'vg',
      utmMedium: 'youtube',
      gclid: 'G',
      referrer: 'youtube.com',
      entryPath: '/vg',
    });
  });

  it('is no touch for internal navigation', () => {
    expect(
      touchFor({
        pathname: '/pricing',
        search: '',
        referrer: 'https://www.germanypensionrefund.com/',
        host,
      })
    ).toBeNull();
  });

  it('fills the Creet defaults on its page without utm_source', () => {
    expect(
      touchFor({
        pathname: '/creet',
        search: '',
        referrer: '',
        host,
        partner: 'creet',
        now: t0,
      })
    ).toMatchObject({
      partner: 'creet',
      utmSource: 'creet',
      utmMedium: 'tool',
      utmCampaign: 'affiliates',
    });
  });

  it('keeps the first touch at the top and adds later arrivals', () => {
    const first = addTouch(
      null,
      touchFor({
        pathname: '/',
        search: '?utm_source=vg',
        referrer: '',
        host,
        entryPath: '/vg',
        now: t0,
      })
    );
    const ad = touchFor({
      pathname: '/',
      search: '?utm_source=google&utm_medium=cpc',
      referrer: '',
      host,
      now: t1,
    });
    const both = addTouch(first, ad);
    expect(both.utmSource).toBe('vg');
    expect(both.entryPath).toBe('/vg');
    expect(both.capturedAt).toBe(t0.toISOString());
    expect(both.touches?.map((t) => t.utmSource)).toEqual(['vg', 'google']);
  });

  it('does not repeat a reload, but adds the page partner tag to it', () => {
    const t = touchFor({
      pathname: '/creet',
      search: '?utm_source=x',
      referrer: '',
      host,
      now: t0,
    });
    const rec = addTouch(null, t);
    expect(addTouch(rec, { ...t!, at: t1.toISOString() }).touches).toHaveLength(
      2
    );
    const again = addTouch(rec, { ...t!, at: '2026-12-01T10:05:00.000Z' });
    expect(again.touches).toHaveLength(1);
    const tagged = addTouch(rec, { ...t!, partner: 'creet' });
    expect(tagged.touches).toHaveLength(1);
    expect(tagged.touches?.[0].partner).toBe('creet');
    expect(tagged.partner).toBe('creet');
  });

  it('upgrades a record stored before touches existed', () => {
    const old: Attribution = {
      utmSource: 'creet',
      partner: 'creet',
      landingPage: '/creet?utm_source=creet',
      capturedAt: t0.toISOString(),
    };
    const next = addTouch(
      old,
      touchFor({
        pathname: '/',
        search: '?utm_source=google',
        referrer: '',
        host,
        now: t1,
      })
    );
    expect(next.touches?.[0]).toMatchObject({
      utmSource: 'creet',
      at: t0.toISOString(),
    });
    expect(next.touches).toHaveLength(2);
  });

  it('caps the list and the cookie copy, keeping first and partner touches', () => {
    let rec = addTouch(null, {
      at: t0.toISOString(),
      landingPage: '/',
      entryPath: '/vg',
    });
    for (let i = 1; i <= 40; i++) {
      rec = addTouch(rec, {
        at: new Date(t0.getTime() + i * 3_600_000).toISOString(),
        landingPage: '/',
        utmSource: 'google',
        utmCampaign: 'c' + 'x'.repeat(200) + i,
      });
    }
    expect(rec.touches).toHaveLength(20);
    expect(rec.touches?.[0].entryPath).toBe('/vg');
    const copy = cookieCopy(rec);
    expect(JSON.stringify(copy).length).toBeLessThanOrEqual(3500);
    expect(copy.touches?.[0].entryPath).toBe('/vg');
  });
});

// A partner widget's button (gpr-refund-widget.html on widgets.atlaes.de).
describe('widget clicks', () => {
  const host = 'www.germanypensionrefund.com';
  const t0 = new Date('2026-12-01T10:00:00.000Z');

  it('reads placement and the embedding host, not the widget host', () => {
    expect(
      widgetParams(
        '?placement=simplegermany-blog&embed_host=WWW.SimpleGermany.com.'
      )
    ).toEqual({
      placement: 'simplegermany-blog',
      embedHost: 'simplegermany.com',
    });
    expect(widgetParams('?embed_host=germanypensionrefund.com')).toEqual({});
    expect(widgetParams('?embed_host=https://evil.example/x')).toEqual({});
    const t = touchFor({
      pathname: '/get-your-refund',
      search:
        '?via=refund-widget&placement=simplegermany-blog&embed_host=simplegermany.com',
      referrer: 'https://widgets.atlaes.de/',
      host,
      now: t0,
    });
    expect(t).toEqual({
      at: t0.toISOString(),
      landingPage: '/get-your-refund',
      via: 'refund-widget',
      referrer: 'simplegermany.com',
      placement: 'simplegermany-blog',
    });
  });

  it('keeps the placement in its touch, not at the top', () => {
    const rec = addTouch(
      null,
      touchFor({
        pathname: '/',
        search: '?placement=aab-guide',
        referrer: '',
        host,
        now: t0,
      })
    );
    expect(rec.placement).toBeUndefined();
    expect(rec.touches?.[0].placement).toBe('aab-guide');
  });
});
