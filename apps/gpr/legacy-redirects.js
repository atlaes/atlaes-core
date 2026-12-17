/**
 * Redirects of the old Wix site (URL_Redirects_Export_English, Johannes
 * 16 Dec 2026), kept so every old link still lands. Used by next.config.js
 * (`redirects()`) and middleware.ts (partner entry routes).
 *
 * WIX_REDIRECTS: plain 301s. Where the Wix target is a blog post that the
 * new site does not have (no CMS post, no article), the target is the live
 * guide Wix itself used for the same topic (`HOW_TO`); `wixTarget` keeps
 * the original for the record.
 *
 * PARTNER_ENTRY_ROUTES: partner links. Served by middleware.ts, which adds
 * the Wix utm values and the path the visitor came in on (the `gpr_entry`
 * URL parameter, read by lib/attribution.ts; no cookie, as it would be set
 * before consent), so the partner is
 * credited by route as well as by utm values. /Simple_Germany keeps its
 * capital letters (Wix matched it case-sensitively); any case is accepted.
 */

const HOW_TO = '/post/how-to-get-a-german-pension-refund';

/** @type {Array<{ source: string, destination: string, wixTarget?: string }>} */
const WIX_REDIRECTS = [
  { source: '/blank', destination: HOW_TO },
  ...[
    '5-easy-steps-how-you-get-your-pension-contributions-refunded-after-leaving-germany',
    '5-easy-steps-to-get-your-pension-refund',
    '5-steps-pension-refund-germany',
    '5-years-pension-refund',
    '5plus-years-pension-refund',
    'contracting-states-and-mutual-social-security-agreements',
    'deutsche-rentenversicherung-german-pension-refund-5-years',
    'deutsche-rentenversicherung-refund-after-5-years-of-contributions',
    'does-your-nationality-matter-for-a-refund',
    'expat-pension-refund-germany-after-5-years',
    'expat-refund-germany-all-nationalities',
    'nationalities',
    'passport',
    'refund-for-europeans',
  ].map((slug) => ({
    source: `/blog-1/${slug}`,
    destination: HOW_TO,
    wixTarget: `/post/${slug}`,
  })),
  {
    source: '/bosnia-herzogowin',
    destination: '/former-yugoslavia#bosnia-herzegovina',
    wixTarget: '/bosnia-herzegovina',
  },
  { source: '/contact', destination: '/contact-us', wixTarget: '/pricing' },
  {
    source: '/contracting-states-and-mutual-social-secu...',
    destination: HOW_TO,
    wixTarget: '/post/nationalities',
  },
  { source: '/eligibility', destination: '/download' },
  { source: '/home', destination: '/' },
  { source: '/phoebe-landing-page', destination: '/phoebe' },
  { source: '/post/5-steps-pension-refund-germany', destination: HOW_TO },
  { source: '/post/nationalities', destination: HOW_TO },
  { source: '/search-results', destination: '/', wixTarget: '/search' },
];

/** Partner entry route → the page and utm values Wix sent it to. */
const PARTNER_ENTRY_ROUTES = {
  '/expats': {
    pathname: '/refund-calculator',
    query: {
      utm_campaign: 'expats',
      utm_medium: 'partner',
      utm_source: 'berlinexpats',
    },
  },
  '/globepravasi': {
    pathname: '/',
    query: {
      utm_campaign: 'Globe Pravasi',
      utm_id: 'Pravasi',
      utm_medium: 'cpc',
      utm_source: 'Globe Pravasi',
    },
  },
  '/mlg': { pathname: '/', query: { utm_source: 'mlg', utm_medium: 'blog' } },
  '/phoebe-ig': {
    pathname: '/phoebe',
    query: { utm_medium: 'instagram', utm_source: 'phoebe' },
  },
  '/phoebe-yt': {
    pathname: '/phoebe',
    query: { utm_medium: 'youtube', utm_source: 'phoebe' },
  },
  '/Simple_Germany': {
    pathname: '/',
    query: {
      utm_campaign: 'Simple_Germany',
      utm_medium: 'cpc',
      utm_source: 'SimpleGermany',
    },
  },
  '/simple_germany_blog': {
    pathname: '/',
    query: {
      utm_campaign: 'affiliates',
      utm_medium: 'blog',
      utm_source: 'simple_germany',
    },
  },
  '/simple_germany_youtube': {
    pathname: '/',
    query: {
      utm_campaign: 'affiliates',
      utm_medium: 'youtube',
      utm_source: 'simple_germany',
    },
  },
  '/vg': { pathname: '/', query: { utm_source: 'vg', utm_medium: 'youtube' } },
};

/** The partner entry route for a path (exact case first), or null. */
function partnerEntryRoute(pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (PARTNER_ENTRY_ROUTES[path])
    return { path, ...PARTNER_ENTRY_ROUTES[path] };
  const lower = path.toLowerCase();
  const key = Object.keys(PARTNER_ENTRY_ROUTES).find(
    (k) => k.toLowerCase() === lower
  );
  return key ? { path: key, ...PARTNER_ENTRY_ROUTES[key] } : null;
}

/** URL parameter that carries the entry route to lib/attribution.ts. */
const ENTRY_PARAM = 'gpr_entry';

module.exports = {
  WIX_REDIRECTS,
  PARTNER_ENTRY_ROUTES,
  partnerEntryRoute,
  ENTRY_PARAM,
};
