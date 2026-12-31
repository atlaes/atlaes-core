/**
 * GPR partner attribution (Johannes, 16 Dec 2026: "GPR partner attribution
 * and invoice statements", § 1 and § 5; legacy source map
 * gpr-legacy-source-map-2026-12-16.csv; Wix redirect export).
 *
 * Pure: the rules that, with the partner register (./partner-register.ts,
 * edited by managers), turn what the site
 * captured (one or more visits, "touches") into the one partner credited
 * for a person. The DB side lives in services/partners.ts.
 *
 * - Per touch, the most specific evidence wins: a partner entry route
 *   (/Simple_Germany …) or widget placement, then utm source + medium,
 *   utm source alone, a partner landing page (/creet …), then the
 *   external referring hostname.
 * - Across touches the first touch that names a partner is credited
 *   (first valid introduction; a later paid ad never replaces it). A match
 *   by the referring website alone gives way to a later link or tag. Touches
 *   naming other partners, domain-only matches and unknown referring sites
 *   are listed under `review` without blocking anything.
 * - Test traffic is excluded; our own hostnames are ignored.
 *
 * Values are normalised once for lookup (decode, trim, lowercase, cut at a
 * stray "?", drop underscores and spaces); the raw values stay stored as
 * captured.
 */

import {
  cleanPath,
  normaliseHost,
  normaliseKey,
  partnerRegister,
  placementKey,
  type MatchType,
  type PartnerDef,
  type PartnerLink,
} from './partner-register';

export const ATTRIBUTION_RULES_VERSION = 'GPR-ATTR-2027-01-01';

/**
 * Only the website the visitor came from is known, no link, tag or
 * placement of the partner. Credited so that staff see it, never paid, and
 * anything documented takes its place (launch task 140).
 */
export const isWebsiteOnly = (matchedBy: string | null | undefined): boolean =>
  matchedBy === 'referrer_domain';

export {
  normaliseHost,
  normaliseKey,
  type MatchType,
  type PartnerDef,
  type PartnerTerms,
} from './partner-register';

/** Earlier stored values that now mean another id. */
const LEGACY_IDS: Record<string, string> = { refundsib: 'settleinberlin' };

export function partnerDef(id: string | null | undefined): PartnerDef | null {
  return (id && partnerRegister().byId.get(id)) || null;
}

/** A known partner id (legacy ids mapped), else null. */
export function knownPartnerId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  const id = LEGACY_IDS[v] ?? v;
  return partnerRegister().byId.has(id) ? id : null;
}

// ------------------------------------------------------------------ input

/** One arrival on the site, as apps/gpr/lib/attribution.ts records it. */
export interface AttributionTouch {
  at?: string | null;
  /** Path requested before a partner redirect (/Simple_Germany). */
  entryPath?: string | null;
  /** Path of the first page of the visit, no query. */
  landingPage?: string | null;
  /** External referring hostname (no path, no query). */
  referrer?: string | null;
  /** Partner landing page the visit went through (creet, phoebe …). */
  partner?: string | null;
  /** Widget placement, when a partner widget sent the visit or lead. */
  placement?: string | null;
  via?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  utmId?: string | null;
}

export interface TouchMatch {
  partner: string;
  placement: string;
  matchedBy: MatchType;
  /** Matched, but needs a person to confirm before it is credited. */
  review: string | null;
}

export interface AttributionResolution {
  partner: string | null;
  placement: string | null;
  matchedBy: MatchType | 'staff' | 'introduction' | null;
  /** Index of the credited touch in the touches given. */
  touchIndex: number | null;
  /** Reasons for a person to look at this attribution. */
  review: string[];
  /** Set when the traffic must never be credited (test). */
  excluded: string | null;
  rulesVersion: string;
}

// ---------------------------------------------------------- normalising

/**
 * A referrer as stored: no query string or fragment (they can carry
 * personal data), at most 500 characters.
 */
