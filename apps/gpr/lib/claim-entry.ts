/**
 * How the client got to the claim start, for the service events (backend
 * services/service-events.ts, `claimStartRoute`). E-mails link to the
 * claims pages with `?from=email`; the "New claim" button of the claims
 * page adds `?from=account`. Kept in the address only, nothing is stored on
 * the device. Without it the start counts as unknown.
 */
export type ClaimEntry = 'account' | 'email';

export function claimEntry(search: string): ClaimEntry | undefined {
  const from = new URLSearchParams(search).get('from');
  return from === 'account' || from === 'email' ? from : undefined;
}

/** `path`, still saying where the client came from. */
export function withEntry(path: string, search: string): string {
  const entry = claimEntry(search);
  return entry ? `${path}?from=${entry}` : path;
}

/** The claim start behind the "New claim" button of the claims page. */
export function newClaimPath(claimsPageSearch: string): string {
  return `/claims/new?from=${claimEntry(claimsPageSearch) ?? 'account'}`;
}

/** Sign-in first, then back to `path`. */
export function signInPath(path: string, search: string): string {
  return `/auth?redirect=${encodeURIComponent(withEntry(path, search))}`;
}
