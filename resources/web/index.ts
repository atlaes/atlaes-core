// import { postgres } from '../database';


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
  domain:
  $app.stage === 'production' ? 'atlaes.de' : 'staging.atlaes.de',
});

  export const vblApp = new sst.aws.Nextjs('VBLApp', {
  path: 'apps/vbl',
  environment: {
    NEXT_PUBLIC_API_URL: $app.stage === 'production' ? 'https://api.atlaes.de' : 'https://staging.api.atlaes.de',
    NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? '',
  },
  domain:
  $app.stage === 'production'
      ? 'vbl.atlaes.de'
      : 'staging.vbl.atlaes.de',
});

// Germany Pension Refund site + funnel + client account (apps/gpr). Re-enabled
// 29 Sep 2026 now that the marketing pages, account area and lead capture
// exist; production later moves to www.germanypensionrefund.com.
export const gprApp = new sst.aws.Nextjs('GPRApp', {
  path: 'apps/gpr',
  environment: {
    NEXT_PUBLIC_API_URL:
      $app.stage === 'production'
        ? 'https://api.atlaes.de'
        : 'https://staging.api.atlaes.de',
    NEXT_PUBLIC_SITE_URL:
      $app.stage === 'production'
        ? 'https://www.germanypensionrefund.com'
        : 'https://staging.gpr.atlaes.de',
    // Places address suggestions in the claim (current address, last
    // address in Germany). Same browser key as the VBL app.
    NEXT_PUBLIC_GOOGLE_MAPS_API_KEY:
      process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? '',
  },
  domain:
    $app.stage === 'production' ? 'gpr.atlaes.de' : 'staging.gpr.atlaes.de',
});

export const adminApp = new sst.aws.Nextjs('AdminApp', {
  path: 'apps/admin',
  environment: {
    NEXT_PUBLIC_API_URL:
      $app.stage === 'production'
        ? 'https://api.atlaes.de'
        : 'https://staging.api.atlaes.de',

  },
  domain:
    $app.stage === 'production'
      ? 'admin.atlaes.de'
      : 'staging.admin.atlaes.de',
});
