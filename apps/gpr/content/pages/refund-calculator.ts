/**
 * /refund-calculator copy: GPR-Calculator-Karl handover, 30 December 2026.
 * The texts are the client's; the amounts of the salary table and of the two
 * worked examples are fixed examples, checked against the calculator in
 * `app/(marketing)/refund-calculator/page.test.ts`. Statistics come from the
 * token store. Parts the handover does not mention (country list, "Where You
 * Live", the 60-month rules) are kept from the August 2026 handoff.
 */
import type { Block, FaqItem, Span } from '@/content/types';
import {
  COUNTRY_DIRECTORY,
  countryHref,
  findCountry,
} from '@/content/registries/countries';

export const PATH = '/refund-calculator';

const PROCESSING_TIME = '/german-pension-refund-processing-time';
const WAITING_PERIOD = '/post/german-pension-refund-waiting-period';
const GUIDE = '/post/how-to-get-a-german-pension-refund';

export const CALC_META = {
  title: 'German Pension Refund Calculator & Eligibility Check',
  description:
    'Check if you may qualify for a German pension refund. Estimate your refund before fees using your contribution dates and gross salary. Free, no sign-up.',
};

export const CALC_HERO = {
  h1: 'German Pension Refund Calculator',
  intro: [
    'Check whether you may qualify for a German pension refund and estimate how much you could get back. Our free calculator uses the pension contribution rates and earnings ceilings for the actual years you worked in Germany, including historical differences between East and West Germany.',
    'Have your employment dates and average gross monthly salary ready. No sign-up or email address required.',
  ],
  /**
   * Once, under the calculator. True because the rules and the estimate run
   * in the browser and the calculator sends no answers before a submit
   * (`hooks/useEligibilityCheck.tsx`); keep it that way or remove this.
   */
  privacy:
    'The calculation runs in your browser. Your inputs aren’t sent to us just because you calculate. If you submit a request, we receive and store the contact and calculation details we need to handle it.',
};

/** [bold lead, rest] of the three numbered steps. */
export const CALC_HOW_TO = {
  h2: 'How to Use the Calculator',
  steps: [
    [
      'Check your eligibility.',
      'Choose your citizenship and where you live now. Enter the last month you paid compulsory pension contributions in Germany. Add a second citizenship if you have one and answer any follow-up questions.',
    ],
    [
      'Estimate your refund.',
      'Enter the first month you contributed. Check the number of contribution months and subtract any full months when you paid no contributions. Select East or West Germany and enter your average gross monthly salary (Brutto) in the currency shown.',
    ],
    [
      'Read your result.',
      'For a regular employee, the estimate shows your share of German pension contributions before any service fee. Your employer’s share is excluded. Deutsche Rentenversicherung (DRV) decides whether you qualify and calculates the actual refund from your official insurance record (Versicherungsverlauf).',
    ],
  ] as Array<[string, string]>,
};

const b = (x: string): Span => ({ k: 'b', x });

