/**
 * The complete guide (handover of 30 December 2026): the checks of the
 * client's `test.mjs` against the file in the repo, and the page built
 * from it.
 */
import React from 'react';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import guide, {
  GUIDE_ANCHOR_ALIASES,
  GUIDE_BODY_HTML as body,
  GUIDE_COVER,
  GUIDE_TIMING_HTML,
} from '@/content/articles/how-to-get-a-german-pension-refund';
import { articles } from '@/content/articles';
import { isLiveHref, LINKS } from '@/content/registries/links';
import { resolveTokens, t } from '@/content/tokens';
import { ArticlePage } from '@/components/marketing/article/ArticlePage';
import {
  GuidePage,
  guideMetadata,
} from '@/components/marketing/article/GuidePage';
import { prepareGuide } from './guide-html';

// The test build needs React in scope; Next.js adds it by itself.
vi.stubGlobal('React', React);

const root = join(__dirname, '..');
const URL_ = `https://www.germanypensionrefund.com${guide.path}`;
const page = renderToStaticMarkup(React.createElement(GuidePage));
const count = (s: string, re: RegExp) => (s.match(re) || []).length;
const all = (s: string, re: RegExp) => [...s.matchAll(re)].map((m) => m[1]);
/** Visible words, in order. */
const words = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

describe('the checked-in file', () => {
  it('is what the generated module holds', () => {
    // Differs? node scripts/build-guides.mjs --only how-to-get-a-german-pension-refund
    expect(body).toBe(
      readFileSync(
        join(root, 'content/articles/how-to-get-a-german-pension-refund.html'),
        'utf8'
      )
    );
  });

  it('is the client’s file, byte for byte', () => {
    expect(createHash('sha256').update(body).digest('hex')).toBe(
      '650ba4b15ca18ed68b28d962ab88926b5dc7016c38c05412529a5439cc4e2d88'
    );
  });

  it('has the announced parts', () => {
    const ids = all(body, / id="([^"]+)"/g);
    const links = all(body, /href="#([^"]+)"/g);
    expect(new Set(ids).size).toBe(ids.length);
    expect(links).toHaveLength(40);
    expect(links.filter((l) => !ids.includes(l))).toEqual([]);
    expect(count(body, /<h2 /g)).toBe(33);
    expect(count(body, /<h3 /g)).toBe(66);
    expect(count(body, /<table>/g)).toBe(2);
    expect(count(body, /data-gpr-widget="refund-calculator"/g)).toBe(1);
    expect(count(body, /data-placement="cornerstone"/g)).toBe(1);
    expect(count(body, /data-gpr-stat="timing"/g)).toBe(1);
    const nav = body.match(/<nav[\s\S]*?<\/nav>/)![0];
    expect(all(nav, /href="#([^"]+)"/g)).toEqual([
      'ch75n903590',
      '71ql429222',
      'y8odr8630',
      'zyky58725',
      'i15ls8807',
      'i26kv8953',
      'jibmp9079',
      'gxzin9277',
      'ki5ea8658',
    ]);
  });

  it('holds nothing that runs, and nothing but known tags and attributes', () => {
    expect(body).not.toMatch(
      /<script|<iframe|<object|<embed|<form|<style|<h1|utm_|new\.germanypensionrefund/i
    );
    expect(body).not.toMatch(/\son[a-z]+\s*=|javascript:|data:text/i);
    expect([...new Set(all(body, /<([a-z0-9]+)/gi))].sort()).toEqual([
      'a',
      'div',
      'em',
      'h2',
      'h3',
      'li',
      'nav',
      'ol',
      'p',
      'strong',
      'table',
      'tbody',
      'td',
      'th',
      'thead',
      'tr',
      'ul',
    ]);
    const attrs = all(body.replace(/"[^"]*"/g, '""'), /\s([a-z-]+)=""/g);
    expect([...new Set(attrs)].sort()).toEqual([
      'aria-labelledby',
      'data-gpr-stat',
      'data-gpr-widget',
      'data-placement',
      'href',
      'id',
      'rel',
      'scope',
      'target',
    ]);
    for (const href of all(body, /href="([^"]*)"/g)) {
      expect(href).toMatch(/^(https:\/\/|\/(?!\/)|#)/);
    }
  });

  it('opens outside links in a new tab and links only to live pages', () => {
    for (const [tag, href] of body.matchAll(/<a href="([^"]*)"[^>]*>/g)) {
      const outside = href.startsWith('https://');
      expect(tag.includes('target="_blank" rel="noopener noreferrer"')).toBe(
        outside
      );
      if (href.startsWith('/'))
        expect([href, isLiveHref(href)]).toEqual([href, true]);
    }
  });

  it('states the current fee and contribution ceiling', () => {
    expect(body).toContain('is 9.75% of your refund, capped at €2,500');
    expect(body).toContain(
      `It is ${t('STAT-2026.ceiling2026')} a month in 2026`
    );
  });
});

