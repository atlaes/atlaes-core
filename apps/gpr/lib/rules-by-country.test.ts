/**
 * Rules by Country handover (Johannes, 30 Dec 2026): the A–Z directory, the
 * list it shares with the footer, header shortcuts, breadcrumbs, the five
 * old URLs and the sitemap.
 */
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import footerSource from '@/components/marketing/layout/SiteFooter.tsx?raw';
import directorySource from '@/app/(marketing)/rules-by-country/page.tsx?raw';
import { FORMER_YUGOSLAVIA } from '@/content/pages/former-yugoslavia';
import { OTHER_COUNTRIES } from '@/content/pages/other-countries';
import { CALC_RULES } from '@/content/pages/refund-calculator';
import {
  DIRECTORY_CRUMBS,
  DIRECTORY_HERO,
  DIRECTORY_META,
} from '@/content/pages/rules-by-country';
import {
  countryCrumbs,
  countryDirectory,
  countryDirectoryGroups,
  countryHref,
  directoryLabel,
  GENERATED_COUNTRY_SLUGS,
  HEADER_COUNTRY_SHORTCUTS,
} from '@/content/registries/countries';
import { isLiveHref } from '@/content/registries/links';
import { HEADER_NAV } from '@/content/site';
import { directoryPageGraph } from './jsonld';

const require = createRequire(import.meta.url);
const nextConfig = require('../next.config.js');

/** The handover's table: group → [link text, destination, audience note]. */
const TABLE: Record<string, Array<[string, string, string?]>> = {
  'A–C': [
    ['Albania', '/albania'],
    ['Argentina', '/argentina'],
    ['Australia', '/australia'],
    ['Bosnia and Herzegovina', '/former-yugoslavia#bosnia-herzegovina'],
    ['Brazil', '/brazil'],
    ['Canada', '/canada'],
    ['Chile', '/chile'],
    ['China', '/china'],
  ],
  'D–M': [
    ['Egypt', '/egypt'],
    ['India', '/india'],
    ['Indonesia', '/indonesia', 'Citizens and residents'],
    ['Israel', '/israel'],
    ['Japan', '/japan'],
    ['Kosovo', '/former-yugoslavia#kosovo'],
    ['Mexico', '/mexico'],
    ['Moldova', '/moldova'],
    ['Montenegro', '/former-yugoslavia#montenegro'],
    ['Morocco', '/morocco'],
  ],
  'N–S': [
    ['New Zealand', '/new-zealand'],
    ['Nigeria', '/nigeria'],
    ['North Macedonia', '/north-macedonia'],
    ['Pakistan', '/pakistan'],
    ['Philippines', '/thephilippines'],
    ['Russia', '/russia'],
    ['Serbia', '/former-yugoslavia#serbia'],
    ['Singapore', '/singapore', 'For residents'],
    ['South Africa', '/south-africa'],
    ['South Korea', '/southkorea'],
  ],
  'T–Z': [
    ['Thailand', '/thailand'],
    ['Tunisia', '/tunisia'],
    ['Türkiye', '/turkey'],
    ['Ukraine', '/ukraine'],
    ['United Arab Emirates (UAE)', '/uae', 'For residents'],
    ['United States (USA)', '/usa'],
    ['Uruguay', '/uruguay'],
    ['Vietnam', '/vietnam'],
  ],
};

describe('A–Z directory', () => {
  it('lists the 36 names of the handover in four groups', () => {
    const groups = countryDirectoryGroups();
    expect(groups.map((g) => g.label)).toEqual(Object.keys(TABLE));
    groups.forEach((g) =>
      expect(
        g.countries.map((c) => [
          directoryLabel(c),
          countryHref(c),
          c.audienceNote,
        ])
      ).toEqual(TABLE[g.label].map(([l, h, n]) => [l, h, n]))
    );
    // No country falls between two groups.
    expect(groups.flatMap((g) => g.countries)).toEqual(countryDirectory());
    expect(countryDirectory()).toHaveLength(36);
  });

  it('links 33 guide pages, all live', () => {
    const hrefs = countryDirectory().map(countryHref);
    expect(hrefs.filter((h) => !isLiveHref(h))).toEqual([]);
    expect(new Set(hrefs.map((h) => h.split('#')[0])).size).toBe(33);
    const ids = FORMER_YUGOSLAVIA.sections.map((s) => s.id);
    hrefs
      .filter((h) => h.includes('#'))
      .forEach((h) => expect(ids).toContain(h.split('#')[1]));
  });

  it('shares its list with the footer', () => {
    expect(footerSource).toContain('countryDirectory().map(');
    expect(directorySource).toContain('countryDirectoryGroups().map(');
    expect(footerSource).not.toMatch(/†|FOOTNOTE/);
  });

  it('links "India", not the start of "Indian"', () => {
    const p = DIRECTORY_HERO.blocks[1];
    const india = p.t === 'p' ? p.sp?.[0] : undefined;
    expect(india).toMatchObject({ x: 'India', href: '/india' });
    expect(p.t === 'p' && p.x).toContain(
      (india?.after || '') + india?.x + '. The UAE guide'
    );
  });
});

describe('header', () => {
  it('links the directory and keeps the shortcut order', () => {
    expect(HEADER_NAV.find((i) => i.dropdown)).toMatchObject({
      label: 'Rules by Country',
      href: '/rules-by-country',
    });
    expect(HEADER_COUNTRY_SHORTCUTS.map((s) => [s.label, s.href])).toEqual([
      ['All country guides (A–Z)', '/rules-by-country'],
      ['India', '/india'],
      ['USA', '/usa'],
      ['Canada', '/canada'],
      ['Australia', '/australia'],
      ['Philippines', '/thephilippines'],
      ['Brazil', '/brazil'],
      ['Pakistan', '/pakistan'],
    ]);
    expect(HEADER_COUNTRY_SHORTCUTS.filter((s) => !isLiveHref(s.href))).toEqual(
      []
    );
  });
});