/** "How do I calculate my German pension refund?" (after section 02). */
export const CALC_FORMULA = {
  id: 'how-do-i-calculate-my-german-pension-refund',
  h2: 'How do I calculate my German pension refund?',
  intro: [
    {
      t: 'p',
      x: 'If you worked in Germany as a regular employee, your potential refund generally corresponds to the pension contributions deducted from your gross salary. Your employer’s contributions are excluded.',
    },
    {
      t: 'p',
      x: 'Since 2018, the standard employee contribution rate has been 9.3% of your gross salary, up to a certain monthly limit.',
      sp: [b('9.3% of your gross salary')],
    },
  ] as Block[],
  /** One paragraph with an external link (new tab, no referrer). */
  ceiling: {
    before:
      'Germany sets a maximum amount of your salary on which pension contributions are calculated. This is called the ',
    term: 'pension contribution ceiling',
    link: {
      label: 'Beitragsbemessungsgrenze',
      href: 'https://rvrecht.deutsche-rentenversicherung.de/SharedDocs/rvRecht/07_AktuelleWerte/A-C/awert_bybmgz.html',
    },
    after:
      'If you earn more than this amount, you pay no additional pension contributions on the income above it.',
  },
  formula: [
    {
      t: 'p',
      x: 'The ceiling is adjusted regularly. Until the end of 2024, it also differed between East and West Germany.',
    },
    {
      t: 'p',
      x: 'If your pay stayed below the ceiling each month and you paid the standard employee rate from 2018 onwards, you can use this simple formula.',
    },
    {
      t: 'p',
      x: 'Average gross monthly salary × 9.3% × months of contributions = estimated refund',
      sp: [
        b(
          'Average gross monthly salary × 9.3% × months of contributions = estimated refund'
        ),
      ],
    },
    {
      t: 'p',
      x: 'For example, if you earned €4,000 gross per month and contributed for two years, your estimated refund would be €4,000 × 9.3% × 24 months = €8,928.',
      sp: [b('€4,000 × 9.3% × 24 months = €8,928')],
    },
  ] as Block[],
  salary: {
    id: 'german-pension-refund-examples-by-salary',
    h3: 'German pension refund examples by salary',
    intro:
      'The following examples assume regular employment throughout 2022 and 2023 at the standard employee contribution rate of 9.3%. All refund amounts are shown before any service fee.',
    /** [heading, short heading on phones] */
    head: [
      ['Gross monthly salary', 'Gross pay per month'],
      ['Monthly employee contribution', 'Your share per month'],
      ['Refund after 24 months', '24-month estimate'],
    ] as Array<[string, string]>,
    rows: [
      ['€3,000', '€279', '€6,696'],
      ['€4,000', '€372', '€8,928'],
      ['€5,000', '€465', '€11,160'],
      ['€6,000', '€558', '€13,392'],
    ] as Array<[string, string, string]>,
  },
  year: {
    id: 'why-does-the-year-i-worked-in-germany-matter',
    h3: 'Why does the year I worked in Germany matter?',
    blocks: [
      {
        t: 'p',
        x: 'Imagine you earned €8,000 gross per month in Munich throughout 2023 and 2024. Your salary stayed the same, but the pension contribution ceiling increased.',
      },
      {
        t: 'ul',
        items: [
          {
            x: '2023 — You paid 9.3% on the first €7,300 of your monthly salary, resulting in a monthly contribution of €678.90.',
            sp: [b('2023')],
          },
          {
            x: '2024 — The ceiling increased to €7,550, raising your monthly contribution to €702.15.',
            sp: [b('2024')],
          },
        ],
      },
      {
        t: 'p',
        x: 'Over those 24 months, your total employee contributions amounted to €16,572.60. The calculator rounds this to €16,573.',
        sp: [b('€16,572.60'), b('€16,573')],
      },
      {
        t: 'p',
        x: 'Simply multiplying your full salary by 9.3% would have given you an estimate of €17,856 — more than €1,280 too high.',
      },
      {
        t: 'p',
        x: 'Our German pension refund calculator automatically applies the contribution rates and ceilings for each year you worked in Germany, including historical East and West German differences and employment periods dating back to 1975.',
      },
    ] as Block[],
  },
  check: {
    id: 'can-i-check-my-pension-contributions-myself',
    h3: 'Can I check my pension contributions myself?',
    blocks: [
      {
        t: 'p',
        x: 'Yes. If you have your German annual wage tax certificates (Lohnsteuerbescheinigungen), look for box 23a. It shows your employee contributions to the German statutory pension insurance system. Box 22a shows your employer’s contributions.',
        sp: [b('box 23a')],
      },
      {
        t: 'p',
        x: 'Add up the amounts in box 23a for each year you worked in Germany to get an indication of your potential refund.',
      },
      {
        t: 'p',
        x: 'Deutsche Rentenversicherung (DRV) determines your actual refund based on your official pension insurance record (Versicherungsverlauf).',
      },
      {
        t: 'p',
        x: 'Read the complete German pension refund guide',
        sp: [
          {
            k: 'a',
            x: 'Read the complete German pension refund guide',
            href: GUIDE,
          },
        ],
      },
    ] as Block[],
  },
};

/** Contracting states in handoff order: [link text, registry slug]. */
const CONTRACTING_STATES: Array<[string, string]> = [
  ['USA', 'usa'],
  ['India', 'india'],
  ['Canada', 'canada'],
  ['Australia', 'australia'],
  ['Brazil', 'brazil'],
  ['Japan', 'japan'],
  ['South Korea', 'southkorea'],
  ['the Philippines', 'thephilippines'],
  ['Israel', 'israel'],
  ['Türkiye', 'turkey'],
  ['Albania', 'albania'],
  ['Moldova', 'moldova'],
  ['North Macedonia', 'north-macedonia'],
  ['Bosnia and Herzegovina', 'bosnia-herzegovina'],
  ['Kosovo', 'kosovo'],
  ['Montenegro', 'montenegro'],
  ['Serbia', 'serbia'],
  ['Chile', 'chile'],
  ['Morocco', 'morocco'],
  ['Tunisia', 'tunisia'],
  ['Uruguay', 'uruguay'],
];

