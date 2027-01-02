import {
  ADMIN_HOST,
  API_URL,
  GPR_URL,
  WEBSITE_HOST,
  gprDomain,
} from '../domains';

const production = $app.stage === 'production';

// Production: the ATLAES site (atlaes.de, already live), the Germany
// Pension Refund site and the admin / law-firm portal that runs its
// cases. The CompanyPension (VBL) app deploys on staging only.

export const atlaesWebsite = new sst.aws.StaticSite('AtlaesWebsite', {
  path: 'apps/web',
  build: {
    command: 'pnpm build',
    output: 'dist',
  },
  dev: {
    command: 'pnpm dev',
    title: 'Atlaes Website',
    url: 'http://localhost:5173',
  },
  domain: WEBSITE_HOST,
});

export const vblApp = production
  ? undefined
  : new sst.aws.Nextjs('VBLApp', {
      path: 'apps/vbl',
      environment: {
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_PUBLIC_GOOGLE_MAPS_API_KEY:
          process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? '',
      },
      domain: 'staging.vbl.atlaes.de',
    });

// Germany Pension Refund site + funnel + client account (apps/gpr).
// Production starts on new.germanypensionrefund.com for testing and moves
// to the main domain later (GPR_DOMAIN, resources/domains.ts).
export const gprApp = new sst.aws.Nextjs('GPRApp', {
  path: 'apps/gpr',
  environment: {
    NEXT_PUBLIC_API_URL: API_URL,
    NEXT_PUBLIC_SITE_URL: GPR_URL,
    // Places address suggestions in the claim (current address, last
    // address in Germany). Same browser key as the VBL app.
    NEXT_PUBLIC_GOOGLE_MAPS_API_KEY:
      process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? '',
    // Keeps search engines out (robots.txt + X-Robots-Tag, see
    // apps/gpr/next.config.js and app/robots.ts). Staging is never
    // indexed; production only once GPR_ALLOW_INDEXING is "true", i.e.
    // when the site moves from new. to the main domain.
    NEXT_PUBLIC_NOINDEX:
      production && process.env.GPR_ALLOW_INDEXING === 'true' ? '' : '1',
    // CookieScript banner: the published version on production, the
    // staging copy (unpublished changes) elsewhere (apps/gpr/lib/third-party).
    NEXT_PUBLIC_COOKIESCRIPT: production ? 'live' : 'staging',
  },
  // SST knows no content type for video files and would serve them as
  // "application/octet-stream", which some browsers refuse to play. The
  // cache header is SST's own default for files without a version.
  assets: {
    fileOptions: [
      {
        files: '**/*.mp4',
        contentType: 'video/mp4',
        cacheControl:
          'public,max-age=0,s-maxage=86400,stale-while-revalidate=86400',
      },
    ],
  },
  domain: gprDomain(),
});

export const adminApp = new sst.aws.Nextjs('AdminApp', {
  path: 'apps/admin',
  environment: {
    NEXT_PUBLIC_API_URL: API_URL,
  },
  domain: ADMIN_HOST,
});
