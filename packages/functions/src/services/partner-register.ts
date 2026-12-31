/**
 * The partner register in memory: the partners, and which link, placement,
 * source or website belongs to whom. Pure; the matching rules
 * (./partner-attribution.ts) read it synchronously.
 *
 * The register itself is in the database (shared.partners and
 * shared.partner_links, migration 0153), edited by managers and loaded by
 * ./partner-register-store.ts. The lists here are what the migration put
 * there: the starting point, and what counts while the tables are missing.
 * Editing them changes nothing for a platform that has its tables.
 */

/**
 * paid: earns under its agreement · track: counted, never paid ·
 * manual: credited by staff (no automatic signal yet).
 */
export const PARTNER_KINDS = ['paid', 'track', 'manual'] as const;
export type PartnerTerms = (typeof PARTNER_KINDS)[number];

export interface PartnerDef {
  id: string;
  label: string;
  terms: PartnerTerms;
  /** ISO time from which visits are no longer credited; null: active. */
  inactiveSince?: string | null;
}

export type MatchType =
  | 'entry_path'
  | 'placement'
  | 'utm_source_medium'
  | 'utm_source'
  | 'landing_page'
  | 'referrer_domain';

export interface PartnerLink {
  kind: MatchType;
  /** Normalised by `linkValue`; for a placement, how it begins. */
  value: string;
  /** Only for utm_source_medium. */
  medium: string | null;
  partner: string;
  placement: string;
  /** Matched, but a person has to look at it. */
  review: string | null;
}

