/**
 * Third-party scripts on the GPR site (Johannes, 16 Dec 2026).
 *
 * - CookieScript: the consent banner, on every page. The banner id is the
 *   one Johannes sent for the new site. `NEXT_PUBLIC_COOKIESCRIPT=live`
 *   (resources/web, production) loads the published banner; anything else
 *   loads CookieScript's staging copy (unpublished changes), as sent.
 * - ProvenExpert: the floating rating seal on the marketing pages, with
 *   the settings of the old site (same widget, colours and position).
 *   `googleStars` is the switch for the widget's own rating markup (stars
 *   under the Google results). It is off: the homepage handover of
 *   30 Dec 2026 asks to keep the badge and avoid importing that markup.
 */

export const COOKIESCRIPT_ID = '27711ba3a5985082e75394ddfa30d59b';

export function cookieScriptSrc(
  channel: string | undefined = process.env.NEXT_PUBLIC_COOKIESCRIPT
): string {
  const path = channel === 'live' ? 's' : 'staging';
  return `https://cdn.cookie-script.com/${path}/${COOKIESCRIPT_ID}.js`;
}

export const PROVENEXPERT_SEAL_SRC =
  'https://s.provenexpert.net/seals/proseal-v2.js';

/** As configured on the old site (www.germanypensionrefund.com). */
export const PROVENEXPERT_SEAL = {
  widgetId: '927fc5fa-f088-413a-b58b-8d70610afaf1',
  language: 'en-US',
  usePageLanguage: false,
  bannerColor: '#0DB1CD',
  textColor: '#FFFFFF',
  showReviews: true,
  hideDate: true,
  hideName: false,
  hideOnMobile: false,
  bottom: '70px',
  stickyToSide: 'right',
  googleStars: false,
  zIndex: '9999',
  displayReviewerLastName: false,
} as const;
