// German Pension Refund for Indian Citizens. Written by hand from the India
// page handover of 30 December 2026 (and its markup addendum): do not run
// scripts/convert-country-pages.mjs over this file. Blocks marked "kept" are
// unchanged from the 3 September 2026 handoff.
import { INDIA_FEATURED_REVIEW, INDIA_REVIEW_CARDS } from '../reviews-india';
import type { CountryPageData, Span } from '../types';

const DRV_INDIA =
  'https://rvrecht.deutsche-rentenversicherung.de/SharedDocs/rvRecht/02_GRA_EU_SVA/04_Laender/Indien/gra_indien_15_byes.html';
const DRV_INDIA_ART_11 =
  'https://rvrecht.deutsche-rentenversicherung.de/SharedDocs/rvRecht/02_GRA_EU_SVA/04_Laender/Indien/SVA_Indien/gra_indien_sva_2011_a_0011.html';
const DRV_SGB6_210 =
  'https://rvrecht.deutsche-rentenversicherung.de/SharedDocs/rvRecht/01_GRA_SGB/06_SGB_VI/pp_0201_225/gra_sgb006_p_0210.html';
const PROVENEXPERT = 'https://www.provenexpert.com/germany-pension-refund/';

/**
 * The explainer video of the published Wix page. Third-party host: the file
 * has to move to our own hosting before the Wix site is switched off.
 * `preload="none"` in the player keeps the browser from contacting it until
 * the visitor presses play.
 */
export const INDIA_VIDEO_SRC =
  'https://video.wixstatic.com/video/4a4b7f_a307a701d22546d0a1d5f3b62ff43690/1080p/mp4/file.mp4';

const bold = (x: string): Span => ({ k: 'b', x });
const link = (x: string, href: string): Span => ({ k: 'a', x, href });
/** Source on another site. */
const source = (x: string, href: string): Span => ({
  k: 'a',
  x,
  href,
  rel: 'noopener noreferrer',
});

