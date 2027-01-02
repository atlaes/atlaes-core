/**
 * /faqs against the FAQ handover of 30 December 2026: the client's parity
 * checks (test.mjs of the package) on the real page, plus links, anchors,
 * figures and claim marks.
 */
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import FaqsRoute, { metadata } from '../app/(marketing)/faqs/page';
import { FaqSections } from '../app/(marketing)/faqs/FaqSections';
import { faqCollectionGraph, serializeJsonLd } from './jsonld';
import { PRICING_TERMS } from '../content/pricing-terms';
import { isLiveHref } from '../content/registries/links';
import { t } from '../content/tokens';
import content from '../content/pages/faq-content.json';
import {
  faqAnswer,
  FAQS_SECTIONS,
  publishedFaq,
  type FaqSection,
} from '../content/pages/faqs';

vi.mock('@/lib/attribution', () => ({ AttributionCapture: () => null }));
// The test build needs React in scope; Next.js adds it by itself.
vi.stubGlobal('React', React);

const URL_FAQS = 'https://www.germanypensionrefund.com/faqs';
const clean = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
const all = (s: string, re: RegExp) => Array.from(s.matchAll(re));

interface Question {
  '@type': string;
  '@id': string;
  name: string;
  acceptedAnswer: { '@type': string; text: string };
}

/** Ids, questions and answers as a reader of the HTML sees them. */
function visible(html: string) {
  return all(
    html,
    /<h3 id="([^"]+)"[^>]*>(.*?)<\/h3><div id="\1-answer"[^>]*>(.*?)<\/div>/gs
  ).map(([, id, question, answer]) => ({
    id,
    question: clean(question),
    answer: all(answer, /<p[^>]*>(.*?)<\/p>/gs)
      .map((m) => clean(m[1]))
      .join('\n\n'),
  }));
}

function expectParity(html: string, graph: unknown, count: number) {
  const nodes = (graph as { '@graph': Record<string, unknown>[] })['@graph'];
  expect(nodes.map((n) => n['@type'])).toEqual(['FAQPage', 'BreadcrumbList']);
  const entries = nodes[0].mainEntity as Question[];
  expect(entries).toHaveLength(count);
  expect(new Set(entries.map((e) => e['@id'])).size).toBe(count);
  entries.forEach((e) => {
    expect(e['@type']).toBe('Question');
    expect(e.acceptedAnswer['@type']).toBe('Answer');
  });
  expect(
    entries.map((e) => ({
      id: e['@id'].slice(URL_FAQS.length + 1),
      question: e.name,
      answer: e.acceptedAnswer.text,
    }))
  ).toEqual(visible(html));
}

const page = renderToStaticMarkup(FaqsRoute());
const scripts = all(
  page,
  /<script type="application\/ld\+json">(.*?)<\/script>/gs
);
const pageGraph = JSON.parse(scripts[0][1]);

/** Renders any collection the way the page does. */
function render(sections: FaqSection[]) {
  const json = serializeJsonLd(
    faqCollectionGraph({
      path: '/faqs',
      name: 'n',
      description: 'd',
      breadcrumbs: [{ name: 'Home', path: '/' }],
      entries: sections.flatMap((s) =>
        s.items.map((i) => ({
          id: i.id,
          question: i.question,
          answer: faqAnswer(i),
        }))
      ),
    })
  );
  const html = renderToStaticMarkup(
    React.createElement(FaqSections, { sections })
  );
  return { html, json };
}

const draft = () =>
  JSON.parse(JSON.stringify(content.sections)) as FaqSection[];

