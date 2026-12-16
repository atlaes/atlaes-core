export interface WixRedirect {
  source: string;
  destination: string;
  wixTarget?: string;
}
export interface PartnerEntryRoute {
  pathname: string;
  query: Record<string, string>;
}
export const WIX_REDIRECTS: WixRedirect[];
export const PARTNER_ENTRY_ROUTES: Record<string, PartnerEntryRoute>;
export function partnerEntryRoute(
  pathname: string
): (PartnerEntryRoute & { path: string }) | null;
export const ENTRY_COOKIE: string;