const page: CountryPageData = {
  slug: 'india',
  title: 'German Pension Refund for Indians: Claim From India',
  meta: 'Back in India after working in Germany? Check when you can claim a German pension refund, how EPF affects eligibility and how much you could get back.',
  h1: '🇮🇳 German Pension Refund for Indian Citizens',
  archetype: 'august',
  version: '30 December 2026',
  hero: [
    {
      t: 'p',
      x: 'You can apply for a German pension refund from India even while paying into the Employees’ Provident Fund (EPF). Your EPF contributions don’t restart Germany’s 24-month waiting period.',
    },
  ],
  // The revised opening replaces the trust line and the bullets.
  trust: '',
  bullets: [],
  opening: {
    intro:
      'You may qualify for a refund before retirement age if all three conditions apply.',
    checklist: [
      {
        x: 'You have fewer than 60 months of German pension contributions.',
        sp: [bold('fewer than 60 months')],
      },
      {
        x: 'You live in India or another eligible country outside the EU and the UK.',
        sp: [bold('outside the EU and the UK')],
      },
      {
        x: 'At least 24 full calendar months have passed since your last period of compulsory pension insurance in Germany or another country that counts.',
        sp: [
          link(
            '24 full calendar months',
            '/post/german-pension-refund-waiting-period'
          ),
        ],
      },
    ],
    rating: {
      x: 'Over {{M-15.rating}} on ProvenExpert from {{M-16.countMoreThan}} reviews',
      sp: [source('ProvenExpert', PROVENEXPERT)],
    },
    primary: { label: 'Start My Claim', href: '/get-your-refund' },
    secondary: { label: 'Estimate My Refund', href: '/refund-calculator' },
    note: 'Indian rupee (INR) payouts available. No German bank account needed. No refund, no service fee.',
    review: INDIA_FEATURED_REVIEW,
    video: {
      src: INDIA_VIDEO_SRC,
      title: 'German pension refunds for Indian citizens',
    },
  },
  sections: [
    {
      id: 'do-i-qualify',
      kind: 'qualify',
      h2: 'Do I qualify for a German pension refund as an Indian citizen?',
      blocks: [
        {
          t: 'p',
          x: 'In most cases, yes. If you meet the three conditions above, you can apply from India.',
        },
        {
          t: 'p',
          x: 'Your German pension insurance record (Versicherungsverlauf) shows which months count towards the 60-month limit. You can start your eligibility check even if you don’t have a copy.',
        },
        {
          t: 'p',
          x: 'For the waiting period, check when you were last covered by compulsory pension insurance in Germany, another EU country, the UK, Türkiye, Bosnia and Herzegovina, Kosovo, Montenegro, North Macedonia or Serbia. If you worked in any of these countries after leaving Germany, your earliest filing date may change.',
        },
        {
          t: 'p',
          x: 'Deutsche Rentenversicherung (DRV) checks your insurance record and decides your claim.',
          sp: [source('Deutsche Rentenversicherung (DRV)', DRV_INDIA)],
        },
      ],
    },
    {
      id: 'the-60-month-rule-for-indian',
      kind: 'sixty-month',
      h2: 'The 60-month rule for Indian citizens',
      blocks: [
        {
          t: 'p',
          x: 'A calendar month counts in full even if you paid German pension contributions for just one day. Count each month once. Check your record for any additional contribution months, for example from child-raising or certain unemployment benefits.',
        },
        {
          t: 'h3',
          x: 'I worked in Germany for five years. Can I still claim?',
        },
        {
          t: 'p',
          x: 'Possibly. Two people who worked in Germany for about five years can have different answers.',
        },
        {
          t: 'p',
          x: '36 German months. Your Indian employer posted you to Germany for two years under a valid Certificate of Coverage. You remained insured only in India. You then paid German pension contributions from January 2022 to December 2024. With no other German contribution months, you have 36. You may qualify.',
          sp: [bold('36 German months.')],
        },
        {
          t: 'p',
          x: '60 German months. You worked in a job covered by German pension insurance from 31 January 2020 to 1 December 2024. Both partial months count. You reach 60 months even though you worked for less than five full years. That rules out the standard refund for Indian citizens before retirement age.',
          sp: [bold('60 German months.')],
        },
        {
          t: 'p',
          x: 'With 60 or more German contribution months, you can generally claim a German old-age pension once you reach Germany’s standard retirement age, even if you live in India.',
        },
        {
          t: 'cta',
          items: [
            { label: 'Free Refund Calculator', href: '/refund-calculator' },
          ],
        },
      ],
    },
    {
      id: 'do-indian-epf-or-eps-years',
      kind: 'local-scheme',
      h2: 'Do EPF, EPS or NPS contributions count towards the German 60 months?',
      blocks: [
        {
          t: 'p',
          x: 'No. If you have 45 German contribution months, ten years in an Indian scheme still leave you with 45 German months for this refund test.',
        },
        {
          t: 'p',
          x: 'A different five-year test applies when DRV checks eligibility for a German old-age or survivor’s pension. Under the Germany–India agreement, qualifying Indian insurance periods can count towards that test.',
          sp: [source('Germany–India agreement', DRV_INDIA)],
        },
        {
          t: 'p',
          x: 'Receiving an Indian pension doesn’t by itself prevent a German refund. But if you qualify for that pension only because your German insurance periods were counted, you can’t get a refund of your German contributions.',
        },
        {
          t: 'p',
          x: 'A refund ends your existing German statutory pension insurance relationship. You generally lose all German statutory pension rights built up through the end of the month you applied, including rights from periods for which you receive no refund. Your Indian insurance periods remain unaffected.',
          sp: [source('German statutory pension rights', DRV_SGB6_210)],
        },
      ],
    },
    {
      id: 'living-in-india-the-rule-nobody',
      kind: 'residence',
      h2: 'Can I claim from India if my citizenship has changed?',
      blocks: [
        {
          t: 'p',
          x: 'Your current citizenship matters. An Indian citizen can apply while living in India if the other conditions are met. If you now hold a different citizenship, living in India can give you the right to make voluntary German pension contributions. That right can prevent a refund before retirement age.',
        },
        {
          t: 'p',
          x: 'If you hold an Overseas Citizen of India (OCI) card, use your current passport when checking eligibility. Tell us about any other citizenship you hold.',
        },
        {
          // Residence figure (clients living in India), not the citizens' one.
          t: 'p',
          x: '{{M-10.sentence.india}} This group is based on where clients lived, regardless of citizenship.',
        },
      ],
    },
    {
      id: 'when-can-you-apply',
      kind: 'waiting-period',
      h2: 'When can you apply?',
      blocks: [
        {
          t: 'p',
          x: 'If December 2024 was your last month of compulsory insurance that counts, the 24 full calendar months run from January 2025 through December 2026. You can apply from 1 January 2027 if you meet the other conditions.',
        },
        {
          t: 'p',
          x: 'Count from the end of compulsory insurance, even if you deregistered from Germany later. If you start a new job covered by one of the pension systems listed above before you apply, you may need to count 24 months again from the end of that coverage.',
        },
        {
          t: 'p',
          x: 'If you’ve lived or worked in the EU or the UK since leaving Germany, tell us before you apply. This can affect your eligibility and filing date. If you receive a refund you weren’t entitled to, you may have to pay it back.',
        },
        {
          t: 'p',
          x: 'Check my earliest filing date',
          sp: [
            link(
              'Check my earliest filing date',
              '/post/german-pension-refund-waiting-period'
            ),
          ],
        },
      ],
    },
    // kept, except the row about a posting by an Indian employer
    {
      id: 'which-jobs-in-germany-actually-paid',
      kind: 'years',
      h2: 'Which jobs in Germany actually paid pension contributions?',
      blocks: [
        {
          t: 'p',
          x: 'Not every stint in Germany creates refundable months — the deciding question is whether statutory pension contributions were deducted for you. The short map:',
          sp: [],
        },
        {
          t: 'table',
          rows: [
            ['Your situation in Germany', 'What it means for the refund'],
            [
              'Regular employment — including with an EU Blue Card',
              'Normal mandatory pension deductions. The Blue Card is a residence title, not an insurance status: employment under it is insured like any other job. Months count; the employee share is refundable.',
            ],
            [
              'Working student (Werkstudent)',
              'The student privilege exempts health and unemployment insurance — not pension insurance. Above the minijob threshold, pension contributions were deducted: those months count and the employee share is refundable.',
            ],
            [
              'Minijob',
              'Two cases. If you paid the small employee top-up (the default since 2013), that own share is refundable. If you opted out, only flat-rate employer contributions flowed — and there is no employee share to refund. An exempt minijob with flat-rate contributions also neither blocks nor restarts the 24-month waiting period.',
            ],
            [
              'Scholarship or stipend (e.g., a PhD stipend without an employment contract)',
              'No employment relationship, no pension contributions — nothing counts and nothing is refundable from those months. An insured job held alongside counts normally.',
            ],
            [
              'Posted to Germany by an Indian employer',
              'Check the dates on your Certificate of Coverage and your German payslips. If you remained covered only in India during the posting, you paid no German pension contributions for that period. Months of insured employment in Germany before or after the posting can still count.',
            ],
            [
              'Self-employed in Germany',
              'Usually no mandatory pension insurance. Where voluntary or compulsory self-employed contributions were paid, they refund at 50% — the payer bore both halves, and one half is treated like the never-refundable employer share.',
            ],
          ],
        },
        {
          t: 'p',
          x: 'Unsure which case was yours? Only the official insurance record decides — date spans and payslip memories are estimates. We obtain and review the relevant account information during the managed process where required.',
          sp: [],
        },
      ],
    },
    {
      id: 'how-much-can-you-get-back',
      kind: 'amount',
      label: 'Refund amount',
      h2: 'How much can you get back?',
      blocks: [
        { t: 'p', x: '{{M-06.sentence.india}}' },
        {
          t: 'p',
          x: 'Across all nationalities, our records include completed refunds from {{M-17.rangeHome}}. Your own refund depends on the contributions recorded in your name.',
        },
        // kept: the list and the words that introduce it
        { t: 'p', x: 'Refundable contributions include:' },
        {
          t: 'ul',
          items: [
            {
              x: '100% of the pension contributions withheld from your salary during employment in Germany.',
              sp: [],
            },
            {
              x: '50% of voluntary contributions made, such as those from freelance work.',
              sp: [],
            },
            {
              x: 'Adjustments for contributions added or deducted through pension equalization after a divorce before a German court.',
              sp: [],
            },
          ],
        },
        {
          t: 'p',
          x: 'For regular employees, the standard employee share has been {{STAT-2026.employeeRate}} of gross pay since 2018, up to the earnings ceiling for each year. The monthly ceiling is {{STAT-2026.ceiling2026}} in 2026 and {{STAT-2026.ceiling2027}} from 1 January 2027. A higher ceiling in a later year doesn’t change what you paid in earlier years.',
        },
        { t: 'h3', x: 'What would I keep after the service fee?' },
        {
          // Fixed illustration: not connected to the quarterly figures.
          t: 'p',
          x: 'Take the example of 36 German contribution months from January 2022 to December 2024. At a gross monthly salary of €5,000, your regular employee contribution was €465 a month.',
        },
        {
          t: 'ul',
          items: [
            { x: '36 × €465 = €16,740 gross refund' },
            { x: 'Our service fee including VAT = €1,632.15' },
            {
              x: 'Balance after our fee = €15,107.85',
              sp: [bold('Balance after our fee = €15,107.85')],
            },
          ],
        },
        {
          t: 'p',
          x: 'This example assumes the full €16,740 is refundable. DRV determines the actual amount. Optional services, certification, bank charges and currency conversion costs are excluded.',
        },
        {
          t: 'p',
          x: 'Estimate My Refund',
          sp: [link('Estimate My Refund', '/refund-calculator')],
        },
      ],
    },
    {
      id: 'how-much-does-it-cost-to',
      kind: 'cost',
      h2: 'How much does it cost to claim my refund?',
      blocks: [
        {
          t: 'p',
          x: 'You can apply directly to Deutsche Rentenversicherung for free. If you ask us to handle your claim, our service fee is 9.75% of the refund you receive, capped at €2,500 including VAT. There’s no minimum fee and nothing to pay upfront. No refund, no service fee.',
          sp: [link('9.75% of the refund you receive', '/pricing')],
        },
        {
          t: 'p',
          x: 'Our German partner law firm reviews and submits your application. We handle correspondence with the pension office. Separate representation in an objection, appeal or court case is outside the standard service.',
        },
        {
          t: 'cta',
          placement: 'india-how-much-does-it-cost-to',
          items: [
            {
              label: 'Start My Claim',
              href: '/get-your-refund',
              claimStart: 'button',
            },
          ],
        },
      ],
    },
    // kept
    {
      id: 'what-you-need-to-apply',
      kind: 'intake',
      h2: 'What you need to apply',
      blocks: [
        {
          t: 'p',
          x: "Less than you'd fear: your valid passport, your German pension number (Versicherungsnummer) — our German social security number guide explains where to find it — your approximate employment dates and employers, your current address and bank details, plus your deregistration certificate (Abmeldung), if you have one. Missing something? Paperwork rarely survives an intercontinental move intact — we can help recover your pension number, and German deregistration is available as an optional €50 add-on (including VAT). You don't need to obtain your insurance record yourself first: we obtain and review the relevant account information during the managed process where required.",
          sp: [
            {
              k: 'a',
              x: 'our German social security number guide',
              href: 'https://www.germanypensionrefund.com/post/german-social-security-number',
            },
          ],
        },
      ],
    },
    // kept
    {
      id: 'certified-signatures',
      kind: 'certification',
      h2: 'Is the process digital?',
      blocks: [
        {
          t: 'p',
          x: 'For most clients, yes — you submit your details and sign everything online, and we handle the communication with the pension office. One document needs an analog moment: a short Certificate of Life and Nationality we prepare for you, which must be confirmed by a notary or another authority accepted by the responsible pension office. Online notarization is often accepted, and a local notary works too — many clients send us the scan the same day (any local notary or certification cost is borne by the client). And when DRV Oldenburg-Bremen is the office responsible for your refund, we prepare the power of attorney and payment declaration and ask you to send us the signed originals — a limited exception rather than the rule.',
          sp: [],
        },
      ],
    },
    {
      id: 'can-you-apply-directly-without-a',
      kind: 'other',
      h2: 'Can you apply directly, without a service?',
      blocks: [
        {
          t: 'p',
          x: 'Yes. If you live in India, start with form V0901. Check the identity and citizenship certification instructions and prepare the separate payment declaration requested for your account. Our English guide to V0901 walks you through the form.',
          sp: [
            link('payment declaration', '/a1310-payment-declaration'),
            link(
              'English guide to V0901',
              '/v0901-pension-refund-form-english'
            ),
          ],
        },
        {
          t: 'p',
          x: 'Find the pension office that handles your claim, keep a copy of everything you submit and make sure you can receive and answer follow-up letters in German.',
          sp: [
            link(
              'Find the pension office that handles your claim',
              '/post/which-german-pension-office-handles-your-claim'
            ),
          ],
        },
      ],
    },
    {
      id: 'getting-paid',
      kind: 'payout',
      h2: 'Can I receive my German pension refund in Indian rupees?',
      blocks: [
        {
          t: 'p',
          x: 'Yes. The transfer can be made to your Indian bank account in Indian rupees (INR). You don’t need a German bank account.',
        },
        {
          t: 'p',
          x: 'Deutsche Rentenversicherung pays the refund in euros into our German partner law firm’s escrow account. After our service fee is deducted, the law firm can send the balance to you in rupees.',
        },
        {
          t: 'p',
          x: 'Bank charges and currency conversion costs may apply. Payments to a third-party account require an account-holder declaration and compliance checks. Bank restrictions and sanctions can limit the accounts and currencies available.',
        },
      ],
    },
    {
      id: 'how-long-does-it-take-to',
      kind: 'timing',
      h2: 'How long does it take to process a German pension refund for Indian citizens?',
      blocks: [
        {
          // All nationalities, not only Indian citizens.
          t: 'p',
          x: 'In our {{M-12.reviewMonth}} review of the {{M-12.total}} most recent completed refunds across all nationalities, {{M-12.count}} ({{M-12.pct}}) reached our partner law firm’s escrow account within {{M-12.days}} days. The median was {{M-19.medianDays}} days.',
        },
        {
          t: 'p',
          x: 'We measured the time from submission of a complete application until the refund reached escrow. The transfer to your bank account comes afterwards. Individual processing times vary.',
        },
        {
          t: 'p',
          x: 'See the full data and methodology.',
          sp: [
            link(
              'See the full data and methodology.',
              '/german-pension-refund-processing-time'
            ),
          ],
        },
        {
          t: 'p',
          x: 'If the pension office needs more information, we follow up and keep you informed.',
        },
      ],
    },
    {
      id: 'did-your-spouse-or-parent-work',
      kind: 'family',
      h2: 'Did your spouse or parent work in Germany?',
      blocks: [
        {
          t: 'p',
          x: 'If your spouse or parent died after working in Germany, you may qualify for a German survivor’s pension even if they paid into the German pension system for less than five years.',
        },
        {
          t: 'p',
          x: 'Under the Germany–India agreement, qualifying Indian insurance periods can count towards the five-year requirement. For example, 36 months of German pension insurance followed by 24 qualifying months in India meet that requirement. In this case, a refund is ruled out. The pension office checks whether you meet the other conditions for a survivor’s pension.',
          sp: [
            source('Germany–India agreement', DRV_INDIA_ART_11),
            bold(
              '36 months of German pension insurance followed by 24 qualifying months in India'
            ),
          ],
        },
        {
          t: 'p',
          x: 'If no German survivor’s pension is payable because the qualifying period wasn’t met, a surviving spouse, registered civil partner or, in some cases, a child may be able to claim a refund.',
        },
        {
          t: 'p',
          x: 'There’s no 24-month wait for this refund. The four-year limitation period generally starts at the end of the calendar year in which your spouse or parent died.',
          sp: [bold('There’s no 24-month wait for this refund.')],
        },
        {
          t: 'p',
          x: 'Read our German widow’s pension guide or see survivor claims in the complete refund guide.',
          sp: [
            link('German widow’s pension guide', '/post/german-widow-pension'),
            // Heading id of the revised guide (markup addendum, 30 Dec 2026).
            link(
              'survivor claims in the complete refund guide',
              '/post/how-to-get-a-german-pension-refund#ki5ea8658'
            ),
          ],
        },
      ],
    },
    {
      id: 'more-reviews-from-our-clients',
      kind: 'reviews',
      h2: '🇮🇳 Recent Reviews from Indian Clients',
      blocks: [
        {
          t: 'p',
          x: 'Here’s what Indian clients shared about their experience with us on Google, ProvenExpert and Trustpilot.',
        },
      ],
      reviews: {
        cards: INDIA_REVIEW_CARDS,
        rating: {
          x: 'Rated {{M-15.ratingExactWords}} on ProvenExpert, based on {{M-16.countMoreThan}} reviews, including reviews from three other sources (checked {{M-15.checkedOn}}).',
          sp: [
            bold('{{M-15.ratingExactWords}}'),
            source('ProvenExpert', PROVENEXPERT),
          ],
        },
        more: { label: 'More Reviews', href: '/testimonials' },
      },
    },
  ],
  faq: [],
  closeTitle: 'Claim Your German Pension Refund from India',
  close: [
    {
      t: 'p',
      x: 'Check your eligibility for free and find out when you can claim your German pension refund. You can complete most of the process online and receive your refund in Indian rupees.',
    },
    {
      t: 'cta',
      placement: 'india-closing',
      items: [
        {
          label: 'Start My Claim',
          href: '/get-your-refund',
          claimStart: 'button',
        },
      ],
    },
    {
      t: 'p',
      x: 'Read the complete refund guide',
      sp: [
        link(
          'Read the complete refund guide',
          '/post/how-to-get-a-german-pension-refund'
        ),
      ],
    },
  ],
  closeDisclaimer: false,
  anchors: {
    'do-i-qualify': 'do-i-qualify',
    'getting-paid': 'getting-paid',
    'certified-signatures': 'certified-signatures',
  },
  schema: {
    graph: 'webpage',
    serviceName: 'German Pension Refund for Indian Citizens',
    audienceType: 'Indian citizens who worked in Germany',
    description:
      'Germany Pension Refund helps Indian citizens who worked in Germany apply for a refund of their German statutory pension contributions from abroad, including from India. Our German partner law firm reviews and submits the application.',
  },
};

export default page;