export function referrerWithoutQuery(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  const v = value.trim().split('#')[0].split('?')[0];
  return v ? v.slice(0, 500) : null;
}

// ---------------------------------------------------------------- rules

/** Referring sites to look at; nothing is credited from them. */
const REVIEW_HOSTS = ['terrayou.com', 'atlaswealth.com', 'expatwoman.com'];

/** Our own sites: a referrer from here is not an introduction. */
const OWN_HOST =
  /(^|\.)(germanypensionrefund\.com|atlaes\.de|companypension\.de)$/;

const TEST_SOURCES = ['testform', 'test', 'tes', 'testpartner'];

/** Placements of our own pages' widgets and forms (no partner). */
const OWN_PLACEMENTS = [
  'refund-calculator',
  'waiting-calculator',
  'waiting-period-guide',
  'office-finder',
  'v0900',
  'rentenbeitragserstattung',
  'contact',
];

/** Expats network: one site per city (berlinexpats, munichexpats …). */
const EXPATS_NETWORK = 'expatsnetwork';
const cityExpats = (key: string) =>
  /^[a-z]+expats$/.test(key) && partnerRegister().byId.has(EXPATS_NETWORK);

/** Widget placement → partner. */
function placementPartner(placement: string): string | null {
  const p = placementKey(placement);
  if (!p) return null;
  const known = partnerRegister().placement(p);
  if (known) return known.partner;
  return cityExpats(p) ? EXPATS_NETWORK : null;
}

// -------------------------------------------------------------- matching

/** True when the touch is test traffic (never credited). */
export function isTestTouch(t: AttributionTouch): boolean {
  return TEST_SOURCES.includes(normaliseKey(t.utmSource).replace(/-/g, ''));
}

/** The most specific partner evidence in one touch, or null. */
export function matchTouch(t: AttributionTouch): TouchMatch | null {
  // 1. Exact route the visitor arrived on, then a widget placement.
  const register = partnerRegister();
  const from = (l: PartnerLink): TouchMatch => ({
    partner: l.partner,
    placement: l.placement,
    matchedBy: l.kind,
    review: l.review,
  });
  const entry = cleanPath(t.entryPath);
  const route = entry ? register.find('entry_path', entry) : null;
  if (route) return from(route);
  if (t.placement) {
    const partner = placementPartner(t.placement);
    if (partner) {
      return {
        partner,
        placement: t.placement.trim().toLowerCase().slice(0, 100),
        matchedBy: 'placement',
        review: null,
      };
    }
  }

  // 2. utm_source (+ medium).
  const source = normaliseKey(t.utmSource);
  if (source) {
    const medium = normaliseKey(t.utmMedium);
    const hit =
      (medium && register.find('utm_source_medium', source, medium)) ||
      register.find('utm_source', source);
    if (hit) return from(hit);
    // Expats network: one site per city (berlinexpats, munichexpats …).
    if (cityExpats(source)) {
      return {
        partner: EXPATS_NETWORK,
        placement: source,
        matchedBy: 'utm_source',
        review: `Expats city site not confirmed yet: ${source}`,
      };
    }
  }

  // 3. Partner landing page (also the page hint the site sends).
  const hinted = knownPartnerId(t.partner);
  const page = cleanPath(t.landingPage).toLowerCase();
  const landing = page ? register.find('landing_page', page) : null;
  if (landing) return from(landing);
  if (hinted) {
    const own = register.links.find(
      (l) => l.kind === 'landing_page' && l.partner === hinted
    );
    return {
      partner: hinted,
      placement: own?.placement ?? hinted,
      matchedBy: 'landing_page',
      review: null,
    };
  }

  // 4. External referring hostname.
  const host = normaliseHost(t.referrer);
  const ref = host ? register.find('referrer_domain', host) : null;
  return ref ? from(ref) : null;
}

