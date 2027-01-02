/**
 * India page (Johannes' handover and markup addendum, 30 Dec 2026): the
 * server-rendered HTML, the metadata and the structured data of /india, and
 * that no other country guide takes over the new parts.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CountryPage } from '@/components/marketing/country/CountryPage';
import { generateMetadata } from '@/app/(marketing)/[country]/page';
import { countryPageList } from '@/content/countries';
import india, { INDIA_VIDEO_SRC } from '@/content/countries/india';
import { INDIA_REVIEW_CARDS } from '@/content/reviews-india';
import { resolveTokens, t } from '@/content/tokens';

// The test build needs React in scope; Next.js adds it by itself.
vi.stubGlobal('React', React);

const render = (page: typeof india) =>
  renderToStaticMarkup(React.createElement(CountryPage, { page }));
const html = render(india);
const JSON_LD = /<script type="application\/ld\+json">(.*?)<\/script>/g;
const body = html.replace(JSON_LD, '');
const text = body
  .replace(/<\/(p|li|h[1-3]|td|th|div)>/g, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&#x27;/g, "'")
  .replace(/&amp;/g, '&');
const count = (s: string, part: string) => s.split(part).length - 1;
/** HTML of one section, up to the next one. */
const section = (id: string) => {
  const from = body.indexOf(`<section id="${id}"`);
  expect(from, id).toBeGreaterThan(-1);
  return body.slice(from, body.indexOf('</section>', from));
};
const hero = body.slice(0, body.indexOf('</header>'));
const SITE = 'https://www.germanypensionrefund.com';

describe('identity', () => {
  it('title, description, canonical and social data', () => {
    const title = 'German Pension Refund for Indians: Claim From India';
    const description =
      'Back in India after working in Germany? Check when you can claim a German pension refund, how EPF affects eligibility and how much you could get back.';
    const meta = generateMetadata({ params: { country: 'india' } });
    expect(meta).toMatchObject({
      title,
      description,
      alternates: { canonical: SITE + '/india' },
      openGraph: { title, description, url: '/india' },
      twitter: { title, description },
    });
  });

  it('one H1 and the trail over Rules by Country', () => {
    expect(body.match(/<h1[^>]*>(.*?)<\/h1>/g)).toHaveLength(1);
    expect(hero).toContain(
      '>🇮🇳 German Pension Refund for Indian Citizens</h1>'
    );
    expect(hero).toMatch(
      /href="\/"[^>]*>Home<.*href="\/rules-by-country"[^>]*>Rules by Country<.*aria-current="page">India</
    );
  });
});

describe('first screen', () => {
  it('orders checklist, rating, claim, calculator, INR line, review, video', () => {
    const order = [
      'Country guide'.toUpperCase(),
      'You can apply for a German pension refund from India even while',
      'if all three conditions apply.',
      'fewer than 60 months',
      'outside the EU and the UK',
      '24 full calendar months',
      'Over 4.9/5 on ',
      'Start My Claim',
      'Estimate My Refund',
      'Indian rupee (INR) payouts available.',
      'Seamless experience and Great Communication',
      '<video',
    ].map((s) => hero.indexOf(s));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(hero.match(/<li>/g)).toHaveLength(3);
  });

  it('carries no amount, no timing statistic and no old bullet', () => {
    expect(hero).not.toMatch(/€|average|median|Fully digital|three quarters/i);
  });

  it('plays the video only on request', () => {
    const video = hero.match(/<video[^>]*>/)![0];
    expect(video).toContain(`src="${INDIA_VIDEO_SRC}"`);
    expect(video).toContain('preload="none"');
    expect(video).toContain('controls=""');
    expect(video).not.toContain('autoplay');
    expect(video).toContain(
      'aria-label="German pension refunds for Indian citizens"'
    );
  });
});

