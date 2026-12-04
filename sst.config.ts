/// <reference path="./.sst/platform/config.d.ts" />

/** Stages that get the full backend (API, database, storage, mail, crons). */
const BACKEND_STAGES = ['staging', 'production'];

export default $config({
  app(input) {
    const production = input?.stage === 'production';
    return {
      name: 'atlaes',
      region: 'eu-central-1', // Frankfurt
      // Production keeps its resources when a component is removed from
      // the code, and `sst remove --stage production` is refused.
      removal: production ? 'retain' : 'remove',
      protect: production,
      home: 'aws',
    };
  },
  async run() {
    const production = $app.stage === 'production';

    // Production is deployed by .github/workflows/deploy-production.yml
    // only: its secrets live in the GitHub `production` environment, and a
    // local deploy would read the developer's .env and AWS profile instead.
    if (production && !process.env.CI) {
      throw new Error(
        'Production deploys run in GitHub Actions only (Deploy Production workflow).'
      );
    }

    // Load .env file so env vars are available in resource definitions
    // (local stages only; never in production).
    if (!production) {
      const { readFileSync } = await import('fs');
      try {
        const envContent = readFileSync('.env', 'utf-8');
        for (const line of envContent.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx === -1) continue;
          const key = trimmed.slice(0, eqIdx).trim();
          const value = trimmed.slice(eqIdx + 1).trim();
          if (!process.env[key]) process.env[key] = value;
        }
      } catch {}
    }

    const web = await import('./resources/web');

    const sites = {
      web: web.atlaesWebsite.url,
      gpr: web.gprApp.url,
      admin: web.adminApp.url,
      // The GPR site's DNS is at Wix in production: add a CNAME there from
      // its host to this CloudFront address (printed by the deploy, also
      // in .sst/outputs.json). The atlaes.de hosts need nothing by hand.
      cnameGpr: web.gprApp.nodes.cdn?.nodes.distribution.domainName,
    };

    // Import in dependency order: network -> database -> storage -> services -> web
    if (!BACKEND_STAGES.includes($app.stage)) return sites;

    await import('./resources/network');
    await import('./resources/database');
    await import('./resources/storage');
    await import('./resources/email');
    const { backend } = await import('./resources/services');
    await import('./resources/events');

    return { ...sites, api: backend.url };
  },
});
