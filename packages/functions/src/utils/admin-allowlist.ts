/**
 * Who may hold admin rights.
 *
 * Production holds real customer data, so admin there is an explicit list
 * of people (owner request, 9 Dec 2026): nobody else becomes admin at
 * sign-in, and an account that holds the admin role from before but is not
 * listed is refused on every admin route. Add or remove a person here and
 * deploy.
 *
 * Staging and other non-production stages keep the company domains and the
 * developer test address, so test accounts keep working there.
 */

export const PRODUCTION_ADMIN_EMAILS: readonly string[] = [
  'johannes@atlaes.de',
  'anna@atlaes.de',
  'trixie@germanypensionrefund.com',
  'mikyung@germanypensionrefund.com',
  'kalib@alibuas.com',
  'masm.0817@gmail.com',
  'mikaela@germanypensionrefund.com',
];

/** Non-production only: every address on these domains may be admin. */
const NON_PRODUCTION_ADMIN_DOMAINS = [
  'atlaes.de',
  'alibuas.com',
  'germanypensionrefund.com',
];

/**
 * Non-production only: single extra addresses. All but the first are test
 * accounts for staff roles (case manager, caller, a second manager): they
 * share the developer's inbox and never exist on production.
 */
const NON_PRODUCTION_ADMIN_EMAILS = [
  'kkalibuas@gmail.com',
  'kkalibuas+casemanager@gmail.com',
  'kkalibuas+caller@gmail.com',
  'kkalibuas+manager2@gmail.com',
];

function normalize(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * `stage` is APP_STAGE, which resources/services sets on every deployed
 * stage ($app.stage). Only 'production' narrows admin to the list; local
 * development and tests (no stage) keep the company domains, and the single
 * developer address needs a deployed non-production stage.
 */
export function isAdminAllowed(
  email: string | undefined | null,
  stage: string | undefined = process.env.APP_STAGE
): boolean {
  if (!email) return false;
  const normalized = normalize(email);
  if (PRODUCTION_ADMIN_EMAILS.includes(normalized)) return true;
  if (stage === 'production') return false;
  const domain = normalized.split('@')[1];
  if (domain && NON_PRODUCTION_ADMIN_DOMAINS.includes(domain)) return true;
  return !!stage && NON_PRODUCTION_ADMIN_EMAILS.includes(normalized);
}

/**
 * One of the named admins above, on every stage. Unlike the staging
 * domains, this names a person, so it outranks a law-firm invite: a named
 * admin who is also a firm member keeps admin and reaches the portal
 * through the membership.
 */
export function isNamedAdmin(email: string | undefined | null): boolean {
  return !!email && PRODUCTION_ADMIN_EMAILS.includes(normalize(email));
}

/**
 * Request-time gate for the admin role: on production an admin token whose
 * address is not listed is refused, so a role granted before the list
 * existed (or set by hand in the database) opens nothing.
 */
export function adminRoleUsable(
  email: string | undefined | null,
  stage: string | undefined = process.env.APP_STAGE
): boolean {
  return stage !== 'production' || isAdminAllowed(email, stage);
}
