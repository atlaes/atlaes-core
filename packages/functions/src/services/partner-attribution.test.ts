import { describe, expect, it } from 'vitest';
import {
  knownPartnerId,
  matchTouch,
  normaliseHost,
  normaliseKey,
  resolveAttribution,
  touchesOf,
} from './partner-attribution';

// Pure: the legacy source map (gpr-legacy-source-map-2026-12-16.csv) and
// the Wix redirect export, as rules.
//   pnpm vitest run src/services/partner-attribution.test.ts

describe('normalising', () => {
  it('decodes, lowercases, cuts at a stray ? and drops _ and spaces', () => {
    expect(normaliseKey('Globe%20Pravasi')).toBe('globepravasi');
    expect(normaliseKey(' Simple_Germany ')).toBe('simplegermany');
    expect(normaliseKey('allaboutberlin?utm_source=email_reminder')).toBe(
      'allaboutberlin'
    );
    expect(normaliseKey('settle in berlin')).toBe('settleinberlin');
  });

  it('reduces a referrer to its hostname', () => {
    expect(normaliseHost('https://www.AllAboutBerlin.com/guides/x?a=1')).toBe(
      'allaboutberlin.com'
    );
    expect(normaliseHost('iamexpat.de.')).toBe('iamexpat.de');
    expect(normaliseHost('')).toBe('');
  });

  it('maps the old Settle In Berlin page id', () => {
    expect(knownPartnerId('refundsib')).toBe('settleinberlin');
    expect(knownPartnerId('CREET')).toBe('creet');
    expect(knownPartnerId('google')).toBeNull();
  });
});

describe('one visit', () => {
  it.each([
    ['/Simple_Germany', 'simplegermany', 'simplegermany-cpc'],
    ['/simple_germany', 'simplegermany', 'simplegermany-cpc'],
    ['/simple_germany_blog', 'simplegermany', 'simplegermany-blog'],
    ['/simple_germany_youtube', 'simplegermany', 'simplegermany-youtube'],
    ['/globepravasi', 'globepravasi', 'globepravasi'],
    ['/vg', 'vanakkamgermany', 'vg-youtube'],
    ['/mlg', 'mylifeingermany', 'mlg-blog'],
    ['/phoebe-ig', 'phoebe', 'phoebe-instagram'],
    ['/phoebe-yt', 'phoebe', 'phoebe-youtube'],
    ['/expats', 'expatsnetwork', 'berlinexpats'],
  ])('entry route %s', (entryPath, partner, placement) => {
    expect(matchTouch({ entryPath })).toMatchObject({
      partner,
      placement,
      matchedBy: 'entry_path',
    });
  });

  it.each([
    // The utm values the Wix redirects append.
    ['SimpleGermany', 'cpc', 'simplegermany', 'simplegermany-cpc'],
    ['simple_germany', 'blog', 'simplegermany', 'simplegermany-blog'],
    ['simple_germany', 'youtube', 'simplegermany', 'simplegermany-youtube'],
    ['Globe Pravasi', 'cpc', 'globepravasi', 'globepravasi'],
    ['vg', 'youtube', 'vanakkamgermany', 'vg-youtube'],
    ['phoebe', 'instagram', 'phoebe', 'phoebe-instagram'],
    ['berlinexpats', 'partner', 'expatsnetwork', 'berlinexpats'],
    ['allaboutberlin?utm_source=email_reminder', '', 'allaboutberlin', 'aab'],
    ['creed', '', 'creet', 'creet'],
    ['settle in berlin', 'CPC-Form', 'settleinberlin', 'settleinberlin'],
    ['png', '', 'philippinenurses', 'png'],
  ])('utm_source %s / %s', (utmSource, utmMedium, partner, placement) => {
    expect(matchTouch({ utmSource, utmMedium })).toMatchObject({
      partner,
      placement,
    });
  });

  it('partner landing pages', () => {
    expect(matchTouch({ landingPage: '/creet' })).toMatchObject({
      partner: 'creet',
      matchedBy: 'landing_page',
    });
    expect(matchTouch({ partner: 'refundsib' })).toMatchObject({
      partner: 'settleinberlin',
    });
  });

  it('referring hosts: untagged partner links go to review', () => {
    expect(
      matchTouch({ referrer: 'https://www.allaboutberlin.com/x' })
    ).toMatchObject({
      partner: 'allaboutberlin',
      placement: 'aab-untagged',
      review: expect.stringContaining('Untagged'),
    });
    expect(matchTouch({ referrer: 'iamexpat.de' })).toMatchObject({
      partner: 'iamexpat',
      review: null,
    });
  });

  it('widget placements', () => {
    expect(matchTouch({ placement: 'aab' })).toMatchObject({
      partner: 'allaboutberlin',
      matchedBy: 'placement',
    });
    expect(matchTouch({ placement: 'refund-calculator' })).toBeNull();
  });

  it('own channels and ads are no partner', () => {
    expect(matchTouch({ utmSource: 'google', utmMedium: 'cpc' })).toBeNull();
    expect(matchTouch({ utmSource: 'chatgpt.com' })).toBeNull();
    expect(matchTouch({ referrer: 'reddit.com' })).toBeNull();
  });

  it('a route beats the utm values on the same visit', () => {
    expect(matchTouch({ entryPath: '/vg', utmSource: 'creet' })).toMatchObject({
      partner: 'vanakkamgermany',
    });
  });
});

