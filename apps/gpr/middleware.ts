import { NextResponse, type NextRequest } from 'next/server';
import { ENTRY_COOKIE, partnerEntryRoute } from './legacy-redirects';

/**
 * Language rule (item 17): the `de.` host serves the German view of the
 * site; pages on the EN_ONLY list have no German view, so a request for
 * them on `de.` bounces (301) to `www` with path and query preserved.
 *
 * URL brief 2026-11-09 § 2 rule 7: `/{locale}/{slug}` of an English-only
 * page answers 301 → `/{slug}` on the same host, query kept (e.g.
 * `/de/creet?utm_source=x` → `/creet?utm_source=x`).
 *
 * The 301 map itself (`/get-your-refund`, the four ex-Yugoslav slugs, the
 * old Wix redirects) lives in `next.config.js` redirects.
 *
 * Partner entry routes (`/Simple_Germany`, `/vg` …; legacy-redirects.js)
 * redirect here to the page and utm values Wix used, keeping any other
 * incoming params (click ids). The route itself goes along in the short
 * `gpr_entry` cookie so the attribution can credit it (lib/attribution.ts).
 * 302 and no-store: a cached redirect would skip the cookie.
 */
const WWW_ORIGIN = 'https://www.germanypensionrefund.com';

/** Keep in sync with EN_ONLY_PATHS in lib/hreflang.ts (inlined: edge bundle). */
const EN_ONLY_PATHS = ['/phoebe', '/refundsib', '/creet'];

/** Locale prefixes of the URL brief (§ 2 rules 2–3); no Hebrew. */
const LOCALE_PREFIX = /^\/(de|fr|ko)(\/.*)$/i;

function normalise(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

export function middleware(req: NextRequest) {
  const entry = partnerEntryRoute(req.nextUrl.pathname);
  if (entry) {
    const url = req.nextUrl.clone();
    url.pathname = entry.pathname;
    Object.entries(entry.query as Record<string, string>).forEach(([k, v]) =>
      url.searchParams.set(k, v)
    );
    const res = NextResponse.redirect(url, 302);
    res.headers.set('Cache-Control', 'no-store');
    res.cookies.set(ENTRY_COOKIE, entry.path, {
      maxAge: 30 * 60,
      path: '/',
      sameSite: 'lax',
      secure: url.protocol === 'https:',
    });
    return res;
  }
  const prefixed = LOCALE_PREFIX.exec(normalise(req.nextUrl.pathname));
  if (prefixed && EN_ONLY_PATHS.indexOf(prefixed[2].toLowerCase()) !== -1) {
    const url = req.nextUrl.clone();
    url.pathname = prefixed[2].toLowerCase();
    return NextResponse.redirect(url, 301);
  }
  const host = (req.headers.get('host') || '').toLowerCase();
  if (host.indexOf('de.') === 0) {
    const path = normalise(req.nextUrl.pathname);
    if (EN_ONLY_PATHS.indexOf(path) !== -1) {
      const target = WWW_ORIGIN + path + req.nextUrl.search;
      return NextResponse.redirect(target, 301);
    }
  }
  return NextResponse.next();
}

export const config = {
  // Skip Next internals, API routes and static files.
  matcher: ['/((?!_next/|api/|.*\\..*).*)'],
};
