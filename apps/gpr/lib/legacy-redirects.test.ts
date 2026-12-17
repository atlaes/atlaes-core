import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

// Every old Wix URL (URL_Redirects_Export_English, Johannes 16 Dec 2026)
// still lands somewhere: a next.config.js redirect or a partner entry
// route served by middleware.ts.
const require = createRequire(import.meta.url);
const nextConfig = require('../next.config.js');
const {
  partnerEntryRoute,
  PARTNER_ENTRY_ROUTES,
} = require('../legacy-redirects.js');

const WIX_EXPORT = [
  '/blank',
  '/blog-1/5-easy-steps-how-you-get-your-pension-contributions-refunded-after-leaving-germany',
  '/blog-1/5-easy-steps-to-get-your-pension-refund',
  '/blog-1/5-steps-pension-refund-germany',
  '/blog-1/5-years-pension-refund',
  '/blog-1/5plus-years-pension-refund',
  '/blog-1/contracting-states-and-mutual-social-security-agreements',
  '/blog-1/deutsche-rentenversicherung-german-pension-refund-5-years',
  '/blog-1/deutsche-rentenversicherung-refund-after-5-years-of-contributions',
  '/blog-1/does-your-nationality-matter-for-a-refund',
  '/blog-1/expat-pension-refund-germany-after-5-years',
  '/blog-1/expat-refund-germany-all-nationalities',
  '/blog-1/nationalities',
  '/blog-1/passport',
  '/blog-1/refund-for-europeans',
  '/bosnia-herzegovina',
  '/bosnia-herzogowin',
  '/contact',
  '/contracting-states-and-mutual-social-secu...',
  '/eligibility',
  '/expats',
  '/globepravasi',
  '/home',
  '/kosovo',
  '/mlg',
  '/montenegro',
  '/phoebe-ig',
  '/phoebe-landing-page',
  '/phoebe-yt',
  '/post/5-steps-pension-refund-germany',
  '/post/nationalities',
  '/search-results',
  '/serbia',
  '/Simple_Germany',
  '/simple_germany_blog',
  '/simple_germany_youtube',
  '/vg',
];

describe('old Wix redirects', () => {
  it('covers all 37 rows of the export', async () => {
    const redirects: Array<{ source: string; destination: string }> =
      await nextConfig.redirects();
    const sources = new Set(redirects.map((r) => r.source));
    expect(WIX_EXPORT).toHaveLength(37);
    const missing = WIX_EXPORT.filter(
      (p) => !sources.has(p) && !partnerEntryRoute(p)
    );
    expect(missing).toEqual([]);
    // A partner route must not also be a config redirect (those run first).
    Object.keys(PARTNER_ENTRY_ROUTES).forEach((p) =>
      expect(sources.has(p)).toBe(false)
    );
  });

  it('sends partner routes to the Wix page and utm values', () => {
    expect(partnerEntryRoute('/Simple_Germany')).toMatchObject({
      path: '/Simple_Germany',
      pathname: '/',
      query: { utm_source: 'SimpleGermany', utm_medium: 'cpc' },
    });
    expect(partnerEntryRoute('/simple_germany/')).toMatchObject({
      path: '/Simple_Germany',
    });
    expect(partnerEntryRoute('/expats')).toMatchObject({
      pathname: '/refund-calculator',
      query: { utm_source: 'berlinexpats' },
    });
    expect(partnerEntryRoute('/creet')).toBeNull();
  });
});