describe('/faqs page', () => {
  it('has the settings of the handover', () => {
    expect(metadata).toMatchObject({
      title: 'German Pension Refund FAQ – Eligibility, Timing and Fees',
      description:
        'Can you claim a German pension refund? Check the 24-month wait, the 60-month rule, documents, fees and how to apply from abroad.',
      alternates: { canonical: URL_FAQS },
    });
    expect(metadata.openGraph?.title).toBe(metadata.title);
    expect(metadata.openGraph?.description).toBe(metadata.description);
    expect(metadata.twitter?.title).toBe(metadata.title);
    expect(all(page, /<h1[^>]*>(.*?)<\/h1>/g).map((m) => m[1])).toEqual([
      'German Pension Refund FAQ',
    ]);
  });

  it('has four H2s and one H3 with its toggle per question: 6, 11, 5, 3', () => {
    expect(all(page, /<h2[^>]*>(.*?)<\/h2>/g).map((m) => clean(m[1]))).toEqual([
      'Eligibility',
      'Process & Timing',
      'Money',
      'Special Situations',
    ]);
    expect(FAQS_SECTIONS.map((s) => s.items.length)).toEqual([6, 11, 5, 3]);
    expect(all(page, /<h3\b/g)).toHaveLength(25);
    expect(
      all(page, /<h3 id="[^"]+"[^>]*><button type="button"/g)
    ).toHaveLength(25);
  });

  it('rows stay clear of the old accordion styles, which stay loaded after navigation', () => {
    expect(all(page, /class="mk-faqs-item" data-open="true"/g)).toHaveLength(4);
    expect(all(page, /class="mk-faqs-item" data-open="false"/g)).toHaveLength(
      21
    );
    // faq-accordion.css only reaches rows with this class
    expect(page).not.toMatch(/mk-faq-item|mk-faq-summary|mk-faq-body/);
    const css = readFileSync(
      new URL('../components/marketing/ui/faq-accordion.css', import.meta.url),
      'utf8'
    ).replace(/\/\*.*?\*\//gs, '');
    all(css, /content:|(?<!-)padding-bottom: \d/g).forEach((m) => {
      const rule = css.slice(0, m.index).split('}').pop()!;
      expect(rule).toContain('.mk-faq-item');
    });
  });

  it('opens with the button, the guide link and the jump row, closes after the last answer', () => {
    const text = clean(page.replace(/<script.*?<\/script>/gs, ''));
    const order = [
      'You can start preparing your claim before the 24-month waiting period ends. Use the calculator to check when you may be able to apply and estimate how much you could get back.',
      'Check eligibility and estimate my refund',
      'Applying yourself? See the forms and step-by-step instructions in our complete German pension refund guide.',
      'Jump to:',
      'Who is eligible for a German pension refund?',
      'See the rules for surviving family members.',
      'You can start preparing your own refund claim today, even if your waiting period is still running.',
      'Start My Claim',
    ].map((s) => text.indexOf(s));
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.slice().sort((a, b) => a - b));
  });

  it('every anchor exists once; group and closing anchors of the old page still land', () => {
    const ids = all(page, / id="([^"]+)"/g).map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    all(page, /href="#([^"]+)"/g).forEach((m) => expect(ids).toContain(m[1]));
    expect(all(page, /href="#([^"]+)"/g).map((m) => m[1])).toEqual([
      'eligibility',
      'process-timing',
      'money',
      'special-situations',
    ]);
    expect(ids).toContain('ready-to-claim');
  });

  it('links: live internal routes in the same tab, sources in a new one', () => {
    const links = all(page, /<a ([^>]*)>/g).map((m) => m[1]);
    const href = (a: string) => /href="([^"]*)"/.exec(a)![1];
    links.forEach((a) => {
      if (/^https:/.test(href(a))) {
        expect(a).toContain('target="_blank"');
        expect(a).toContain('rel="noopener noreferrer"');
      } else {
        expect(a).not.toContain('target=');
        expect(isLiveHref(href(a)), href(a)).toBe(true);
      }
    });
    const wanted = Array.from(
      JSON.stringify(content).matchAll(/"href":"([^"]+)"/g)
    ).map((m) => m[1]);
    const shown = links.map(href);
    wanted.forEach((h) => expect(shown).toContain(h));
    ['71ql429222', 'i26kv8953', 'ki5ea8658'].forEach((id) =>
      expect(shown).toContain('/post/how-to-get-a-german-pension-refund#' + id)
    );
    expect(page).not.toMatch(/utm_|new\.germanypensionrefund|staging/);
  });

  it('marks the two claim entry links and where they sit', () => {
    const marked = all(page, /<a [^>]*data-claim-start="button"[^>]*>/g);
    expect(marked).toHaveLength(2);
    marked.forEach((m) => expect(m[0]).toContain('href="/get-your-refund"'));
    const placeOf = (i: number) =>
      all(page.slice(0, i), /data-placement="([^"]+)"/g).pop()![1];
    expect(marked.map((m) => placeOf(m.index!))).toEqual([
      'faq-process-timing',
      'faq-closing',
    ]);
    expect(page).toContain('data-placement="faq-opening"');
  });
});

