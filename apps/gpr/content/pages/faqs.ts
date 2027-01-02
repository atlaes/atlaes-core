/**
 * /faqs copy — FAQ handover of 30 December 2026. The 25 questions live in
 * `faq-content.json`, the client's import file, unchanged: four groups,
 * stable ids, text runs with links and emphasis. This module adds the page
 * settings, the opening and the closing, and fills the three dated
 * paragraphs (`timing`, `amounts`, `historicalRange`) from
 * `content/tokens.json`. The page and its FAQPage markup both read
 * `FAQS_SECTIONS`, so they cannot differ.
 */
import { resolveTokens } from '@/content/tokens';
import content from './faq-content.json';

export const PATH = '/faqs';

export interface FaqRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  /** Site-relative path or an https address. */
  href?: string;
}

export interface FaqParagraph {
  /** Marks a whole paragraph that is filled from the approved figures. */
  slot?: string;
  runs: FaqRun[];
}

export interface FaqEntry {
  /** Stable anchor of the question; keep it when the title is edited. */
  id: string;
  question: string;
  paragraphs: FaqParagraph[];
  /** false = on neither the page nor in the markup. */
  published?: boolean;
}

export interface FaqSection {
  id: string;
  heading: string;
  items: FaqEntry[];
}

export type FaqSlots = Record<string, FaqRun[]>;

/** The dated paragraphs. Amount, date and population change together. */
const SLOTS: FaqSlots = {
  timing: [
    { text: 'In our ' },
    {
      text: '{{M-12.reviewMonth}} review of {{M-12.total}} completed refunds',
      href: '/german-pension-refund-processing-time',
    },
    {
      text: ', the median time from complete submission to receipt in our partner law firm’s escrow account was ',
    },
    { text: '{{M-19.medianDays}} days', bold: true },
    { text: '. Of those {{M-12.total}} refunds, ' },
    { text: '{{M-12.count}} ({{M-12.pctShort}})', bold: true },
    { text: ' reached escrow within {{M-12.days}} days.' },
  ],
  amounts: [
    {
      text: 'Our {{M-04.reviewMonth}} review covered refunds paid into escrow for our clients from the start of that year through the review date. The ',
    },
    { text: 'average was {{M-04.meanShort}}', bold: true },
    { text: ' and the ' },
    { text: 'median was {{M-04.medianShort}}', bold: true },
    { text: ', before service fees.' },
  ],
  historicalRange: [
    {
      text: 'Across all years, our records include refunds from {{M-17.rangeHome}}. ',
    },
    {
      text: 'Estimate your refund using your own salary and work dates',
      href: '/refund-calculator',
    },
    { text: '.' },
  ],
};

/**
 * The published collection: unpublished questions and empty groups are left
 * out and every slot paragraph takes its runs from `slots`. Throws on an
 * unknown slot, an empty text or a repeated anchor, so a broken edit never
 * reaches the page.
 */
export function publishedFaq(
  sections: FaqSection[],
  slots: FaqSlots = SLOTS
): FaqSection[] {
  const ids: Record<string, true> = {};
  const claim = (id: string) => {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || ids[id]) {
      throw new Error(`Invalid or repeated FAQ anchor "${id}"`);
    }
    ids[id] = true;
  };
  return sections
    .map((section) => ({
      ...section,
      items: section.items
        .filter((item) => item.published !== false)
        .map((item) => ({
          ...item,
          paragraphs: item.paragraphs.map((p) => {
            const runs = p.slot ? slots[p.slot] : p.runs;
            if (!runs) throw new Error(`Unknown FAQ slot "${p.slot}"`);
            return {
              ...p,
              runs: runs.map((r) => ({ ...r, text: resolveTokens(r.text) })),
            };
          }),
        })),
    }))
    .filter((section) => section.items.length > 0)
    .map((section) => {
      claim(section.id);
      section.items.forEach((item) => {
        claim(item.id);
        if (!item.question.trim() || !faqAnswer(item).trim()) {
          throw new Error(`FAQ "${item.id}" has no question or no answer`);
        }
      });
      return section;
    });
}

/** The visible text of an answer: paragraphs without links and emphasis. */
export function faqAnswer(item: FaqEntry): string {
  return item.paragraphs
    .map((p) => p.runs.map((r) => r.text).join(''))
    .join('\n\n');
}

export const FAQS_SECTIONS: FaqSection[] = publishedFaq(content.sections);

export const FAQS_META = {
  title: 'German Pension Refund FAQ – Eligibility, Timing and Fees',
  description: content.description,
};

const H1 = content.heading;

export const FAQS_HERO = {
  crumbs: [
    { label: 'Home', href: '/' },
    { label: H1, href: PATH },
  ],
  eyebrow: 'FAQ · German pension contribution refunds',
  h1: H1,
  lead: 'You can start preparing your claim before the 24-month waiting period ends. Use the calculator to check when you may be able to apply and estimate how much you could get back.',
  cta: {
    label: 'Check eligibility and estimate my refund',
    href: '/refund-calculator',
  },
  guide: [
    {
      text: 'Applying yourself? See the forms and step-by-step instructions in our ',
    },
    {
      text: 'complete German pension refund guide',
      href: '/post/how-to-get-a-german-pension-refund',
    },
    { text: '.' },
  ] as FaqRun[],
  jumpLabel: 'Jump to:',
};

export const FAQS_CLOSE = {
  /** Anchor of the closing block on the page before this handover. */
  id: 'ready-to-claim',
  text: 'You can start preparing your own refund claim today, even if your waiting period is still running.',
  cta: { label: 'Start My Claim', href: '/get-your-refund' },
};
