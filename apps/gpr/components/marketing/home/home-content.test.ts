import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveTokens } from '../../../content/tokens';
import { PRICING_META } from '../../../content/pages/pricing';
import { PRICING_TERMS } from '../../../content/pricing-terms';
import { REVIEWS } from '../../../content/reviews';
import type { Block, RichText } from '../../../content/types';
import { homeGraph, serializeJsonLd } from '../../../lib/jsonld';
import { isLiveHref } from '../../../content/registries/links';
import { PROVENEXPERT_SEAL } from '../../../lib/third-party';
import {
  ABOUT,
  ARTICLES,
  ARTICLES_FOOTER,
  COMPANY_PENSION,
  ELIGIBILITY,
  FAQ,
  FAQ_FOOTER,
  HERO,
  HERO_TILES,
  HOME_META,
  HOME_SCHEMA,
  HOW_MUCH,
  INTRO,
  LAW_FIRM,
  MANAGED,
  QUALIFY,
  REVIEWS_SECTION,
  STAT_MICROCOPY,
  STAT_TILES,
  VIDEO,
} from './home-content';
import {
  HIW_FAQ,
  HIW_FAQ_SCHEMA,
  HIW_SECTIONS,
} from '../../../app/(marketing)/how-it-works/content';

const Q = '[' + 'Q]';

function richTexts(blocks: Block[]): RichText[] {
  const out: RichText[] = [];
  blocks.forEach((b) => {
    if (b.t === 'p') out.push(b);
    else if (b.t === 'ul' || b.t === 'ol') b.items.forEach((i) => out.push(i));
  });
  return out;
}

const HOME_BLOCKS: Block[] = [
  ...INTRO.blocks,
  ...ELIGIBILITY.blocks,
  ...MANAGED.blocks,
  ...MANAGED.after,
  ...COMPANY_PENSION.blocks,
  ...LAW_FIRM.blocks,
  ...VIDEO.blocks,
  ...QUALIFY.intro,
  ...QUALIFY.sixtyMonth,
  ...QUALIFY.rest,
  ...HOW_MUCH.blocks,
  ...ABOUT.blocks,
];
FAQ.forEach((f) => HOME_BLOCKS.push(...f.blocks));

const HIW_BLOCKS: Block[] = [];
HIW_SECTIONS.forEach((s) => {
  HIW_BLOCKS.push(...s.blocks);
  if (s.after) HIW_BLOCKS.push(...s.after);
});
HIW_FAQ.forEach((f) => HIW_BLOCKS.push(...f.blocks));

const ALL_RICH: RichText[] = [
  ...richTexts(HOME_BLOCKS),
  ...richTexts(HIW_BLOCKS),
  ...STAT_TILES.map((s) => s.caption),
  ...HERO_TILES.map((s) => s.caption),
  STAT_MICROCOPY,
  REVIEWS_SECTION.header,
  REVIEWS_SECTION.footer,
  FAQ_FOOTER,
  ARTICLES_FOOTER,
];

/** All resolved text of a block list, one line per paragraph / item. */
function textOf(blocks: Block[]): string {
  return resolveTokens(
    blocks
      .flatMap((b) => (b.t === 'h3' ? [b.x] : richTexts([b]).map((r) => r.x)))
      .join('\n')
  );
}

/** Link text → href of every link in a block list. */
function links(blocks: Block[]): Record<string, string | undefined> {
  return Object.fromEntries(
    richTexts(blocks).flatMap((r) =>
      (r.sp || []).filter((s) => s.k === 'a').map((s) => [s.x, s.href])
    )
  );
}

function faqText(q: string): string {
  const item = FAQ.find((f) => f.q === q);
  expect(item, q).toBeDefined();
  return textOf(item!.blocks);
}

