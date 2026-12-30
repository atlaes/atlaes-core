import { NextResponse, type NextRequest } from 'next/server';
import { DOCUMENT_LANG_HEADER, documentLang } from './lib/portal/document-lang';

/**
 * Tells the root layout the language of the page, so that the HTML already
 * arrives with it: the browser offers a translation before the page's own
 * scripts run (use-german-document.ts covers moves within the app).
 */
export function middleware(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set(
    DOCUMENT_LANG_HEADER,
    documentLang(req.nextUrl.pathname, req.nextUrl.searchParams.get('redirect'))
  );
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ['/portal/:path*', '/auth/:path*'] };
