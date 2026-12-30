/**
 * Country registry — drives the A–Z directory (/rules-by-country), the
 * footer country index, `generateStaticParams` for the country template and
 * the go-live cascade (a country becomes a link everywhere the moment
 * `live` flips to true). The header shortcuts are a list of their own
 * (`HEADER_COUNTRY_SHORTCUTS`).
 *
 * `live` is true only when the page's route exists in this repo. The
 * fifteen September 2026 pages and the seventeen August 2026 pages (USA,
 * India, …; archetype `august`) render from `content/countries/<slug>.ts`;
 * /former-yugoslavia and /other-countries still live on the Wix site and
 * ship dark here until their pages are built.
 */
import type { CountryArchetype } from '../types';

export interface CountryEntry {
  /** URL slug without leading slash. Live-site slugs are kept verbatim. */
  slug: string;
  /** Display name (breadcrumb of the guide). */
  name: string;
  /** Link text in the A–Z directory and the footer, where it differs. */
  directoryLabel?: string;
  /** Who the guide is for, shown beside the link in the A–Z directory. */
  audienceNote?: string;
  /** "Ukrainian", "Singapore" (residence pages use the country name). */
  demonym: string;
  flag: string;
  /** Route exists in this repo (page under app/(marketing)). */
  live: boolean;
  /** Archetype of the generated page (September 2026 set, or `august`). */
  archetype?: CountryArchetype;
  /**
   * Footer entries that point at a combined page (the four ex-Yugoslav
   * states → /former-yugoslavia#<slug>). The entry keeps its own slug for
   * the 301 map and the anchor.
   */
  combinedInto?: string;
}

export const COUNTRIES: CountryEntry[] = [
  // --- August 2026 set (rendered by app/(marketing)/[country]) -----------
  {
    slug: 'albania',
    name: 'Albania',
    demonym: 'Albanian',
    flag: '🇦🇱',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'australia',
    name: 'Australia',
    demonym: 'Australian',
    flag: '🇦🇺',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'bosnia-herzegovina',
    name: 'Bosnia and Herzegovina',
    demonym: 'Bosnian',
    flag: '🇧🇦',
    live: false,
    combinedInto: 'former-yugoslavia',
  },
  {
    slug: 'brazil',
    name: 'Brazil',
    demonym: 'Brazilian',
    flag: '🇧🇷',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'canada',
    name: 'Canada',
    demonym: 'Canadian',
    flag: '🇨🇦',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'chile',
    name: 'Chile',
    demonym: 'Chilean',
    flag: '🇨🇱',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'india',
    name: 'India',
    demonym: 'Indian',
    flag: '🇮🇳',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'israel',
    name: 'Israel',
    demonym: 'Israeli',
    flag: '🇮🇱',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'japan',
    name: 'Japan',
    demonym: 'Japanese',
    flag: '🇯🇵',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'kosovo',
    name: 'Kosovo',
    demonym: 'Kosovar',
    flag: '🇽🇰',
    live: false,
    combinedInto: 'former-yugoslavia',
  },
  {
    slug: 'moldova',
    name: 'Moldova',
    demonym: 'Moldovan',
    flag: '🇲🇩',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'montenegro',
    name: 'Montenegro',
    demonym: 'Montenegrin',
    flag: '🇲🇪',
    live: false,
    combinedInto: 'former-yugoslavia',
  },
  {
    slug: 'morocco',
    name: 'Morocco',
    demonym: 'Moroccan',
    flag: '🇲🇦',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'north-macedonia',
    name: 'North Macedonia',
    demonym: 'North Macedonian',
    flag: '🇲🇰',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'thephilippines',
    name: 'The Philippines',
    directoryLabel: 'Philippines',
    demonym: 'Filipino',
    flag: '🇵🇭',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'serbia',
    name: 'Serbia',
    demonym: 'Serbian',
    flag: '🇷🇸',
    live: false,
    combinedInto: 'former-yugoslavia',
  },
  {
    slug: 'southkorea',
    name: 'South Korea',
    demonym: 'South Korean',
    flag: '🇰🇷',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'tunisia',
    name: 'Tunisia',
    demonym: 'Tunisian',
    flag: '🇹🇳',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'turkey',
    name: 'Türkiye',
    demonym: 'Turkish',
    flag: '🇹🇷',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'uruguay',
    name: 'Uruguay',
    demonym: 'Uruguayan',
    flag: '🇺🇾',
    live: true,
    archetype: 'august',
  },
  {
    slug: 'usa',
    name: 'USA',
    directoryLabel: 'United States (USA)',
    demonym: 'US',
    flag: '🇺🇸',
    live: true,
    archetype: 'august',
  },
  // --- September 2026 set (rendered by app/(marketing)/[country]) --------
  {
    slug: 'argentina',
    name: 'Argentina',
    demonym: 'Argentine',
    flag: '🇦🇷',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'china',
    name: 'China',
    demonym: 'Chinese',
    flag: '🇨🇳',
    live: true,
    archetype: 'citizenship-60-first',
  },
  {
    slug: 'egypt',
    name: 'Egypt',
    demonym: 'Egyptian',
    flag: '🇪🇬',
    live: true,
    archetype: 'citizenship-60-first',
  },
  {
    slug: 'indonesia',
    name: 'Indonesia',
    audienceNote: 'Citizens and residents',
    demonym: 'Indonesian',
    flag: '🇮🇩',
    live: true,
    archetype: 'hybrid',
  },
  {
    slug: 'mexico',
    name: 'Mexico',
    demonym: 'Mexican',
    flag: '🇲🇽',
    live: true,
    archetype: 'citizenship-60-first',
  },
  {
    slug: 'new-zealand',
    name: 'New Zealand',
    demonym: 'New Zealand',
    flag: '🇳🇿',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'nigeria',
    name: 'Nigeria',
    demonym: 'Nigerian',
    flag: '🇳🇬',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'pakistan',
    name: 'Pakistan',
    demonym: 'Pakistani',
    flag: '🇵🇰',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'russia',
    name: 'Russia',
    demonym: 'Russian',
    flag: '🇷🇺',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'singapore',
    name: 'Singapore',
    audienceNote: 'For residents',
    demonym: 'Singapore',
    flag: '🇸🇬',
    live: true,
    archetype: 'residence',
  },
  {
    slug: 'south-africa',
    name: 'South Africa',
    demonym: 'South African',
    flag: '🇿🇦',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'thailand',
    name: 'Thailand',
    demonym: 'Thai',
    flag: '🇹🇭',
    live: true,
    archetype: 'citizenship-60-first',
  },
  {
    slug: 'uae',
    name: 'UAE',
    directoryLabel: 'United Arab Emirates (UAE)',
    audienceNote: 'For residents',
    demonym: 'UAE',
    flag: '🇦🇪',
    live: true,
    archetype: 'residence',
  },
  {
    slug: 'ukraine',
    name: 'Ukraine',
    demonym: 'Ukrainian',
    flag: '🇺🇦',
    live: true,
    archetype: 'citizenship',
  },
  {
    slug: 'vietnam',
    name: 'Vietnam',
    demonym: 'Vietnamese',
    flag: '🇻🇳',
    live: true,
    archetype: 'citizenship-60-first',
  },
  // --- combined / catch-all pages (not in the A–Z directory) ------------
  {
    slug: 'former-yugoslavia',
    name: 'Former Yugoslavia',
    demonym: 'ex-Yugoslav',
    flag: '',
    live: true,
  },
  {
    slug: 'other-countries',
    name: 'General rules for other countries',
    demonym: '',
    flag: '',
    live: true,
  },
];

