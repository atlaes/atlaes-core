/**
 * GPR partner attribution (Johannes, 16 Dec 2026: "GPR partner attribution
 * and invoice statements", § 1 and § 5; legacy source map
 * gpr-legacy-source-map-2026-12-16.csv; Wix redirect export).
 *
 * Pure: the partner register and the rules that turn what the site
 * captured (one or more visits, "touches") into the one partner credited
 * for a person. The DB side lives in services/partners.ts.
 *
 * - Per touch, the most specific evidence wins: a partner entry route
 *   (/Simple_Germany …) or widget placement, then utm source + medium,
 *   utm source alone, a partner landing page (/creet …), then the
 *   external referring hostname.
 * - Across touches the first touch that names a partner is credited
 *   (first valid introduction; a later paid ad never replaces it). Touches
 *   naming other partners, domain-only matches and unknown referring sites
 *   are listed under `review` without blocking anything.
 * - Test traffic is excluded; our own hostnames are ignored.
 *
 * Values are normalised once for lookup (decode, trim, lowercase, cut at a
 * stray "?", drop underscores and spaces); the raw values stay stored as
 * captured.
 */

export const ATTRIBUTION_RULES_VERSION = 'GPR-ATTR-2026-12-16';

/**
 * paid: earns under its agreement · track: counted, never paid ·
 * manual: credited by staff (no automatic signal yet).
 */
export type PartnerTerms = 'paid' | 'track' | 'manual';

export interface PartnerDef {
  id: string;
  label: string;
  terms: PartnerTerms;
}

/** Ids are stored in leads/users/claims.partner (varchar 40); never rename. */
export const PARTNER_REGISTER: PartnerDef[] = [
  { id: 'simplegermany', label: 'Simple Germany', terms: 'paid' },
  { id: 'allaboutberlin', label: 'All About Berlin', terms: 'paid' },
  { id: 'globepravasi', label: 'Globe Pravasi', terms: 'paid' },
  { id: 'vanakkamgermany', label: 'Vanakkam Germany', terms: 'paid' },
  { id: 'mylifeingermany', label: 'My Life in Germany', terms: 'track' },
  { id: 'phoebe', label: 'Phoebe', terms: 'paid' },
  { id: 'creet', label: 'Creet', terms: 'paid' },
  { id: 'settleinberlin', label: 'Settle In Berlin', terms: 'paid' },
  { id: 'expatsnetwork', label: 'Expats network', terms: 'paid' },
  {
    id: 'philippinenurses',
    label: 'Philippine Nurses Germany',
    terms: 'paid',
  },
  { id: 'afarly', label: 'Afarly', terms: 'paid' },
  { id: 'dvag', label: 'Valladolid (DVAG)', terms: 'manual' },
  { id: 'expatica', label: 'Expatica', terms: 'track' },
  { id: 'iamexpat', label: 'IamExpat', terms: 'track' },
  { id: 'projektnjemacka', label: 'Projekt Njemačka', terms: 'track' },
];

export const PARTNER_IDS: string[] = PARTNER_REGISTER.map((p) => p.id);

/** Earlier stored values that now mean another id. */
const LEGACY_IDS: Record<string, string> = { refundsib: 'settleinberlin' };

export function partnerDef(id: string | null | undefined): PartnerDef | null {
  return PARTNER_REGISTER.find((p) => p.id === id) ?? null;
}

/** A known partner id (legacy ids mapped), else null. */
export function knownPartnerId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  const id = LEGACY_IDS[v] ?? v;
  return PARTNER_IDS.includes(id) ? id : null;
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

export type MatchType =
  | 'entry_path'
  | 'placement'
  | 'utm_source_medium'
  | 'utm_source'
  | 'landing_page'
  | 'referrer_domain';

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

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v.replace(/\+/g, ' '));
  } catch {
    return v;
  }
}

/** Lookup key for utm source / medium (raw value is stored separately). */
export function normaliseKey(value: string | null | undefined): string {
  if (!value) return '';
  let v = safeDecode(value).trim().toLowerCase();
  const q = v.indexOf('?');
  if (q >= 0) v = v.slice(0, q);
  return v.replace(/[\s_]+/g, '');
}

