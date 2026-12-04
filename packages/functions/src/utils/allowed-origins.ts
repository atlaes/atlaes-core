/**
 * Stage filter for the browser-origin allowlists (CORS in
 * middleware/cors.ts, magic-link callbacks in routes/auth.ts).
 *
 * The lists name every origin of every stage. Production answers only its
 * own: a staging host or a local dev server must not be able to make
 * credentialed calls to the production API or receive production sign-in
 * links. APP_STAGE is set by resources/services/index.ts; any other stage
 * (staging, local runs) keeps the full list.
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

export function originsForStage(
  origins: readonly string[],
  stage: string | undefined = process.env.APP_STAGE
): readonly string[] {
  return stage === 'production'
    ? origins.filter((o) => !isNonProductionOrigin(o))
    : origins;
}