const countrySpans: Span[] = CONTRACTING_STATES.map(([text, slug]) => {
  const entry = findCountry(slug);
  return { k: 'a', x: text, href: entry ? countryHref(entry) : '/' + slug };
});

export interface CalcRuleSection {
  id: string;
  h3: string;
  blocks: Block[];
}

export const CALC_RULES = {
  h2: 'Who can claim a German pension refund?',
  sections: [
    {
      id: 'nationality',
      h3: 'Nationality',
      blocks: [
        {
          t: 'p',
          x: 'Your eligibility for a German pension refund depends on your citizenship, where you live, how long you contributed to the German pension system and when your compulsory pension insurance ended.',
        },
        {
          t: 'p',
          x: 'Select your country of citizenship below to check the rules that apply to you.',
        },
        {
          t: 'p',
          x: 'USA, India, Canada, Australia, Brazil, Japan, South Korea, the Philippines, Israel, Türkiye, Albania, Moldova, North Macedonia, Bosnia and Herzegovina, Kosovo, Montenegro, Serbia, Chile, Morocco, Tunisia and Uruguay.',
          sp: countrySpans,
        },
        {
          t: 'p',
          x: 'All country guides (A–Z)',
          sp: [
            {
              k: 'a',
              x: 'All country guides (A–Z)',
              href: COUNTRY_DIRECTORY.path,
            },
          ],
        },
        {
          t: 'p',
          x: 'Citizens of Germany, the EU, the EEA (Norway, Iceland, Liechtenstein), Switzerland and the UK keep the right to contribute to the German pension system even after leaving Germany — which means no refund before retirement age, and a second citizenship from one of these countries has the same effect. Their contributions are not lost: with at least 60 contribution months (counting insurance across the EU), they earn a German pension at retirement age — and if the 60 months are not reached by then, a refund becomes possible at that point.',
        },
      ],
    },
    {
      id: 'where-you-live',
      h3: 'Where You Live',
      blocks: [
        {
          t: 'p',
          x: 'Living in the EU or the UK blocks the refund for everyone, whatever the passport — residents there keep voluntary-insurance rights, and a live right to contribute is exactly what refund law rules out. One country outside Europe joins the list: India blocks the refund for every nationality except Indian citizens, thanks to a one-of-a-kind clause in the Germany–India agreement. Beyond that, residence-specific rules follow citizenship: Israeli citizens claim only from outside Israel, Japanese citizens face their contribution cap only while living in Japan, and citizens of Bosnia and Herzegovina, Kosovo, Montenegro and Serbia claim only from outside those four states (North Macedonia is not on that list).',
        },
      ],
    },
    {
      id: 'duration-of-work',
      h3: 'How many months did you contribute in Germany?',
      blocks: [
        {
          t: 'p',
          x: 'If you paid German pension contributions for 5 years (60 months) or more and are a citizen of one of the following countries, you cannot claim a refund before retirement age: USA, India, Australia, Canada, Brazil, Albania, Moldova, North Macedonia, the Philippines, South Korea and Uruguay.',
        },
        {
          t: 'p',
          x: 'Japanese citizens face the 5-year limit only while living in Japan — outside Japan, no limit applies. Israeli citizens can claim at any contribution count while living outside Israel. Citizens of Bosnia and Herzegovina, Kosovo, Montenegro and Serbia have no contribution limit once outside the four states — and neither do citizens of Türkiye, Chile, Morocco or Tunisia, anywhere outside the EU, the UK and India.',
        },
        {
          t: 'p',
          x: 'The number of contribution months can differ from the length of your employment. Even one day of insured employment can make a calendar month count in full. Certain additional periods, including recognised child-raising periods, can also count towards the 60-month limit.',
        },
        {
          t: 'p',
          x: 'Your official German pension insurance record (Versicherungsverlauf) shows which periods have been recorded.',
        },
      ],
    },
    {
      id: 'waiting-period',
      h3: 'When can I apply for a German pension refund?',
      blocks: [
        {
          t: 'p',
          x: 'For a standard refund before retirement age, you must wait 24 full calendar months after your last month of compulsory pension insurance that counts towards the waiting period.',
          sp: [b('24 full calendar months')],
        },
        {
          t: 'p',
          x: 'This can include compulsory pension insurance in Germany, another EU country, the UK, Türkiye, Bosnia and Herzegovina, Kosovo, Montenegro, North Macedonia or Serbia.',
        },
        {
          t: 'p',
          x: 'Your deregistration date doesn’t start the clock. A new period of relevant compulsory pension insurance can restart the waiting period.',
        },
        {
          t: 'p',
          x: 'For example, if December 2024 was your last month of relevant compulsory pension insurance and nothing restarted the waiting period, you can apply from 1 January 2027, provided you meet the other eligibility requirements.',
          sp: [b('1 January 2027')],
        },
        {
          t: 'p',
          x: 'Check my earliest filing date',
          sp: [
            {
              k: 'a',
              x: 'Check my earliest filing date',
              href: WAITING_PERIOD,
            },
          ],
        },
      ],
    },
  ] as CalcRuleSection[],
};

