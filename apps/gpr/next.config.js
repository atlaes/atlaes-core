const { WIX_REDIRECTS } = require('./legacy-redirects');

/**
 * The signed-in area and the staff view of it: no other site may show these
 * pages in a frame. Not site-wide on purpose: the public check, the
 * calculator and the marketing pages may be embedded by partners.
 * A new page behind the sign-in belongs on this list (next.config.test.ts).
 */
const NO_FRAME_PATHS = ['/account', '/claims', '/dashboard', '/staff-view'];

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // Year of the build, for the footer's copyright line (content/site.ts).
  env: { BUILD_YEAR: String(new Date().getFullYear()) },
  experimental: {
    esmExternals: 'loose',
  },
  // Disable static generation for pages using React Context
  generateBuildId: async () => {
    return 'build-id';
  },
  // Don't fail build on lint errors
  eslint: {
    ignoreDuringBuilds: true,
  },
  // `import text from './x.html?raw'` gives the file's text (the complete
  // guide's article, content/articles/html-raw.d.ts).
  webpack(config) {
    config.module.rules.push({
      resourceQuery: /^\?raw$/,
      type: 'asset/source',
    });
    return config;
  },
  /**
   * NEXT_PUBLIC_NOINDEX=1 (resources/web: staging always, production while
   * the site runs on new.germanypensionrefund.com for testing) keeps every
   * response out of search engines, whatever a page's own metadata says.
   * app/robots.ts disallows crawling under the same flag.
   */
  async headers() {
    const noFrame = NO_FRAME_PATHS.map((path) => ({
      source: `${path}/:path*`,
      headers: [
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        { key: 'X-Frame-Options', value: 'DENY' },
      ],
    }));
    if (process.env.NEXT_PUBLIC_NOINDEX !== '1') return noFrame;
    return [
      ...noFrame,
      {
        source: '/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
    ];
  },
  /**
   * Launch 301 map (item 17). Next.js forwards the query string of the
   * request when the destination has none, so `?via=…`, `utm_*`, `gclid`
   * and `fbclid` survive the redirect. Host-based rules (EN_ONLY on `de.`)
   * live in middleware.ts.
   */
  async redirects() {
    return [
      // The standalone jobs calculator is retired; the refund calculator is
      // the eligibility flow in calculator mode (brief 2026-11-13). Exact
      // path only: /calculator/qualification keeps its own route.
      {
        source: '/calculator',
        destination: '/refund-calculator#calculator',
        permanent: false,
      },
      // Every "Claim Refund" CTA → the intake-flow entry.
      {
        source: '/get-your-refund',
        destination: '/check/3-step',
        permanent: true,
      },
      // The four ex-Yugoslav pages merge into one combined page.
      {
        source: '/bosnia-herzegovina',
        destination: '/former-yugoslavia#bosnia-herzegovina',
        permanent: true,
      },
      {
        source: '/kosovo',
        destination: '/former-yugoslavia#kosovo',
        permanent: true,
      },
      {
        source: '/montenegro',
        destination: '/former-yugoslavia#montenegro',
        permanent: true,
      },
      {
        source: '/serbia',
        destination: '/former-yugoslavia#serbia',
        permanent: true,
      },
      // The public site's misspelled Indonesia address (Johannes, 30 Dec 2026).
      { source: '/indinesia', destination: '/indonesia', permanent: true },
      // The old Wix site's redirects (legacy-redirects.js). Partner entry
      // routes (/Simple_Germany, /vg …) are served by middleware.ts.
      ...WIX_REDIRECTS.map(({ source, destination }) => ({
        source,
        destination,
        permanent: true,
      })),
    ];
  },
};

module.exports = nextConfig;