describe('figures', () => {
  it('fills the timing paragraph with the client’s words and the central values', () => {
    const supplied = body.match(
      /<p data-gpr-stat="timing">([\s\S]*?)<\/p>/
    )![1];
    expect(resolveTokens(GUIDE_TIMING_HTML)).toBe(supplied);
    // No figure is typed into the paragraph itself.
    expect(words(GUIDE_TIMING_HTML.replace(/\{\{.*?\}\}/g, ''))).not.toMatch(
      /\d/
    );
    expect(t('M-12.pctRounded')).toBe(
      Math.round(parseFloat(t('M-12.pct'))) + '%'
    );
  });

  it('shows an updated release, not the supplied starting values', () => {
    const { before, after } = prepareGuide(body, {
      timingHtml: 'New release',
      aliases: {},
    });
    expect(after).toContain('data-gpr-stat="timing">New release</p>');
    expect(before + after).not.toContain('234 (78%)');
  });

  it('fails when the slot or the paragraph is missing', () => {
    const opts = { timingHtml: '', aliases: {} };
    expect(() => prepareGuide('<p>x</p>', opts)).toThrow(/calculator slot/);
    expect(() =>
      prepareGuide(body.replace('data-gpr-stat="timing"', ''), opts)
    ).toThrow(/timing paragraph/);
    expect(() =>
      prepareGuide(body, { ...opts, aliases: { old: 'gone' } })
    ).toThrow(/no heading gone/);
  });
});