/** Hostname of a referrer (URL or bare host): lowercase, no www, no dot. */
export function normaliseHost(value: string | null | undefined): string {
  if (!value) return '';
  let v = value.trim().toLowerCase();
  if (!v) return '';
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(v)) v = new URL(v).hostname;
  } catch {
    return '';
  }
  v = v.split('/')[0].split('?')[0].split(':')[0];
  v = v.replace(/\.$/, '').replace(/^www\./, '');
  return v;
}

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

function cleanPath(value: string | null | undefined): string {
  if (!value) return '';
  const p = value.trim().split('?')[0].split('#')[0];
  if (!p) return '';
  const withSlash = p.charAt(0) === '/' ? p : `/${p}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash;
}

// ---------------------------------------------------------------- rules

/** Partner entry routes (Wix redirects); exact case first, then any case. */
const ENTRY_PATHS: Record<string, [string, string]> = {
  '/Simple_Germany': ['simplegermany', 'simplegermany-cpc'],
  '/simple_germany_blog': ['simplegermany', 'simplegermany-blog'],
  '/simple_germany_youtube': ['simplegermany', 'simplegermany-youtube'],
  '/globepravasi': ['globepravasi', 'globepravasi'],
  '/vg': ['vanakkamgermany', 'vg-youtube'],
  '/mlg': ['mylifeingermany', 'mlg-blog'],
  '/phoebe-ig': ['phoebe', 'phoebe-instagram'],
  '/phoebe-yt': ['phoebe', 'phoebe-youtube'],
  '/expats': ['expatsnetwork', 'berlinexpats'],
};

/** Partner landing pages on the new site. */
const LANDING_PAGES: Record<string, [string, string]> = {
  '/phoebe': ['phoebe', 'phoebe-page'],
  '/creet': ['creet', 'creet-page'],
  '/refundsib': ['settleinberlin', 'refundsib-page'],
};

/** Normalised utm_source → partner + placement (medium-specific below). */
const UTM_SOURCES: Record<string, [string, string]> = {
  simplegermany: ['simplegermany', 'simplegermany-cpc'],
  allaboutberlin: ['allaboutberlin', 'aab'],
  aab: ['allaboutberlin', 'aab'],
  globepravasi: ['globepravasi', 'globepravasi'],
  pravasi: ['globepravasi', 'globepravasi'],
  vg: ['vanakkamgermany', 'vg-youtube'],
  vanakkamgermany: ['vanakkamgermany', 'vg-youtube'],
  mlg: ['mylifeingermany', 'mlg-blog'],
  phoebe: ['phoebe', 'phoebe'],
  creet: ['creet', 'creet'],
  creed: ['creet', 'creet'],
  berlinexpats: ['expatsnetwork', 'berlinexpats'],
  stuttgartexpats: ['expatsnetwork', 'stuttgartexpats'],
  png: ['philippinenurses', 'png'],
  settleinberlin: ['settleinberlin', 'settleinberlin'],
  sib: ['settleinberlin', 'settleinberlin'],
  afarly: ['afarly', 'afarly'],
  expatica: ['expatica', 'expatica'],
  iamexpat: ['iamexpat', 'iamexpat'],
  projektnjemacka: ['projektnjemacka', 'projektnjemacka'],
};

/** Placement by medium for sources with several channels. */
const MEDIUM_PLACEMENTS: Record<string, Record<string, string>> = {
  simplegermany: {
    cpc: 'simplegermany-cpc',
    blog: 'simplegermany-blog',
    youtube: 'simplegermany-youtube',
  },
  phoebe: { instagram: 'phoebe-instagram', youtube: 'phoebe-youtube' },
};

/** Referring hostnames; `review` = credit only after a person checks it. */
const REFERRER_HOSTS: Record<
  string,
  { partner: string | null; placement: string; review: string | null }
> = {
  'simplegermany.com': {
    partner: 'simplegermany',
    placement: 'simplegermany-untagged',
    review: 'Untagged link from simplegermany.com',
  },
  'allaboutberlin.com': {
    partner: 'allaboutberlin',
    placement: 'aab-untagged',
    review: 'Untagged link from allaboutberlin.com',
  },
  'iamexpat.de': { partner: 'iamexpat', placement: 'iamexpat', review: null },
  'iamexpat.com': { partner: 'iamexpat', placement: 'iamexpat', review: null },
  'projektnjemacka.com': {
    partner: 'projektnjemacka',
    placement: 'projektnjemacka',
    review: null,
  },
  'expatica.com': { partner: 'expatica', placement: 'expatica', review: null },
};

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

/** Widget placements (CSV placement ids) → partner. */
function placementPartner(placement: string): string | null {
  const p = normaliseKey(placement).replace(/-/g, '');
  if (!p) return null;
  const prefixes: Array<[string, string]> = [
    ['simplegermany', 'simplegermany'],
    ['aab', 'allaboutberlin'],
    ['allaboutberlin', 'allaboutberlin'],
    ['globepravasi', 'globepravasi'],
    ['vg', 'vanakkamgermany'],
    ['mlg', 'mylifeingermany'],
    ['phoebe', 'phoebe'],
    ['creet', 'creet'],
    ['refundsib', 'settleinberlin'],
    ['settleinberlin', 'settleinberlin'],
    ['png', 'philippinenurses'],
    ['afarly', 'afarly'],
  ];
  for (const [prefix, partner] of prefixes) {
    if (p.indexOf(prefix) === 0) return partner;
  }
  if (/^[a-z]+expats$/.test(p)) return 'expatsnetwork';
  return null;
}

// -------------------------------------------------------------- matching

/** True when the touch is test traffic (never credited). */
export function isTestTouch(t: AttributionTouch): boolean {
  return TEST_SOURCES.includes(normaliseKey(t.utmSource).replace(/-/g, ''));
}

/** The most specific partner evidence in one touch, or null. */
export function matchTouch(t: AttributionTouch): TouchMatch | null {
  // 1. Exact route the visitor arrived on, then a widget placement.
  const entry = cleanPath(t.entryPath);
  if (entry) {
    const hit =
      ENTRY_PATHS[entry] ??
      Object.entries(ENTRY_PATHS).find(
        ([k]) => k.toLowerCase() === entry.toLowerCase()
      )?.[1];
    if (hit) {
      return {
        partner: hit[0],
        placement: hit[1],
        matchedBy: 'entry_path',
        review: null,
      };
    }
  }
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
    const hit = UTM_SOURCES[source];
    if (hit) {
      const byMedium = MEDIUM_PLACEMENTS[source]?.[medium];
      return {
        partner: hit[0],
        placement: byMedium ?? hit[1],
        matchedBy: byMedium ? 'utm_source_medium' : 'utm_source',
        review: null,
      };
    }
    // Expats network: one site per city (berlinexpats, munichexpats …).
    if (/^[a-z]+expats$/.test(source)) {
      return {
        partner: 'expatsnetwork',
        placement: source,
        matchedBy: 'utm_source',
        review: `Expats city site not confirmed yet: ${source}`,
      };
    }
  }

  // 3. Partner landing page (also the page hint the site sends).
  const hinted = knownPartnerId(t.partner);
  const landing = LANDING_PAGES[cleanPath(t.landingPage).toLowerCase()];
  if (landing) {
    return {
      partner: landing[0],
      placement: landing[1],
      matchedBy: 'landing_page',
      review: null,
    };
  }
  if (hinted) {
    const page = Object.values(LANDING_PAGES).find((v) => v[0] === hinted);
    return {
      partner: hinted,
      placement: page ? page[1] : hinted,
      matchedBy: 'landing_page',
      review: null,
    };
  }

  // 4. External referring hostname.
  const host = normaliseHost(t.referrer);
  const ref = host ? REFERRER_HOSTS[host] : undefined;
  if (ref?.partner) {
    return {
      partner: ref.partner,
      placement: ref.placement,
      matchedBy: 'referrer_domain',
      review: ref.review,
    };
  }
  return null;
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
    if (!out.partner) {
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
      `Also came through ${[...others].join(', ')}; credited ${out.partner} (first introduction)`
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