describe('sections', () => {
  it('keeps every section id, in the order of the handover', () => {
    expect(india.sections.map((s) => s.id)).toEqual([
      'do-i-qualify',
      'the-60-month-rule-for-indian',
      'do-indian-epf-or-eps-years',
      'living-in-india-the-rule-nobody',
      'when-can-you-apply',
      'which-jobs-in-germany-actually-paid',
      'how-much-can-you-get-back',
      'how-much-does-it-cost-to',
      'what-you-need-to-apply',
      'certified-signatures',
      'can-you-apply-directly-without-a',
      'getting-paid',
      'how-long-does-it-take-to',
      'did-your-spouse-or-parent-work',
      'more-reviews-from-our-clients',
    ]);
    [...india.sections.map((s) => s.id), 'ready-to-claim'].forEach((id) =>
      expect(count(body, ` id="${id}"`), id).toBe(1)
    );
  });

  it('"On this page" points at three sections that exist', () => {
    const nav = body.match(/mk-chero-jumpbar.*?mk-chero-jumpfoot/)![0];
    expect([...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])).toEqual([
      'do-i-qualify',
      'getting-paid',
      'certified-signatures',
    ]);
  });

  it('figures come from the approved store, each with its own group', () => {
    expect(section('living-in-india-the-rule-nobody')).toContain(
      `completed refunds for clients living in India averaged ${t('M-10.mean')}. The median was ${t('M-10.median')}.`
    );
    const amount = section('how-much-can-you-get-back');
    expect(amount).toContain(
      `completed refunds for Indian citizens, the average gross refund was ${t('M-06.mean')} and the median was ${t('M-06.median')}.`
    );
    expect(amount).toContain('€8,450 in 2026 and €8,850 from 1 January 2027');
    expect(text).toContain(
      'In our November 2026 review of the 300 most recent completed refunds across all nationalities, 234 (78.0%) reached our partner law firm’s escrow account within 90 days. The median was 35 days.'
    );
    // as references, so that the next release reaches the page
    const source = JSON.stringify(india);
    [
      t('M-06.mean'),
      t('M-06.median'),
      t('M-10.mean'),
      t('M-10.median'),
      '78.0%',
      '4.98',
      '1,380',
      '€8,450',
      '€8,850',
      'November 2026',
    ].forEach((v) => expect(source).not.toContain(v));
  });

  it('the fee example adds up', () => {
    const gross = 36 * 465;
    const feeCents = Math.round(gross * 9.75);
    expect([gross, feeCents, gross * 100 - feeCents]).toEqual([
      16740, 163215, 1510785,
    ]);
    const amount = section('how-much-can-you-get-back');
    ['€16,740 gross', '= €1,632.15', '= €15,107.85'].forEach((s) =>
      expect(amount).toContain(s)
    );
  });

  it('survivor answer: new text, guide anchor, no reviews inside', () => {
    const family = section('did-your-spouse-or-parent-work');
    expect(family).toContain(
      'href="/post/how-to-get-a-german-pension-refund#ki5ea8658"'
    );
    expect(family).toContain('In this case, a refund is ruled out.');
    expect(family).not.toContain('mk-review');
  });

  it('old claims are gone', () => {
    expect(html).not.toMatch(
      /€11,282|€9,509|€10,978|€8,649|€53,000|229 of 300|76\.3%|(?:\b55|40\.5) days|best-paid|2026 Guide|other-countries/
    );
    expect(section('ready-to-claim')).not.toMatch(/€|average/);
  });
});

