/**
 * Stage filter for the browser-origin allowlists (CORS in
 * middleware/cors.ts, magic-link callbacks in routes/auth.ts).
 *
 * The built-in lists name the origins of staging and local runs. Production
 * (Germany Pension Refund only, its own AWS account) answers exactly the
 * origins resources/services/index.ts passes in APP_ORIGINS: the GPR site
 * and the admin portal. No staging host, local dev server or CompanyPension
 * site can make credentialed calls to it or receive its sign-in links; an
 * empty APP_ORIGINS there allows nothing. APP_STAGE is set by
 * resources/services/index.ts.
 */

/** staging.* hosts, localhost and anything that is not https. */
export function isNonProductionOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return true;
  }
  const host = url.hostname;
  return (
    url.protocol !== 'https:' ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.startsWith('staging.')
  );
}

/** APP_ORIGINS: comma-separated https origins, no trailing slash. */
export function parseAppOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o !== '' && !isNonProductionOrigin(o));
}

export function originsForStage(
  origins: readonly string[],
  stage: string | undefined = process.env.APP_STAGE,
  appOrigins: string | undefined = process.env.APP_ORIGINS
): readonly string[] {
  return stage === 'production' ? parseAppOrigins(appOrigins) : origins;
}
