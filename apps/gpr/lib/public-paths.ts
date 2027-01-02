// Copy of packages/functions/src/utils/public-paths.ts (a test compares them).

/**
 * Which paths of the GPR site may be kept as a visitor's landing page or last
 * content page (lead sources, launch task 188). Everything that is not on
 * this list counts as unknown and is stored as nothing. apps/gpr keeps a
 * verbatim copy; a test there compares the list with the pages of the site.
 */
const PUBLIC_PATHS = new Set([
  '/',
  '/a1310-payment-declaration',
  '/about-us',
  '/blog',
  '/contact-us',
  '/creet',
  '/data-request',
  '/download',
  '/faqs',
  '/former-yugoslavia',
  '/german-pension-refund-processing-time',
  '/how-it-works',
  '/legalnoticedisclaimer',
  '/no-review-requests',
  '/other-countries',
  '/phoebe',
  '/pricing',
  '/privacy-policy',
  '/refund-calculator',
  '/refundsib',
  '/rentenbeitragserstattung',
  '/rules-by-country',
  '/stop-reminders',
  '/terms',
  '/testimonials',
  '/v0100-form',
  '/v0800-child-raising-periods',
  '/v0900-formular',
  '/v0901-pension-refund-form-english',
  '/withdraw-contract',
  // The check: an entry page, but no content page.
  '/check/2-step',
  '/check/3-step',
  // Country guides.
  '/albania',
  '/argentina',
  '/australia',
  '/brazil',
  '/canada',
  '/chile',
  '/china',
  '/egypt',
  '/india',
  '/indonesia',
  '/israel',
  '/japan',
  '/mexico',
  '/moldova',
  '/morocco',
  '/new-zealand',
  '/nigeria',
  '/north-macedonia',
  '/pakistan',
  '/russia',
  '/singapore',
  '/south-africa',
  '/southkorea',
  '/thailand',
  '/thephilippines',
  '/tunisia',
  '/turkey',
  '/uae',
  '/ukraine',
  '/uruguay',
  '/usa',
  '/vietnam',
]);

/** Articles come from the blog too, so they are known by their form. */
const ARTICLE = /^\/post\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The client's account, sign-in and the staff's view of a client. */
const PRIVATE = /^\/+(account|auth|claims|dashboard|staff-view)(\/|$)/i;
/** An id or a token: a UUID, a long number, a long word with digits. */
const ID_LIKE =
  /[0-9a-f]{8}-[0-9a-f]{4}-|\d{5,}|(?=[a-z_]*\d)[a-z0-9_]{20,}|@|%40/i;

const MAX = 200;

const withoutQuery = (value: string) => {
  const path = value.trim().split('#')[0].split('?')[0];
  return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
};

/** Pure: a public page of the site, without query and fragment, or null. */
export function publicPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const path = withoutQuery(value);
  if (PUBLIC_PATHS.has(path)) return path;
  return path.length <= MAX && ARTICLE.test(path) && !ID_LIKE.test(path)
    ? path
    : null;
}

/** Pure: a path of the signed-in area or sign-in, or one with an id in it. */
export function isPrivatePath(value: string): boolean {
  let path = withoutQuery(value);
  try {
    path = decodeURIComponent(path);
  } catch {
    /* not encoded properly: judged as it is */
  }
  return PRIVATE.test(path) || ID_LIKE.test(path);
}
