/**
 * Language of the document: the law-firm portal is German, also before the
 * sign-in; everything else in this app is the English staff admin.
 */

/** Request header from middleware.ts to the root layout. */
export const DOCUMENT_LANG_HEADER = 'x-document-lang';

/**
 * Where a portal link continues: the `redirect` the portal login put on the
 * link, if it is a portal path. Anything else is ignored.
 */
export function portalTarget(redirect: string | null): string | null {
  return redirect && /^\/portal(\/|\?|$)/.test(redirect) ? redirect : null;
}

export function documentLang(
  pathname: string,
  redirect: string | null
): 'de' | 'en' {
  if (/^\/(portal|auth\/portal-sign-in)(\/|$)/.test(pathname)) return 'de';
  // Staff and the firm share this page; the link says whose it is.
  if (/^\/auth\/magic-link\/?$/.test(pathname) && portalTarget(redirect))
    return 'de';
  return 'en';
}
