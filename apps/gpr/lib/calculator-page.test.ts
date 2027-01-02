/** /refund-calculator as served: page HTML, salary examples, markup. */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('React', React);

import RefundCalculatorRoute, {
  metadata,
} from '@/app/(marketing)/refund-calculator/page';
import { t } from '@/content/tokens';
import { calculatorGraph } from '@/lib/jsonld-calculator';
import { CALC_FORMULA } from '@/content/pages/refund-calculator';
import { estimateRefund, formatEuro } from '@/lib/refund-estimate';

let html = '';
beforeAll(() => {
  html = renderToStaticMarkup(React.createElement(RefundCalculatorRoute));
});
const count = (s: string) => html.split(s).length - 1;

describe('page', () => {
  it('title and description, without a year', () => {
    expect(metadata.title).toBe(
      'German Pension Refund Calculator & Eligibility Check'
    );
    expect(metadata.openGraph).toMatchObject({ title: metadata.title });
    expect(metadata.twitter).toMatchObject({
      title: metadata.title,
      description: metadata.description,
    });
  });

  it('one H1, and the form once, before section 02', () => {
    expect(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe(
      'German Pension Refund Calculator'
    );
    expect(count('<h1')).toBe(1);
    expect(count('id="calculator"')).toBe(1);
    expect(count('class="eligibility-progress"')).toBe(1);
    expect(html.indexOf('id="calculator"')).toBeLessThan(
      html.indexOf('id="how-to-use-the-calculator"')
    );
  });

  it('keeps every section id, once', () => {
    for (const id of [
      'calculator',
      'how-to-use-the-calculator',
      'the-rules-behind-the-verdict',
      'nationality',
      'where-you-live',
      'duration-of-work',
      'waiting-period',
      'what-refunds-actually-look-like',
      'faq',
      'claim-your-german-pension-refund-today',
    ])
      expect([id, count(`id="${id}"`)]).toEqual([id, 1]);
  });

  it('headings in order', () => {
    expect(
      [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((m) =>
        m[1].replace(/<[^>]+>/g, '')
      )
    ).toEqual([
      // the form's first step
      'Check your eligibility',
      'How to Use the Calculator',
      'How do I calculate my German pension refund?',
      'Who can claim a German pension refund?',
      'What is the average German pension refund?',
      'Frequently asked questions',
      'Ready to claim your German pension refund?',
    ]);
  });

  it('links and figures', () => {
    for (const href of [
      '/post/how-to-get-a-german-pension-refund',
      '/post/german-pension-refund-waiting-period',
      '/rules-by-country',
      '/pricing',
      '/german-pension-refund-processing-time',
    ])
      expect(html).toContain(`href="${href}"`);
    expect(html).toMatch(
      /<a[^>]*href="\/get-your-refund"[^>]*>Start My Claim<\/a>/
    );
    expect(html).not.toContain('href="/check/3-step"');
    expect(html).toMatch(/awert_bybmgz\.html"[^>]*rel="noopener noreferrer"/);
    for (const figure of [
      '€11,351',
      '€9,602',
      'under €200 to over €77,000',
      '9.75% of the refund you receive',
      '€2,500 including VAT',
    ])
      expect(html).toContain(figure);
    expect(html).not.toContain('{{');
    expect(html).not.toMatch(/€47,000|about a minute/);
  });

  it('is marked for the lead source', () => {
    expect(count('data-placement="refund-calculator"')).toBe(1);
    expect(html).toMatch(
      /<a[^>]*data-claim-start="button"[^>]*>Start My Claim/
    );
  });
});

describe('examples agree with the calculator', () => {
  const euro = (s: string) => Number(s.replace(/[€,]/g, ''));
  const west = (first: number, last: number, salary: number, months: number) =>
    estimateRefund({
      first: { year: first, month: 1 },
      last: { year: last, month: 12 },
      months,
      region: 'west',
      salary,
    });

  it('the salary table is a real table with these values', () => {
    expect(count('<th scope="col"')).toBe(3);
    expect(count('<th scope="row"')).toBe(4);
    for (const [salary, share, refund] of CALC_FORMULA.salary.rows) {
      const total = west(2022, 2023, euro(salary), 24).total;
      expect(formatEuro(total)).toBe(refund);
      expect(formatEuro(total / 24)).toBe(share);
      expect(html).toContain(`<strong>${refund}</strong>`);
    }
  });

  it('the €8,000 example', () => {
    const e = west(2023, 2024, 8000, 24);
    expect(e.total).toBeCloseTo(16572.6, 2);
    expect(west(2023, 2023, 8000, 12).total / 12).toBeCloseTo(678.9, 2);
    expect(west(2024, 2024, 8000, 12).total / 12).toBeCloseTo(702.15, 2);
  });
});

it('the rating bar: the approved sentence', () => {
  expect(t('M-15.sentence.bar')).toBe(
    'Over 4.9/5 on ProvenExpert from more than 1,380 reviews'
  );
});

describe('structured data', () => {
  const nodes = calculatorGraph()['@graph'] as Array<Record<string, unknown>>;
  const url = 'https://www.germanypensionrefund.com/refund-calculator';
  const node = (type: string) => nodes.find((n) => n['@type'] === type)!;
  const json = JSON.stringify(nodes);

  it('each entity once, the calculator is the main one', () => {
    const ids = nodes.map((n) => n['@id']);
    expect(new Set(ids).size).toBe(ids.length);
    expect(node('WebPage')).toMatchObject({
      '@id': url + '#webpage',
      isPartOf: { '@id': 'https://www.germanypensionrefund.com/#website' },
      publisher: {
        '@id': 'https://www.germanypensionrefund.com/#organization',
      },
      breadcrumb: { '@id': url + '#breadcrumbs' },
      mainEntity: { '@id': url + '#calculator' },
      mentions: { '@id': url + '#service' },
    });
    expect(node('BreadcrumbList')['@id']).toBe(url + '#breadcrumbs');
  });

  it('the free offer only on the calculator, the fee on the service', () => {
    expect(node('WebApplication').offers).toEqual({
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'EUR',
    });
    expect(json.match(/"Offer"/g)).toHaveLength(1);
    expect(node('Service').description).toBe(
      'Germany Pension Refund helps clients prepare their refund claim. Its German partner law firm reviews and submits the application. The service fee is 9.75% of the refund, capped at €2,500 including VAT. No upfront payment and no minimum fee. No refund, no service fee.'
    );
  });

  it('no FAQ page, ratings or changing figures', () => {
    expect(json).not.toMatch(
      /FAQPage|AggregateRating|"Product"|11,351|9,602|77,000|\{\{/
    );
  });
});