describe('breadcrumbs', () => {
  const parents = [
    { label: 'Home', href: '/' },
    { label: 'Rules by Country', href: '/rules-by-country' },
  ];

  it('lead every guide back to the directory', () => {
    GENERATED_COUNTRY_SLUGS.forEach((slug) => {
      const crumbs = countryCrumbs(slug, '');
      expect(crumbs.slice(0, 2)).toEqual(parents);
      expect(crumbs[2].href).toBe('/' + slug);
      expect(crumbs[2].label).not.toBe('');
    });
    [FORMER_YUGOSLAVIA, OTHER_COUNTRIES].forEach((page) => {
      expect(page.crumbs.slice(0, 2)).toEqual(parents);
      expect(page.crumbs[2].href).toBe(page.path);
    });
  });

  it('directory: structured data equals the visible trail', () => {
    expect(DIRECTORY_CRUMBS).toEqual(parents);
    const g = directoryPageGraph({
      path: '/rules-by-country',
      name: DIRECTORY_HERO.h1,
      description: DIRECTORY_META.description,
      breadcrumbs: DIRECTORY_CRUMBS.map((c) => ({
        name: c.label,
        path: c.href,
      })),
    });
    const list = g['@graph'].find((n) => n['@type'] === 'BreadcrumbList');
    expect(list?.itemListElement).toEqual([
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: 'https://www.germanypensionrefund.com/',
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Rules by Country',
        item: 'https://www.germanypensionrefund.com/rules-by-country',
      },
    ]);
  });
});

describe('connected pages', () => {
  it('/other-countries opens with the directory link', () => {
    expect(OTHER_COUNTRIES.h1).toBe(
      'German Pension Refunds Without a 60-Month Limit'
    );
    expect(OTHER_COUNTRIES.hero[0]).toMatchObject({
      x: 'Looking for your country? View all country guides (A–Z)',
      sp: [{ href: '/rules-by-country' }],
    });
    expect(OTHER_COUNTRIES.hero[1]).toMatchObject({
      x: expect.stringMatching(
        /^If no special citizenship rule .* contributions\. This includes citizens of China/
      ),
    });
  });

  it('calculator: 21 country links, then the directory link', () => {
    const blocks = CALC_RULES.sections[0].blocks;
    expect(blocks[0]).toMatchObject({
      x: 'Your citizenship and where you live can affect whether you qualify. These guides explain the rules for each country.',
    });
    expect(blocks[1].t === 'p' && blocks[1].sp).toHaveLength(21);
    expect(blocks[2]).toMatchObject({
      x: 'View all country guides (A–Z)',
      sp: [{ href: '/rules-by-country' }],
    });
  });
});

describe('old URLs and sitemap', () => {
  afterEach(() => vi.unstubAllEnvs());

  const OLD: Record<string, string> = {
    '/indinesia': '/indonesia',
    '/bosnia-herzegovina': '/former-yugoslavia#bosnia-herzegovina',
    '/kosovo': '/former-yugoslavia#kosovo',
    '/montenegro': '/former-yugoslavia#montenegro',
    '/serbia': '/former-yugoslavia#serbia',
  };

  it('redirects the five old URLs once, permanently', async () => {
    const redirects: Array<{
      source: string;
      destination: string;
      permanent: boolean;
    }> = await nextConfig.redirects();
    const sources = redirects.map((r) => r.source);
    Object.entries(OLD).forEach(([source, destination]) => {
      expect(redirects.filter((r) => r.source === source)).toEqual([
        { source, destination, permanent: true },
      ]);
      expect(sources).not.toContain(destination.split('#')[0]);
    });
  });

  it('sitemap: every indexable page once, production host only', async () => {
    vi.stubEnv('NEXT_PUBLIC_NOINDEX', '');
    const urls = sitemap().map((e) => e.url);
    const host = 'https://www.germanypensionrefund.com';
    expect(new Set(urls).size).toBe(urls.length);
    urls.forEach((u) => {
      expect(u.startsWith(host + '/')).toBe(true);
      expect(u).not.toContain('#');
    });
    // Exactly the marketing routes that are not noindex.
    const pages = import.meta.glob('../app/*marketing*/**/page.tsx', {
      eager: true,
      query: '?raw',
      import: 'default',
    }) as Record<string, string>;
    const expected = Object.entries(pages)
      .filter(([, source]) => !/index: false/.test(source))
      .map(([file]) =>
        file.replace('../app/(marketing)', '').replace(/\/page\.tsx$/, '')
      )
      .filter((path) => !path.includes('['))
      .concat(GENERATED_COUNTRY_SLUGS.map((slug) => '/' + slug))
      .map((path) => host + (path || '/'));
    expect(urls.slice().sort()).toEqual(expected.sort());
    const redirects: Array<{ source: string }> = await nextConfig.redirects();
    redirects.forEach((r) => expect(urls).not.toContain(host + r.source));
    expect(robots().sitemap).toBe(host + '/sitemap.xml');
  });

  it('test hosts stay out of search', () => {
    vi.stubEnv('NEXT_PUBLIC_NOINDEX', '1');
    expect(sitemap()).toEqual([]);
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
  });
});