/** Slugs that render from `content/countries/<slug>.ts`. */
export const GENERATED_COUNTRY_SLUGS: string[] = COUNTRIES.filter(
  (c) => c.archetype !== undefined
).map((c) => c.slug);

export function findCountry(slug: string): CountryEntry | undefined {
  return COUNTRIES.find((c) => c.slug === slug);
}

/** Path of a country entry, honouring combined pages. */
export function countryHref(c: CountryEntry): string {
  return c.combinedInto ? `/${c.combinedInto}#${c.slug}` : `/${c.slug}`;
}

/**
 * Whether the target page of an entry exists. For a combined entry that
 * is the combined page's own `live` flag.
 */
export function countryIsLive(c: CountryEntry): boolean {
  if (!c.combinedInto) return c.live;
  const target = findCountry(c.combinedInto);
  return target ? target.live : false;
}

/** The A–Z directory page; middle breadcrumb of every guide. */
export const COUNTRY_DIRECTORY = {
  path: '/rules-by-country',
  label: 'Rules by Country',
  linkText: 'All country guides (A–Z)',
} as const;

/** Link text of a country in the directory and the footer. */
export function directoryLabel(c: CountryEntry): string {
  return c.directoryLabel || c.name;
}

/**
 * Every country with a guide of its own or a section of a combined page,
 * A–Z by link text. The directory page and the footer both render this
 * list, so a new guide in the registry appears in both.
 */
export function countryDirectory(): CountryEntry[] {
  return COUNTRIES.filter((c) => c.archetype || c.combinedInto).sort((a, b) =>
    directoryLabel(a).localeCompare(directoryLabel(b), 'en', {
      sensitivity: 'base',
    })
  );
}

export interface CountryDirectoryGroup {
  /** "A–C". */
  label: string;
  countries: CountryEntry[];
}

/** First letters of the four directory groups. */
const DIRECTORY_GROUPS: Array<[string, string]> = [
  ['A', 'C'],
  ['D', 'M'],
  ['N', 'S'],
  ['T', 'Z'],
];

export function countryDirectoryGroups(): CountryDirectoryGroup[] {
  const all = countryDirectory();
  return DIRECTORY_GROUPS.map(([from, to]) => ({
    label: `${from}–${to}`,
    countries: all.filter((c) => {
      const first = directoryLabel(c).charAt(0).toUpperCase();
      return first >= from && first <= to;
    }),
  }));
}

/**
 * Header shortcuts under "Rules by Country", same order on desktop and in
 * the phone menu (handover 30 Dec 2026). Short labels are for the
 * navigation only.
 */
export const HEADER_COUNTRY_SHORTCUTS: Array<{
  label: string;
  href: string;
}> = [
  { label: COUNTRY_DIRECTORY.linkText, href: COUNTRY_DIRECTORY.path },
  { label: 'India', href: '/india' },
  { label: 'USA', href: '/usa' },
  { label: 'Canada', href: '/canada' },
  { label: 'Australia', href: '/australia' },
  { label: 'Philippines', href: '/thephilippines' },
  { label: 'Brazil', href: '/brazil' },
  { label: 'Pakistan', href: '/pakistan' },
];

/** Home → Rules by Country → the guide itself. */
export function countryCrumbs(
  slug: string,
  fallbackLabel: string
): Array<{ label: string; href: string }> {
  const country = findCountry(slug);
  return [
    { label: 'Home', href: '/' },
    { label: COUNTRY_DIRECTORY.label, href: COUNTRY_DIRECTORY.path },
    { label: country ? country.name : fallbackLabel, href: '/' + slug },
  ];
}