describe('/faqs structured data', () => {
  it('one graph: FAQPage as the page, linked by id, and one breadcrumb trail', () => {
    expect(scripts).toHaveLength(1);
    const [faq, crumbs] = pageGraph['@graph'];
    const { mainEntity, ...rest } = faq;
    expect(mainEntity).toHaveLength(25);
    expect(rest).toEqual({
      '@type': 'FAQPage',
      '@id': URL_FAQS + '#webpage',
      url: URL_FAQS,
      name: 'German Pension Refund FAQ',
      description: metadata.description,
      inLanguage: 'en',
      isPartOf: { '@id': 'https://www.germanypensionrefund.com/#website' },
      publisher: {
        '@id': 'https://www.germanypensionrefund.com/#organization',
      },
      breadcrumb: { '@id': URL_FAQS + '#breadcrumbs' },
    });
    expect(crumbs['@id']).toBe(URL_FAQS + '#breadcrumbs');
    expect(
      crumbs.itemListElement.map((c: { name: string; item: string }) => [
        c.name,
        c.item,
      ])
    ).toEqual([
      ['Home', 'https://www.germanypensionrefund.com/'],
      ['German Pension Refund FAQ', URL_FAQS],
    ]);
  });

  it('25 entries equal the visible questions and answers', () => {
    expectParity(page, pageGraph, 25);
  });

  it('an edit, an unpublished question and a timing update change both', () => {
    const edited = draft();
    edited[0].items[0].published = false;
    edited[0].items[1].paragraphs[0].runs = [{ text: 'Test edit </script>' }];
    const { html, json } = render(
      publishedFaq(edited, {
        timing: [{ text: 'Test release' }],
        amounts: [{ text: 'a' }],
        historicalRange: [{ text: 'h' }],
      })
    );
    expectParity(html, JSON.parse(json), 24);
    [html, json].forEach((out) => {
      expect(out).toContain('Test edit');
      expect(out).toContain('Test release');
      expect(out).not.toContain('234 (78%)');
      expect(out).not.toContain('</script>');
      expect(out).not.toContain('eligibility-rules');
    });
  });

  it('refuses repeated anchors, unknown slots and empty answers', () => {
    const [first] = draft();
    expect(() => publishedFaq([first, first])).toThrow(/repeated/);
    expect(() => publishedFaq(draft(), {})).toThrow(/slot/);
    first.items[0].paragraphs = [{ runs: [{ text: ' ' }] }];
    expect(() => publishedFaq([first])).toThrow(/no answer/);
  });
});

describe('/faqs figures', () => {
  /** Until the next release, the filled slots read exactly as supplied. */
  it('the central figures give the wording of the handover', () => {
    expect(FAQS_SECTIONS).toEqual(content.sections);
  });

  it('both spellings of the 90-day share come from the same count', () => {
    const share = (100 * Number(t('M-12.count'))) / Number(t('M-12.total'));
    expect(t('M-12.pct')).toBe(share.toFixed(1) + '%');
    expect(t('M-12.pctShort')).toBe(t('M-12.pct').replace('.0%', '%'));
  });

  it('carries the approved values and no retired ones', () => {
    [
      t('M-04.meanShort'),
      t('M-04.medianShort'),
      `${t('M-12.count')} (${t('M-12.pctShort')})`,
      `${t('M-19.medianDays')} days`,
      t('M-17.rangeHome'),
      `${PRICING_TERMS.rate} of your refund, capped at ${PRICING_TERMS.cap} including VAT`,
    ].forEach((v) => expect(page).toContain(v));
    expect(page).not.toMatch(/11,571|10,327|53,000|2026 guide/i);
  });
});