/** No longer a partner on the day of this visit: noted, not credited. */
function endedBefore(partner: string, t: AttributionTouch): boolean {
  const since = partnerRegister().byId.get(partner)?.inactiveSince;
  if (!since) return false;
  const at = t.at ? Date.parse(t.at) : NaN;
  const now = Date.now();
  // A visit cannot be later than now; without a date it is this one.
  return Math.min(Number.isNaN(at) ? now : at, now) >= Date.parse(since);
}

/** Review notes a touch raises even without a partner match. */
function touchNotes(t: AttributionTouch): string[] {
  const notes: string[] = [];
  const host = normaliseHost(t.referrer);
  if (host && REVIEW_HOSTS.includes(host)) {
    notes.push(`Unknown referring site: ${host}`);
  }
  if (t.placement && !placementPartner(t.placement)) {
    if (!OWN_PLACEMENTS.includes(t.placement.trim().toLowerCase())) {
      notes.push(
        `Widget placement not linked to a partner: ${t.placement.trim().slice(0, 100)}`
      );
    }
  }
  const medium = normaliseKey(t.utmMedium);
  if (medium === 'partner' && !normaliseKey(t.utmSource) && !t.placement) {
    notes.push('Partner link or widget without a placement');
  }
  return notes;
}

/** Drop referrers from our own sites (internal navigation, not a source). */
function withoutOwnReferrer(t: AttributionTouch): AttributionTouch {
  const host = normaliseHost(t.referrer);
  return host && OWN_HOST.test(host) ? { ...t, referrer: null } : t;
}

/**
 * The partner credited for these touches (oldest first). See the header
 * for the order of evidence.
 */
export function resolveAttribution(
  touches: AttributionTouch[]
): AttributionResolution {
  const out: AttributionResolution = {
    partner: null,
    placement: null,
    matchedBy: null,
    touchIndex: null,
    review: [],
    excluded: null,
    rulesVersion: ATTRIBUTION_RULES_VERSION,
  };
  const others = new Set<string>();
  let overtook = false;
  touches.forEach((raw, i) => {
    const t = withoutOwnReferrer(raw);
    if (isTestTouch(t)) {
      out.excluded = 'test';
      return;
    }
    touchNotes(t).forEach((n) => {
      if (!out.review.includes(n)) out.review.push(n);
    });
    const m = matchTouch(t);
    if (!m) return;
    if (endedBefore(m.partner, t)) {
      const note = `No longer an active partner: ${partnerDef(m.partner)?.label ?? m.partner}`;
      if (!out.review.includes(note)) out.review.push(note);
      return;
    }
    const overWebsite =
      isWebsiteOnly(out.matchedBy) && !isWebsiteOnly(m.matchedBy);
    if (overWebsite && m.partner !== out.partner) {
      others.add(out.partner!);
      overtook = true;
    }
    if (!out.partner || overWebsite) {
      others.delete(m.partner);
      out.partner = m.partner;
      out.placement = m.placement;
      out.matchedBy = m.matchedBy;
      out.touchIndex = i;
      if (m.review) out.review.push(m.review);
    } else if (m.partner !== out.partner) {
      others.add(m.partner);
    }
  });
  if (out.excluded) {
    return {
      ...out,
      partner: null,
      placement: null,
      matchedBy: null,
      touchIndex: null,
    };
  }
  if (others.size) {
    out.review.push(
      `Also came through ${[...others].join(', ')}; credited ${out.partner} (${overtook ? 'link or tag before a website alone' : 'first introduction'})`
    );
  }
  return out;
}

/**
 * The touches of a stored attribution record: its `touches` list, else
 * the record itself as one touch (records stored before the list existed,
 * leads posted by widgets).
 */
export function touchesOf(record: unknown): AttributionTouch[] {
  if (!record || typeof record !== 'object') return [];
  const r = record as Record<string, unknown> & { touches?: unknown };
  if (Array.isArray(r.touches) && r.touches.length) {
    return r.touches.filter(
      (t): t is AttributionTouch => !!t && typeof t === 'object'
    );
  }
  return [r as AttributionTouch];
}