export const CALC_REFUNDS = {
  h2: 'What is the average German pension refund?',
  blocks: [
    {
      t: 'p',
      x: 'In {{M-04.reviewMonth}}, we reviewed the refunds paid into our German partner law firm’s escrow account for our clients that year.',
    },
    {
      t: 'p',
      x: 'The average gross pension refund was {{M-04.meanShort}}, with a median of {{M-04.medianShort}}.',
      sp: [b('{{M-04.meanShort}}'), b('{{M-04.medianShort}}')],
    },
    {
      t: 'p',
      x: 'Across all nationalities, our records include completed refunds ranging from {{M-17.rangeHome}}.',
    },
    {
      t: 'p',
      x: 'Your own refund may be higher or lower. It depends on your gross earnings, the number of months you contributed and the contribution rates and earnings ceilings that applied during your employment in Germany.',
    },
  ] as Block[],
};

export const CALC_FAQ_H2 = 'Frequently asked questions';

/** Visible only: this page puts out no FAQPage (markup addendum, 30 Dec). */
export const CALC_FAQ: FaqItem[] = [
  {
    q: 'Does the calculator guarantee a refund?',
    a: 'No. The calculator gives you an estimate based on your answers. Deutsche Rentenversicherung checks your insurance record and decides whether you qualify and how much can be refunded.',
  },
  {
    q: 'Can I use the calculator without my payslips?',
    a: 'Yes. You can use your approximate gross monthly salary and the dates you paid German pension contributions. If you find your annual wage tax certificates later, you can compare the estimate with your contributions in box 23a.',
  },
];

export const CALC_CLOSE = {
  h2: 'Ready to claim your German pension refund?',
  apply:
    'You can apply directly to Deutsche Rentenversicherung for free. If you’d like us to manage your claim, we prepare your documents, our German partner law firm reviews and submits your application, and we handle correspondence with the pension office.',
  fee: {
    before: 'Our service fee is ',
    link: {
      label: '{{FEE-01.rate}} of the refund you receive',
      href: '/pricing',
    },
    between: ', capped at ',
    cap: '{{FEE-01.cap}} including VAT',
    after: '. There’s no minimum fee and nothing to pay upfront.',
  },
  promise: 'No refund, no service fee.',
  times: {
    label: 'See our processing times and methodology',
    href: PROCESSING_TIME,
  },
  /** The header's claim entry. */
  cta: { label: 'Start My Claim', href: '/get-your-refund' },
};

/** Structured-data texts (`lib/jsonld-calculator.ts`). */
export const CALC_SCHEMA = {
  webPageName: 'German Pension Refund Calculator',
  webPageDescription:
    'Check whether you may qualify for a German pension refund and estimate your employee contributions before fees. Free to use, with no sign-up required.',
  appName: 'German Pension Refund Calculator',
  appDescription:
    'A free preliminary eligibility check and estimate of German statutory pension contributions for employees claiming their own contributions before retirement age. The estimate uses the contribution months, average gross monthly pay and region entered, with historical rates and earnings ceilings. Deutsche Rentenversicherung determines eligibility and the final amount.',
  serviceName: 'German Pension Refund Service',
  serviceDescription:
    'Germany Pension Refund helps clients prepare their refund claim. Its German partner law firm reviews and submits the application. The service fee is {{FEE-01.rate}} of the refund, capped at {{FEE-01.cap}} including VAT. No upfront payment and no minimum fee. No refund, no service fee.',
};