describe('homepage + how-it-works copy', () => {
  it('resolves every token reference and carries no Q marker', () => {
    ALL_RICH.forEach((r) => {
      const text = resolveTokens(r.x);
      expect(text).not.toContain('{{');
      expect(text).not.toContain(Q);
    });
    STAT_TILES.forEach((s) => {
      expect(resolveTokens(s.figure)).not.toContain('{{');
      expect(s.caption.x.length).toBeGreaterThan(0);
    });
    expect(HOME_META.description).not.toContain('{{');
    expect(HOME_META.ogDescription).not.toContain('{{');
  });

  it('finds every link / bold span in the resolved text', () => {
    ALL_RICH.forEach((r) => {
      const text = resolveTokens(r.x);
      (r.sp || []).forEach((sp) => {
        expect(text, `span "${sp.x}" in "${text.slice(0, 60)}"`).toContain(
          sp.x
        );
      });
    });
  });

  it('carries the figures the sheet marks as quarterly', () => {
    expect(HOME_META.description).toContain('€11,351');
    expect(HOME_META.ogDescription).toContain('more than three quarters');
    expect(resolveTokens(STAT_TILES[1].figure)).toBe('78.0% within 90 days');
    expect(resolveTokens(REVIEWS_SECTION.header.x)).toContain(
      '4.98 out of 5 on ProvenExpert, based on 1,380+ reviews, including reviews aggregated from three other sources (checked 30 December 2026)'
    );
    expect(textOf(MANAGED.blocks)).toContain('35 days');
  });

  it('has the sheet counts: 3 bullets, 1 hero tile, 3 calculator tiles, 10 + 8 FAQs, 10 reviews, 3 articles', () => {
    expect(HERO.bullets).toHaveLength(3);
    expect(HERO.bullets[2]).toContain('including VAT');
    expect(HERO_TILES).toHaveLength(1);
    expect(STAT_TILES).toHaveLength(3);
    expect(FAQ).toHaveLength(10);
    expect(HIW_FAQ).toHaveLength(8);
    expect(HIW_FAQ_SCHEMA).toHaveLength(8);
    expect(REVIEWS).toHaveLength(10);
    expect(ARTICLES).toHaveLength(3);
  });

  it('builds the home graph with the ATLAES organisation', () => {
    const g = homeGraph(HOME_SCHEMA);
    const org = g['@graph'][0] as Record<string, unknown>;
    expect(org['@type']).toBe('Organization');
    expect(org.legalName).toBe('ATLAES GmbH');
    expect(org.vatID).toBe('DE352845957');
    expect(org.foundingDate).toBe('2022');
    const json = serializeJsonLd(g);
    expect(json).not.toContain('{{');
    expect(json).not.toContain(Q);
  });
});

