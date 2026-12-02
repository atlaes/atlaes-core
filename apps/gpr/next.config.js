/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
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
    ];
  },
};

module.exports = nextConfig;