describe('first valid introduction', () => {
  it('keeps the partner when a paid ad comes later', () => {
    const r = resolveAttribution([
      { entryPath: '/vg', utmSource: 'vg', utmMedium: 'youtube' },
      { utmSource: 'google', utmMedium: 'cpc' },
    ]);
    expect(r).toMatchObject({
      partner: 'vanakkamgermany',
      placement: 'vg-youtube',
      matchedBy: 'entry_path',
      touchIndex: 0,
      review: [],
    });
  });

  it('credits a partner that came after an organic first visit', () => {
    const r = resolveAttribution([
      { referrer: 'google.com', landingPage: '/' },
      { utmSource: 'allaboutberlin' },
    ]);
    expect(r).toMatchObject({ partner: 'allaboutberlin', touchIndex: 1 });
  });

  it('flags a second partner without changing the credit', () => {
    const r = resolveAttribution([
      { landingPage: '/creet' },
      { utmSource: 'simplegermany' },
    ]);
    expect(r.partner).toBe('creet');
    expect(r.review).toEqual([
      'Also came through simplegermany; credited creet (first introduction)',
    ]);
  });

  it('excludes test traffic', () => {
    const r = resolveAttribution([
      { utmSource: 'test-form' },
      { utmSource: 'creet' },
    ]);
    expect(r).toMatchObject({ partner: null, excluded: 'test' });
  });

  it('ignores referrers from our own sites and notes unknown ones', () => {
    const r = resolveAttribution([
      { referrer: 'https://www.germanypensionrefund.com/creet' },
      { referrer: 'terrayou.com' },
      { utmMedium: 'partner' },
    ]);
    expect(r.partner).toBeNull();
    expect(r.review).toEqual([
      'Unknown referring site: terrayou.com',
      'Partner link or widget without a placement',
    ]);
  });

  it('notes an unconfirmed expats city', () => {
    const r = resolveAttribution([{ utmSource: 'munichexpats' }]);
    expect(r).toMatchObject({
      partner: 'expatsnetwork',
      placement: 'munichexpats',
    });
    expect(r.review[0]).toContain('munichexpats');
  });
});

describe('touchesOf', () => {
  it('reads the list, else the record as one touch', () => {
    expect(touchesOf({ touches: [{ utmSource: 'a' }, null] })).toEqual([
      { utmSource: 'a' },
    ]);
    expect(touchesOf({ utmSource: 'vg' })).toEqual([{ utmSource: 'vg' }]);
    expect(touchesOf(null)).toEqual([]);
  });
});

// A partner widget's button: placement + the embedding page's host.
describe('widget clicks', () => {
  it('credits the widget placement on the partner page', () => {
    const r = resolveAttribution([
      { at: '2026-12-01T10:00:00Z', landingPage: '/get-your-refund' },
      {
        at: '2026-12-05T10:00:00Z',
        landingPage: '/check/3-step',
        via: 'refund-widget',
        placement: 'simplegermany-blog',
        referrer: 'simplegermany.com',
      },
    ]);
    expect(r).toMatchObject({
      partner: 'simplegermany',
      placement: 'simplegermany-blog',
      matchedBy: 'placement',
      touchIndex: 1,
      review: [],
    });
  });

  it('lets a later link or tag take the place of a website alone', () => {
    const site = { referrer: 'expatica.com', landingPage: '/' };
    const later = resolveAttribution([site, { utmSource: 'creet' }]);
    expect(later).toMatchObject({
      partner: 'creet',
      matchedBy: 'utm_source',
      touchIndex: 1,
    });
    expect(later.review).toContain(
      'Also came through expatica; credited creet (link or tag before a website alone)'
    );
    // Not the other way round, and one website does not replace another.
    expect(resolveAttribution([{ utmSource: 'creet' }, site]).partner).toBe(
      'creet'
    );
    expect(
      resolveAttribution([site, { referrer: 'www.iamexpat.de' }]).partner
    ).toBe('expatica');
  });

  it('falls back to the embedding host for a placement it does not know', () => {
    const r = resolveAttribution([
      {
        landingPage: '/check/3-step',
        via: 'refund-widget',
        placement: 'expatica-guide',
        referrer: 'expatica.com',
      },
    ]);
    expect(r.partner).toBe('expatica');
    expect(r.matchedBy).toBe('referrer_domain');
    expect(r.review).toEqual([
      'Widget placement not linked to a partner: expatica-guide',
    ]);
  });

  it('raises nothing for our own pages’ widgets', () => {
    const r = resolveAttribution([
      { landingPage: '/check/3-step', placement: 'refund-calculator' },
    ]);
    expect(r.partner).toBeNull();
    expect(r.review).toEqual([]);
  });
});
