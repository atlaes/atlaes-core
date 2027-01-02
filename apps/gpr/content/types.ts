/**
 * Shared content model for the GPR marketing pages.
 *
 * Text blocks carry plain text (`x`) plus a list of spans that mark the
 * substrings to render as links (`a`) or bold (`b`). Spans are matched by
 * text, not by offset, so token substitution (`{{M-04.sentence}}`) can run
 * on `x` before the spans are applied. Token references are resolved at
 * render time by `resolveTokens()` in `content/tokens.ts`; a literal Q marker
 * or an unresolved reference fails `pnpm --filter gpr check:content`.
 */

export type SpanKind = 'a' | 'b';

export interface Span {
  k: SpanKind;
  /** The exact substring of the block text this span covers. */
  x: string;
  /** Absolute or site-relative href; only for `k: 'a'`. */
  href?: string;
  /** Text right before the span, when `x` also occurs earlier ("Indian"). */
  after?: string;
  /** `rel` of an external link, where it is not the usual "noopener". */
  rel?: string;
}

export interface RichText {
  x: string;
  sp?: Span[];
}

/** What starts a claim: the `data-claim-start` mark of a link or button. */
export type ClaimStart = 'button' | 'calculator' | 'eligibility' | 'widget';

export type Block =
  | ({ t: 'p' } & RichText)
  | { t: 'h3'; x: string }
  | { t: 'note'; x: string }
  | { t: 'ul'; items: RichText[] }
  | { t: 'ol'; items: RichText[] }
  | { t: 'table'; rows: string[][] }
  /** Pill CTA row (handoff "CTA" / "links" components); first item primary. */
  | {
      t: 'cta';
      items: Array<{ label: string; href: string; claimStart?: ClaimStart }>;
      /** Where on the page the buttons sit (`data-placement`). */
      placement?: string;
    }
  /** Review wall — the homepage reviews snapshot (`components/marketing/home/Reviews`). */
  | { t: 'reviews' };

/** One H2 section of a partner landing (`app/(marketing)/_core/PartnerSections`). */
export interface PartnerSection {
  id: string;
  label: string;
  h2: string;
  blocks: Block[];
  /** Rules sections: blocks after the numbered rows (e.g. a closing link). */
  after?: Block[];
}

export interface FaqItem {
  q: string;
  a: string;
  /** false = visible on the page but excluded from the FAQPage schema. */
  inSchema?: boolean;
}

/** The six jump-menu anchors shared by every country page. */
export type JumpAnchor =
  | 'do-i-qualify'
  | 'what-we-do'
  | 'journeys'
  | 'getting-paid'
  | 'certified-signatures'
  | 'faq';

export type CountryArchetype =
  /** Citizenship page, "Do I qualify" first (Argentina, NZ, Nigeria, …). */
  | 'citizenship'
  /** Citizenship page with the 60-month H2 before the service section. */
  | 'citizenship-60-first'
  /** Residence page: citizenship table instead of "Do I qualify". */
  | 'residence'
  /** Indonesia: citizenship and residence audiences on one page. */
  | 'hybrid'
  /** August 2026 handoffs (USA, India, Canada, …): sections in handoff order. */
  | 'august';

export type CountrySectionKind =
  | 'qualify'
  | 'citizenship-table'
  | 'residence'
  | 'service'
  | 'intake'
  | 'sixty-month'
  | 'waiting-period'
  | 'local-scheme'
  | 'journeys'
  | 'years'
  | 'amount'
  | 'office'
  | 'payout'
  | 'certification'
  | 'dual-citizenship'
  | 'family'
  /** August pages: fee section. */
  | 'cost'
  /** August pages: processing-time section. */
  | 'timing'
  /** August pages: the on-page FAQ H2, rendered in place from `faq`. */
  | 'faq'
  /** August pages: reviews / client-story sections. */
  | 'reviews'
  | 'other';

export interface CountrySection {
  /** HTML id of the H2. Equals the jump anchor when the section is one. */
  id: string;
  kind: CountrySectionKind;
  h2: string;
  blocks: Block[];
  /** Short section label, where it is not the usual one of the kind. */
  label?: string;
  /** Review cards of the country's own clients, under the blocks. */
  reviews?: {
    cards: CountryReview[];
    rating: RichText;
    more: { label: string; href: string };
  };
}

export interface CountryReview {
  flag: string;
  name: string;
  country: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  title: string;
  /** Paragraphs, as written by the reviewer. */
  text: string[];
  /** The exact review on Trustpilot. */
  sourceUrl: string;
}

/**
 * Opening of the revised country guides (India, 30 Dec 2026): checklist,
 * rating, claim button before calculator link, featured review and video.
 */
export interface CountryOpeningData {
  intro: string;
  checklist: RichText[];
  rating: RichText;
  primary: { label: string; href: string };
  secondary: { label: string; href: string };
  note: string;
  review: CountryReview;
  video: { src: string; title: string };
}

export interface CountryPageData {
  slug: string;
  /** Title tag, exactly as given in the handoff. */
  title: string;
  /** Meta description, exactly as given in the handoff. */
  meta: string;
  /** H1 text including the leading flag emoji, exactly as given. */
  h1: string;
  archetype: CountryArchetype;
  /** Handoff version line, for the report only. */
  version: string;
  hero: Block[];
  /** Trust-bar sentence; token reference resolved at render. */
  trust: string;
  /** Five hero bullets without the leading check mark. */
  bullets: string[];
  /** Revised opening; replaces the trust line, the bullets and the CTA pair. */
  opening?: CountryOpeningData;
  sections: CountrySection[];
  /** Visible FAQ. Empty on August pages without an on-page FAQ section. */
  faq: FaqItem[];
  /**
   * FAQPage schema items when they differ from the visible FAQ (August
   * handoffs word Appendix B separately). Falls back to `faq`.
   */
  schemaFaq?: FaqItem[];
  /** "Ready to claim?" paragraphs. */
  close: Block[];
  /** Closing H2 when the handoff has its own ("Ready to claim?" otherwise). */
  closeTitle?: string;
  /**
   * true = the last close block is an ID-02 note. Country pages carry none
   * since Stage C §4.1 (D-43: the footer has it), so this is off by default.
   */
  closeDisclaimer?: boolean;
  /** Jump-menu anchor → section id. Missing anchors are skipped. */
  anchors: Partial<Record<JumpAnchor, string>>;
  schema: {
    /**
     * Per-country switch: 'webpage' puts out Service + BreadcrumbList +
     * WebPage and no FAQ data (`lib/jsonld-india.ts`); otherwise
     * Service + FAQPage (`countryPageGraph`).
     */
    graph?: 'webpage';
    serviceName: string;
    audienceType: string;
    /** Service description with the M-04 sentence as a token reference. */
    description: string;
  };
}