describe('reviews', () => {
  it('Pranav once, above the video; nine cards with their own source', () => {
    expect(count(body, 'Pranav')).toBe(1);
    expect(hero).toContain('Pranav');
    expect(hero).toContain('17 November 2026');
    const wall = section('more-reviews-from-our-clients');
    expect(wall.match(/<li class="mk-review">/g)).toHaveLength(9);
    INDIA_REVIEW_CARDS.forEach((r) => {
      expect(count(body, r.sourceUrl), r.name).toBe(1);
      expect(wall).toContain(r.sourceUrl);
    });
    expect(
      new Set(body.match(/trustpilot\.com\/reviews\/[0-9a-f]{24}"/g)).size
    ).toBe(10);
  });

  it('rating line once, with the same count as the hero', () => {
    expect(
      count(
        text,
        'Rated 4.98 out of 5 on ProvenExpert, based on more than 1,380 reviews, including reviews from three other sources (checked 30 December 2026).'
      )
    ).toBe(1);
    expect(count(text, 'more than 1,380 reviews')).toBe(2);
  });
});

describe('links', () => {
  const links = [...body.matchAll(/<a [^>]*href="([^"]+)"[^>]*>/g)];

  it('external: new tab and rel; internal: same tab, no parameters', () => {
    links.forEach(([tag, href]) => {
      expect(href).not.toMatch(/utm_|\?|new\.germany|staging/);
      if (/^https?:/.test(href)) {
        expect(tag, href).toContain('target="_blank"');
        expect(tag, href).toContain('rel="noopener noreferrer"');
      } else expect(tag, href).not.toContain('target=');
    });
    expect(body).not.toContain('data-dark-link');
  });

  it('marks the three claim buttons and where they sit', () => {
    const claims = links.filter(([, href]) => href === '/get-your-refund');
    expect(claims).toHaveLength(3);
    claims.forEach(([tag]) => {
      expect(tag).toContain('data-claim-start="button"');
      expect(tag).toContain('mk-pill-primary');
    });
    expect(
      [...body.matchAll(/data-placement="([^"]+)"/g)].map((m) => m[1])
    ).toEqual([
      'india-hero',
      'india-how-much-does-it-cost-to',
      'india-closing',
    ]);
  });
});

describe('structured data', () => {
  const scripts = [...html.matchAll(JSON_LD)].map((m) => JSON.parse(m[1]));
  const url = SITE + '/india';

  it('one graph: WebPage, Service and trail, connected by id', () => {
    expect(scripts).toHaveLength(1);
    const nodes = scripts[0]['@graph'];
    expect(nodes.map((n: { '@type': string }) => n['@type'])).toEqual([
      'WebPage',
      'Service',
      'BreadcrumbList',
    ]);
    expect(nodes[0]).toMatchObject({
      '@id': url + '#webpage',
      url,
      isPartOf: { '@id': SITE + '/#website' },
      publisher: { '@id': SITE + '/#organization' },
      mainEntity: { '@id': url + '#service' },
      breadcrumb: { '@id': url + '#breadcrumbs' },
    });
    // as written in the handover
    expect(nodes[1]).toEqual({
      '@type': 'Service',
      '@id': url + '#service',
      name: 'German Pension Refund for Indian Citizens',
      serviceType: 'German pension contribution refund service',
      url,
      description:
        'Germany Pension Refund helps Indian citizens who worked in Germany apply for a refund of their German statutory pension contributions from abroad, including from India. Our German partner law firm reviews and submits the application.',
      audience: {
        '@type': 'Audience',
        audienceType: 'Indian citizens who worked in Germany',
      },
      provider: {
        '@type': 'Organization',
        '@id': SITE + '/#organization',
        name: 'Germany Pension Refund',
        url: SITE + '/',
      },
    });
    expect(nodes[2]).toEqual({
      '@type': 'BreadcrumbList',
      '@id': url + '#breadcrumbs',
      itemListElement: [
        ['Home', SITE + '/'],
        ['Rules by Country', SITE + '/rules-by-country'],
        ['India', url],
      ].map(([name, item], i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name,
        item,
      })),
    });
  });

  it('no FAQ, rating, amount, timing or review count', () => {
    expect(JSON.stringify(scripts)).not.toMatch(
      /FAQPage|Rating|Product|€|%|days|reviews"|1,380/
    );
  });
});

describe('the other country guides', () => {
  it('keep their opening, claim links and structured data', () => {
    const others = countryPageList.filter((p) => p.slug !== 'india');
    expect(others.length).toBeGreaterThan(30);
    others.forEach((p) => {
      const out = render(p);
      expect(out, p.slug).not.toMatch(
        /mk-country-rev|mk-copen|data-claim-start|data-placement|noreferrer|"WebPage"/
      );
      expect(out, p.slug).toContain('"@type":"FAQPage"');
      expect(out, p.slug).toContain('mk-glance-trust');
      // calculator first, claim second
      expect(out.indexOf('Check My Eligibility')).toBeLessThan(
        out.indexOf('Start My Claim')
      );
      p.bullets.forEach((b) =>
        expect(out).toContain(
          renderToStaticMarkup(
            React.createElement(React.Fragment, null, resolveTokens(b))
          )
        )
      );
    });
  });
});