describe('the page', () => {
  const ids = all(page, / id="([^"]+)"/g);

  it('shows the whole text unchanged, in order, around the calculator', () => {
    const [b, a] = body.split(/<div data-gpr-widget[^>]*><\/div>/);
    const parts = page.split('<div class="mk-guide-text">');
    expect(parts).toHaveLength(3);
    expect(words(parts[1].split('<div class="mk-guide-calculator"')[0])).toBe(
      words(b)
    );
    expect(words(parts[2].split('</article>')[0])).toBe(words(a));
  });

  it('mounts the calculator once, marked "cornerstone", below the shortcuts', () => {
    expect(count(page, /data-placement="cornerstone"/g)).toBe(1);
    expect(count(page, /eligibility-page--embedded/g)).toBe(1);
    expect(
      page.indexOf('href="#ki5ea8658"><strong>Survivor claims')
    ).toBeLessThan(page.indexOf('data-placement="cornerstone"'));
    expect(page).not.toContain('data-gpr-widget');
  });

  it('has one H1, breadcrumb, byline and dates, and no reading time', () => {
    expect(all(page, /<h1[^>]*>(.*?)<\/h1>/g)).toEqual([
      'How to Claim a German Pension Refund – Complete Guide',
    ]);
    const crumbs = page.match(/<nav class="mk-art-crumbs"[\s\S]*?<\/nav>/)![0];
    expect(crumbs).toMatch(/href="\/"[^>]*>Home</);
    expect(crumbs).toMatch(/href="\/blog"[^>]*>Blog</);
    expect(crumbs).toMatch(/aria-current="page">How to Claim/);
    expect(page).toContain(
      'By Johannes Kühn · Published 15 July 2025 · Updated 30 December 2026'
    );
    expect(page).toContain('Last legal and form review: 7 August 2026');
    expect(page).not.toMatch(/min(ute)?s? read|reading time/i);
  });

  it('resolves every same-page link and repeats no id', () => {
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    const links = all(page, /href="#([^"]+)"/g);
    expect(links.length).toBeGreaterThanOrEqual(40);
    expect(links.filter((l) => !ids.includes(l))).toEqual([]);
  });

  it('keeps every old anchor at the heading that covers the topic', () => {
    expect(Object.keys(GUIDE_ANCHOR_ALIASES)).toHaveLength(51);
    for (const [old, now] of Object.entries(GUIDE_ANCHOR_ALIASES)) {
      expect(page).toMatch(
        new RegExp(`<h[23][^>]* id="${now}"[^>]*><span id="${old}"`)
      );
    }
    expect(page).toMatch(
      /id="ki5ea8658"><span id="if-someone-with-german-contributions-has-died"[^>]*><\/span>Survivors/
    );
  });

  it('lands every link that other pages make into the guide', () => {
    const files = (dir: string): string[] =>
      readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? files(join(dir, e.name))
          : /\.(tsx?|js|json)$/.test(e.name) && !/\.test\./.test(e.name)
            ? [join(root, dir, e.name)]
            : []
      );
    const sources = [
      ...['app', 'components', 'content', 'lib'].flatMap(files),
      join(root, 'legacy-redirects.js'),
      join(root, 'next.config.js'),
    ];
    const targets = sources.flatMap((f) =>
      all(
        readFileSync(f, 'utf8'),
        /(?:how-to-get-a-german-pension-refund|\bGUIDE\}?|\bHOW_TO\}?)(?:['"`]?\s*\+\s*['"`])?#([^'"`\s)]+)/g
      )
    );
    expect(targets).toContain('71ql429222');
    expect(targets.filter((x) => !ids.includes(x))).toEqual([]);
  });

  it('puts both tables in a named scroller the keyboard reaches', () => {
    expect(
      all(
        page,
        /<div class="mk-table-wrap" role="region" tabindex="0" aria-labelledby="([^"]+)"><table/g
      )
    ).toEqual(['gur697984', 'ut1cx8038']);
  });

  it('marks the links into the claim flow', () => {
    expect(count(page, /href="\/get-your-refund"/g)).toBe(4);
    // The mark sits on the link itself, so it is the nearest one.
    expect(
      all(
        page,
        /<a class="mk-link" href="\/get-your-refund" data-claim-start="button" data-placement="([^"]+)">/g
      )
    ).toEqual([
      'cornerstone-hb12a8845',
      'cornerstone-k7e9t9339',
      'cornerstone-80w8c9426',
      'cornerstone-mds6l732805',
    ]);
  });

  it('emits one WebPage, one BlogPosting and one BreadcrumbList, no more', () => {
    const scripts = all(
      page,
      /<script type="application\/ld\+json">(.*?)<\/script>/g
    );
    expect(scripts).toHaveLength(1);
    const org = { '@id': 'https://www.germanypensionrefund.com/#organization' };
    const shared = {
      url: URL_,
      description:
        'Can you claim a German pension refund after leaving Germany? Check the 24-month wait, find form V0901 and learn how to apply directly to DRV for free.',
      inLanguage: 'en',
      publisher: org,
    };
    const headline = 'How to Claim a German Pension Refund – Complete Guide';
    expect(JSON.parse(scripts[0])).toEqual({
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': URL_ + '#webpage',
          name: headline,
          ...shared,
          isPartOf: {
            '@id': 'https://www.germanypensionrefund.com/#website',
          },
          breadcrumb: { '@id': URL_ + '#breadcrumbs' },
          mainEntity: { '@id': URL_ + '#article' },
        },
        {
          '@type': 'BlogPosting',
          '@id': URL_ + '#article',
          mainEntityOfPage: { '@id': URL_ + '#webpage' },
          headline,
          ...shared,
          author: { '@type': 'Person', name: 'Johannes Kühn' },
          datePublished: '2025-07-15T15:00:00Z',
          dateModified: '2026-12-30T12:57:50.903Z',
          image: GUIDE_COVER.url,
        },
        {
          '@type': 'BreadcrumbList',
          '@id': URL_ + '#breadcrumbs',
          itemListElement: [
            ['Home', 'https://www.germanypensionrefund.com/'],
            ['Blog', 'https://www.germanypensionrefund.com/blog'],
            [headline, URL_],
          ].map(([name, item], i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name,
            item,
          })),
        },
      ],
    });
  });

  it('sets title, description, canonical and social data', () => {
    const m = guideMetadata();
    const title = 'How to Claim a German Pension Refund – Complete Guide';
    expect(m.title).toBe(title);
    expect(m.alternates?.canonical).toBe(URL_);
    expect(m.openGraph).toMatchObject({
      title,
      description: m.description,
      type: 'article',
      publishedTime: '2025-07-15T15:00:00Z',
      modifiedTime: '2026-12-30T12:57:50.903Z',
      images: [{ url: GUIDE_COVER.url, width: 1200, height: 630 }],
    });
    expect(m.twitter).toMatchObject({ title, images: [GUIDE_COVER] });
  });

  it('ships the cover it names, 1200 × 630 and without a year', () => {
    const path = GUIDE_COVER.url.replace(
      'https://www.germanypensionrefund.com',
      join(root, 'public')
    );
    expect(existsSync(path)).toBe(true);
    const png = readFileSync(path);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    const svg = readFileSync(path.replace(/png$/, 'svg'), 'utf8');
    expect(words(svg)).not.toMatch(/20\d\d/);
    expect(GUIDE_COVER.alt).not.toMatch(/20\d\d/);
  });
});

describe('around the guide', () => {
  it('leaves the other articles on the shared template', () => {
    const others = Object.values(articles).filter((a) => a !== guide);
    expect(others).toHaveLength(8);
    for (const a of others) {
      expect(a.blocks.length).toBeGreaterThan(0);
      const html = renderToStaticMarkup(
        React.createElement(ArticlePage, { data: a })
      );
      expect(html).not.toMatch(
        /mk-guide|BlogPosting|data-placement="cornerstone"/
      );
      expect(html).toContain('application/ld+json');
    }
  });

  it('keeps the route in the registry', () => {
    expect(LINKS[guide.path].live).toBe(true);
    expect(articles['how-to-get-a-german-pension-refund']).toBe(guide);
  });

  it('is not written over by the article generator', () => {
    const script = readFileSync(join(root, 'scripts/build-guides.mjs'), 'utf8');
    expect(script).toMatch(
      /id: 'how-to-get-a-german-pension-refund',\s+out: 'articles',\s+handwritten: true/
    );
  });
});
