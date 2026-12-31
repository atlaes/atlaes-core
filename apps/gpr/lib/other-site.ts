/**
 * The same account can hold a claim of ATLAES' other service, on its own
 * site. The server names it with the claims list (`otherSite`).
 */
export interface OtherSite {
  name: string;
  url: string;
  /** The server's text for a client who wants to withdraw there. */
  withdrawal: string;
}

export function otherSiteOf(value: unknown): OtherSite | null {
  const v = value as Partial<OtherSite> | null | undefined;
  return typeof v?.name === 'string' &&
    typeof v.url === 'string' &&
    /^https?:\/\//.test(v.url) &&
    typeof v.withdrawal === 'string'
    ? { name: v.name, url: v.url, withdrawal: v.withdrawal }
    : null;
}

export const OTHER_SITE_COPY = {
  text: (site: string) => `Your company pension claim is on the ${site} site.`,
  link: (site: string) => `Go to ${site}`,
};

/** A text in parts, with the web addresses in it as links. */
export const linkParts = (text: string): { text: string; href?: string }[] =>
  text
    .split(/(https?:\/\/[^\s]+)/)
    .filter(Boolean)
    .map((part) =>
      /^https?:\/\//.test(part) ? { text: part, href: part } : { text: part }
    );