/** Homepage handover, 30 December 2026. */
describe('homepage handover 30 December 2026', () => {
  const page = readFileSync(new URL('./HomePage.tsx', import.meta.url), 'utf8');
  const hero = readFileSync(new URL('./HomeHero.tsx', import.meta.url), 'utf8');
  const qualify = [...QUALIFY.intro, ...QUALIFY.sixtyMonth, ...QUALIFY.rest];
  const GUIDE = '/post/how-to-get-a-german-pension-refund';
  const WAITING = '/post/german-pension-refund-waiting-period';

  it('keeps the title, the hero line and one H1', () => {
    expect(HOME_META.title).toBe(
      'German Pension Refund | Fast, Secure & Trusted'
    );
    expect(HERO.display).toBe('Get Your German Pension Refund');
    expect(INTRO.h1).toBe('German Pension Refund');
    expect((page + hero).match(/<h1\b/g)).toHaveLength(1);
  });

  it('01 opens with the answer and carries no figures', () => {
    expect(INTRO.answer).toBe(
      'A German pension refund lets eligible former employees reclaim the pension contributions deducted from their pay. Whether you qualify depends on your citizenship, where you live and your pension insurance record.'
    );
    expect(textOf(INTRO.blocks)).not.toMatch(/€|%|\d+ days/);
  });

  it('the hero shows the rating only', () => {
    expect(resolveTokens(HERO_TILES[0].figure)).toBe('4.98/5');
    expect(resolveTokens(HERO_TILES[0].caption.x)).toBe(
      '1,380+ reviews on ProvenExpert, including reviews from three other sources, checked 30 December 2026'
    );
  });

  it('02 carries the "When can I apply?" block and its links', () => {
    expect(textOf(ELIGIBILITY.blocks.slice(1, 4))).toBe(
      [
        'When can I apply?',
        'For most refunds before retirement age, you need to wait 24 full calendar months after your last relevant compulsory pension insurance ends. Depending on your citizenship, you may also need fewer than 60 months of German pension contributions.',
        'For example, if December 2024 was your last month of compulsory pension insurance in Germany and no later insurance restarted the waiting period, you can apply from 1 January 2027 if you meet the other conditions.',
      ].join('\n')
    );
    expect(links(ELIGIBILITY.blocks)).toEqual({
      '24 full calendar months': WAITING,
      'fewer than 60 months of German pension contributions': '#do-i-qualify',
      'Check your eligibility and estimate your refund': '/refund-calculator',
      'complete refund guide': GUIDE,
      'frequently asked questions': '/faqs',
    });
    expect(page).toContain('id="do-i-qualify"');
  });

  it('03 is "How we handle your claim"', () => {
    expect(MANAGED.h2).toBe('How we handle your claim');
  });

  it('07 has the three published bullets, the country list and Japan', () => {
    const list = QUALIFY.intro.find((b) => b.t === 'ul');
    expect(textOf([list!]).split('\n')).toEqual([
      'You do not hold German, EU/EEA, Swiss or UK citizenship.',
      'You currently live outside the EU and the UK.',
      'At least 24 full calendar months have passed since your last period of compulsory pension insurance ended in Germany, another EU country, the UK, Türkiye or a successor state of former Yugoslavia.',
    ]);
    const text = textOf(qualify);
    expect(text).toContain(
      'Citizens of the USA, India, Australia, Canada, Brazil, Albania, Moldova, North Macedonia, The Philippines, South Korea, and Uruguay can generally only claim'
    );
    expect(text).toContain('Japanese citizens currently living in Japan');
    expect(links(qualify)).toMatchObject({
      '24 full calendar months': WAITING,
      'Japanese citizens': '/japan',
      'Israeli citizens': '/israel',
      'former Yugoslav states': '/former-yugoslavia',
      'View all country guides (A–Z)': '/rules-by-country',
      'complete refund guide': GUIDE,
    });
  });

  it('renders every homepage link as a real link', () => {
    const dark = Object.values(links(HOME_BLOCKS)).filter(
      (href) => !href || !isLiveHref(href)
    );
    expect(dark).toEqual([]);
  });

  it('calls the guide "complete refund guide" in body copy', () => {
    const names = richTexts(HOME_BLOCKS)
      .flatMap((r) => r.sp || [])
      .filter((s) => s.href === GUIDE)
      .map((s) => s.x);
    expect(names).toHaveLength(3);
    expect(new Set(names)).toEqual(new Set(['complete refund guide']));
  });

  it('08 and the amount FAQ share the November review figures', () => {
    const sentence =
      'In November 2026, we reviewed the refunds paid into escrow for our clients that year. The average gross refund was €11,351, with a median of €9,602.';
    const amount = faqText('What is the average German refund amount?');
    expect(textOf(HOW_MUCH.blocks)).toContain(sentence);
    expect(amount).toContain(sentence);
    expect(amount).toContain(
      'Across all nationalities, our records include completed refunds ranging from under €200 to over €77,000.'
    );
    expect(textOf(HOME_BLOCKS)).not.toContain('47,000');
  });

  it('the timing FAQ measures to escrow and links the methodology', () => {
    const q = 'Will my refund arrive faster with your service?';
    expect(faqText(q)).toContain(
      'In our November 2026 review of 300 completed refunds, 234 (78.0%) reached our partner law firm’s escrow account within 90 days of complete submission. The median was 35 days.\nThe transfer from escrow to your bank account follows afterwards.'
    );
    expect(links(FAQ.find((f) => f.q === q)!.blocks)).toEqual({
      'See the full processing-time data and methodology →':
        '/german-pension-refund-processing-time',
    });
  });

  /** Markup addendum, 30 December 2026 (latest; replaces the FAQ markup). */
  it('publishes one Organization, WebSite, Service and WebPage, no FAQPage', () => {
    const nodes = homeGraph(HOME_SCHEMA)['@graph'];
    const base = 'https://www.germanypensionrefund.com/#';
    expect(nodes.map((n) => [n['@type'], n['@id']])).toEqual([
      ['Organization', base + 'organization'],
      ['WebSite', base + 'website'],
      ['Service', base + 'service'],
      ['WebPage', base + 'webpage'],
    ]);
    const [org, site, service, web] = nodes;
    expect(org).toMatchObject({
      foundingDate: '2022',
      logo: {
        url: 'https://www.germanypensionrefund.com/marketing/gpr-logo.png',
      },
    });
    expect(site.publisher).toEqual({ '@id': base + 'organization' });
    // 2015 is service history, not a verified website publication date
    expect(site).not.toHaveProperty('datePublished');
    expect(service.provider).toEqual({ '@id': base + 'organization' });
    expect(service.description).toContain('offered since 2015');
    expect(web).toEqual({
      '@type': 'WebPage',
      '@id': base + 'webpage',
      url: 'https://www.germanypensionrefund.com/',
      name: HOME_META.title,
      inLanguage: 'en',
      isPartOf: { '@id': base + 'website' },
      publisher: { '@id': base + 'organization' },
      mainEntity: { '@id': base + 'service' },
    });
    expect(FAQ).toHaveLength(10);
    expect(page).toContain('items={FAQ}');
  });

  it('keeps refund, timing and review figures out of the home graph', () => {
    const json = serializeJsonLd(homeGraph(HOME_SCHEMA));
    expect(json).not.toMatch(
      /FAQPage|AggregateRating|"Product"|BreadcrumbList|three quarters|most recent|11,351|9,602|1,380|4\.98/
    );
    // the fee comes from the pricing terms and matches the pricing page
    const { rate, cap } = PRICING_TERMS;
    expect(json).toContain(`${rate} of the refund, capped at ${cap}`);
    expect(PRICING_META.description).toContain(
      `${rate} of your refund, capped at ${cap}`
    );
  });

  it('asks the ProvenExpert seal for the badge without rating markup', () => {
    expect(PROVENEXPERT_SEAL.googleStars).toBe(false);
    expect(PROVENEXPERT_SEAL.showReviews).toBe(true);
  });
});