/** Ids are stored in leads/users/claims.partner (varchar 40); never rename. */
export const INITIAL_PARTNERS: PartnerDef[] = [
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

const link =
  (kind: MatchType) =>
  ([value, partner, placement, review]: [
    string,
    string,
    string,
    string?,
  ]): PartnerLink => ({
    kind,
    value,
    medium: null,
    partner,
    placement,
    review: review ?? null,
  });

const medium = ([value, by, partner, placement]: [
  string,
  string,
  string,
  string,
]): PartnerLink => ({
  kind: 'utm_source_medium',
  value,
  medium: by,
  partner,
  placement,
  review: null,
});

export const INITIAL_LINKS: PartnerLink[] = [
  // Partner entry routes (Wix redirects); exact case first, then any case.
  ...(
    [
      ['/Simple_Germany', 'simplegermany', 'simplegermany-cpc'],
      ['/simple_germany_blog', 'simplegermany', 'simplegermany-blog'],
      ['/simple_germany_youtube', 'simplegermany', 'simplegermany-youtube'],
      ['/globepravasi', 'globepravasi', 'globepravasi'],
      ['/vg', 'vanakkamgermany', 'vg-youtube'],
      ['/mlg', 'mylifeingermany', 'mlg-blog'],
      ['/phoebe-ig', 'phoebe', 'phoebe-instagram'],
      ['/phoebe-yt', 'phoebe', 'phoebe-youtube'],
      ['/expats', 'expatsnetwork', 'berlinexpats'],
    ] as [string, string, string][]
  ).map(link('entry_path')),
  // Widget placements that begin with …; the placement itself is stored.
  ...(
    [
      ['simplegermany', 'simplegermany', 'simplegermany'],
      ['aab', 'allaboutberlin', 'aab'],
      ['allaboutberlin', 'allaboutberlin', 'allaboutberlin'],
      ['globepravasi', 'globepravasi', 'globepravasi'],
      ['vg', 'vanakkamgermany', 'vg'],
      ['mlg', 'mylifeingermany', 'mlg'],
      ['phoebe', 'phoebe', 'phoebe'],
      ['creet', 'creet', 'creet'],
      ['refundsib', 'settleinberlin', 'refundsib'],
      ['settleinberlin', 'settleinberlin', 'settleinberlin'],
      ['png', 'philippinenurses', 'png'],
      ['afarly', 'afarly', 'afarly'],
    ] as [string, string, string][]
  ).map(link('placement')),
  // Placement by medium for sources with several channels.
  ...(
    [
      ['simplegermany', 'cpc', 'simplegermany', 'simplegermany-cpc'],
      ['simplegermany', 'blog', 'simplegermany', 'simplegermany-blog'],
      ['simplegermany', 'youtube', 'simplegermany', 'simplegermany-youtube'],
      ['phoebe', 'instagram', 'phoebe', 'phoebe-instagram'],
      ['phoebe', 'youtube', 'phoebe', 'phoebe-youtube'],
    ] as [string, string, string, string][]
  ).map(medium),
  ...(
    [
      ['simplegermany', 'simplegermany', 'simplegermany-cpc'],
      ['allaboutberlin', 'allaboutberlin', 'aab'],
      ['aab', 'allaboutberlin', 'aab'],
      ['globepravasi', 'globepravasi', 'globepravasi'],
      ['pravasi', 'globepravasi', 'globepravasi'],
      ['vg', 'vanakkamgermany', 'vg-youtube'],
      ['vanakkamgermany', 'vanakkamgermany', 'vg-youtube'],
      ['mlg', 'mylifeingermany', 'mlg-blog'],
      ['phoebe', 'phoebe', 'phoebe'],
      ['creet', 'creet', 'creet'],
      ['creed', 'creet', 'creet'],
      ['berlinexpats', 'expatsnetwork', 'berlinexpats'],
      ['stuttgartexpats', 'expatsnetwork', 'stuttgartexpats'],
      ['png', 'philippinenurses', 'png'],
      ['settleinberlin', 'settleinberlin', 'settleinberlin'],
      ['sib', 'settleinberlin', 'settleinberlin'],
      ['afarly', 'afarly', 'afarly'],
      ['expatica', 'expatica', 'expatica'],
      ['iamexpat', 'iamexpat', 'iamexpat'],
      ['projektnjemacka', 'projektnjemacka', 'projektnjemacka'],
    ] as [string, string, string][]
  ).map(link('utm_source')),
  // Partner landing pages on the site.
  ...(
    [
      ['/phoebe', 'phoebe', 'phoebe-page'],
      ['/creet', 'creet', 'creet-page'],
      ['/refundsib', 'settleinberlin', 'refundsib-page'],
    ] as [string, string, string][]
  ).map(link('landing_page')),
  // Referring websites.
  ...(
    [
      [
        'simplegermany.com',
        'simplegermany',
        'simplegermany-untagged',
        'Untagged link from simplegermany.com',
      ],
      [
        'allaboutberlin.com',
        'allaboutberlin',
        'aab-untagged',
        'Untagged link from allaboutberlin.com',
      ],
      ['iamexpat.de', 'iamexpat', 'iamexpat'],
      ['iamexpat.com', 'iamexpat', 'iamexpat'],
      ['projektnjemacka.com', 'projektnjemacka', 'projektnjemacka'],
      ['expatica.com', 'expatica', 'expatica'],
    ] as [string, string, string, string?][]
  ).map(link('referrer_domain')),
];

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

export function cleanPath(value: string | null | undefined): string {
  if (!value) return '';
  const p = value.trim().split('?')[0].split('#')[0];
  if (!p) return '';
  const withSlash = p.charAt(0) === '/' ? p : `/${p}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash;
}

export const placementKey = (v: string | null | undefined): string =>
  normaliseKey(v).replace(/-/g, '');

/** What is stored and looked up for a link of this kind; '' = not usable. */
export function linkValue(kind: MatchType, value: string): string {
  if (kind === 'entry_path') return cleanPath(value);
  if (kind === 'landing_page') return cleanPath(value).toLowerCase();
  if (kind === 'placement') return placementKey(value);
  if (kind === 'referrer_domain') return normaliseHost(value);
  return normaliseKey(value);
}

// ------------------------------------------------------------- the index

export interface PartnerRegister {
  partners: PartnerDef[];
  byId: Map<string, PartnerDef>;
  links: PartnerLink[];
  find(kind: MatchType, value: string, medium?: string): PartnerLink | null;
  /** The longest known beginning of this placement. */
  placement(value: string): PartnerLink | null;
}

const keyOf = (kind: MatchType, value: string, by?: string | null) =>
  JSON.stringify([kind, value, by || '']);

export function buildRegister(
  partners: PartnerDef[],
  links: PartnerLink[]
): PartnerRegister {
  const byKey = new Map(
    links.map((l) => [keyOf(l.kind, l.value, l.medium), l])
  );
  const anyCase = new Map(
    links
      .filter((l) => l.kind === 'entry_path')
      .map((l) => [l.value.toLowerCase(), l])
  );
  const prefixes = links
    .filter((l) => l.kind === 'placement')
    .sort((a, b) => b.value.length - a.value.length);
  return {
    partners,
    byId: new Map(partners.map((p) => [p.id, p])),
    links,
    find: (kind, value, by) =>
      byKey.get(keyOf(kind, value, by)) ??
      (kind === 'entry_path'
        ? (anyCase.get(value.toLowerCase()) ?? null)
        : null),
    placement: (value) =>
      prefixes.find((l) => value.startsWith(l.value)) ?? null,
  };
}

let current = buildRegister(INITIAL_PARTNERS, INITIAL_LINKS);

export const partnerRegister = (): PartnerRegister => current;

export function setPartnerRegister(next: PartnerRegister): void {
  current = next;
}

export function resetPartnerRegister(): void {
  current = buildRegister(INITIAL_PARTNERS, INITIAL_LINKS);
}
