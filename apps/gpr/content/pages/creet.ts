/**
 * /creet copy — verbatim from GPR_Creet_Page_NewPlatform_Brief_for_Karl
 * _2026-12-02.md § 7 (the […] notes and H1/H2/H3 labels stripped).
 * Partner landing for Creet (creet.in, India): noindex,follow, EN only, no
 * structured data. Figures are token references (brief § 4), never typed:
 *
 *   recovered_total            → M-14.amount · M-14.since
 *   seg_in_citizens_mean/median → M-06 (sentence)
 *   range_min · retained_range_max → M-17.low · M-17.high
 *   pts_*                      → TM-01 · M-12 (sentences)
 *   pe_score · pe_review_count · pe_checked → M-15.rating · M-16.countFloor
 *                                  · M-15.checkedOn
 *   annual employee_rate · bbg_monthly → STAT-2026.employeeRate · ceiling2026
 *
 * The amounts of the illustrative calculation (€8,000 · €32,364 · €35,712 ·
 * €3,348) are fixed text (brief § 4).
 */
import type { Block, PartnerSection, Span } from '@/content/types';
import { FUNNEL_ENTRY } from '@/content/registries/links';
import type { RichFaqItem } from '@/components/marketing/home/RichFaq';

export const PATH = '/creet';

const GUIDE = '/post/how-to-get-a-german-pension-refund';
const INDIA = '/india';
const PROCESSING_TIME = '/german-pension-refund-processing-time';
const PRICING = '/pricing';
const PROVEN_EXPERT = 'https://www.provenexpert.com/germany-pension-refund/';

const p = (x: string, sp?: Span[]): Block =>
  sp ? { t: 'p', x, sp } : { t: 'p', x };
const RULE: Span = { k: 'b', x: 'The rule:' };
const FOR_YOU: Span = { k: 'b', x: 'What it means for you:' };

export const CREET_META = {
  title: 'German Pension Refund for Creet Users: Check & Estimate',
  description:
    'Arrived from Creet? Check whether you qualify for a German pension refund as an Indian citizen and estimate your refund in a few quick questions.',
};

const NOTICE =
  'Germany Pension Refund is a private service. We are not part of or affiliated with Deutsche Rentenversicherung or any German government authority.';

export const CREET_HERO = {
  h1: 'From Creet? Check your German pension refund here',
  lead: 'You worked in Germany, a share of every payslip went into the German state pension, and you may already have a rough figure for what that adds up to. This page settles the two things that decide what happens next: whether you qualify as an Indian citizen, and what your refund is likely to come to. It takes a few quick questions.',
  noticeLabel: 'Service Notice',
  notice: p(NOTICE, [{ k: 'b', x: NOTICE }]),
  about: [
    p(
      'Who we are, in two sentences: Germany Pension Refund is a private Berlin service that has handled German pension contribution refunds since 2015; it is operated by ATLAES GmbH, Berlin. Our current retained records document more than {{M-14.amount}} recovered for clients since {{M-14.since}}.'
    ),
    p(
      'How you got here: Creet is a referral partner. It links to this page, and we pay Creet a share of our fee when a refund referred through it is completed. Your fee is the same as for every client, whichever way you reach us. Creet does not see or handle your claim, and it receives no client data from us — only anonymous totals, such as the number of referrals and completed refunds.'
    ),
  ] as Block[],
};

export const CREET_CHECK = {
  label: 'Check & estimate',
  h2: 'Check whether you qualify and estimate your refund',
  under:
    "Still inside the 24-month waiting period? Run the check anyway: it names the month from which your claim can be filed. You can create your account now, so that your claim is prepared and filed on the first possible date, or ask us to remind you when the date is near. The calculation itself runs in your browser — your inputs aren't sent to us just because you calculate. If you submit the form to start your refund, we receive and store the contact and calculation details needed to handle and follow up your request. The estimate is only as good as the figures you enter — the final amount always comes from your official insurance record.",
};

export const CREET_SECTIONS: PartnerSection[] = [
  {
    id: 'the-four-conditions',
    label: 'The four conditions',
    h2: 'The four conditions for Indian citizens',
    blocks: [
      p(
        'Before German retirement age, an Indian citizen can claim the refund when all four of the following hold on the day the application is filed.'
      ),
      {
        t: 'h3',
        x: '1. Citizenship — Indian, with no German, EU, EEA, Swiss or British passport',
      },
      p(
        'The rule: every citizenship you hold counts. A German, EU, EEA, Swiss or British passport blocks the refund before retirement age, even if you never use it — and that includes German citizenship gained by naturalisation. One narrow exception exists for people who left mandatory German insurance as civil servants or in a similar status; the complete guide explains it.',
        [RULE, { k: 'a', x: 'complete guide', href: GUIDE }]
      ),
      p(
        'What it means for you: with an Indian passport and no other, this condition is met. If a naturalisation is in progress anywhere, tell us before anything is filed: only the citizenships you actually hold on the filing date count, and a pending application is not yet a citizenship.',
        [FOR_YOU]
      ),
      { t: 'h3', x: '2. Fewer than 60 German contribution months' },
      p('The rule: 59 months qualifies, 60 does not.', [RULE]),
      p(
        "What it means for you: only German pension insurance months count — months of insured employment in Germany plus German credited months such as unemployment-benefit or child-raising periods, exactly as they appear in your German insurance record (Versicherungsverlauf). A calendar month with a single insured day counts in full. Years in India's EPF, EPS or NPS never count toward the 60 and never block a refund before retirement age. From 60 German months the refund before retirement age is closed: you have earned a German old-age pension instead, payable at retirement age wherever you live — India included.",
        [FOR_YOU]
      ),
      {
        t: 'h3',
        x: '3. Residence — outside the EU and the UK; living in India never blocks you',
      },
      p(
        'The rule: you live outside the EU and the UK when the claim is filed. Norway, Iceland, Liechtenstein and Switzerland are fine as countries of residence.',
        [RULE]
      ),
      p(
        "What it means for you: Indian citizens can claim from their home address in India — an exception no other nationality has: for every other nationality, living in India closes the refund. Dubai, Singapore, Toronto or Sydney work just as well. The exception follows your passport, not your roots: if you've since taken another citizenship, an OCI card doesn't count as Indian citizenship here — the refund then waits until you live outside India. (With a German, EU, EEA, Swiss or British passport there is no refund before retirement age wherever you live — condition 1.) A visit to Germany or the EU is not a problem — living there is.",
        [FOR_YOU]
      ),
      {
        t: 'h3',
        x: '4. The 24-month wait — counted from your last contribution month',
      },
      p(
        'The rule: 24 full calendar months must have passed since your last month of mandatory pension insurance in Germany, the EU, the UK, Türkiye, Bosnia and Herzegovina, Kosovo, Montenegro, North Macedonia or Serbia. The claim can be filed from the 1st of the 25th month. Filed earlier, it is rejected rather than parked.',
        [RULE]
      ),
      p(
        'What it means for you: last German contribution month March 2025 → earliest filing date 1 April 2027. The clock starts with your last insured month — normally your last month of work, or of German unemployment benefit if you drew it after your job ended — not with your deregistration or your flight home. A job in India, the Gulf, Singapore or North America leaves the clock alone. A job with mandatory pension insurance in the UK or an EU country restarts it from the month that job ends.',
        [FOR_YOU]
      ),
    ],
    after: [
      p(
        'The complete rules for Indian citizens, with the legal background, are on our India page.',
        [{ k: 'a', x: 'India page', href: INDIA }]
      ),
    ],
  },
  {
    id: 'what-the-estimate-is-based-on',
    label: 'The estimate',
    h2: 'What the estimate is based on',
    blocks: [
      p(
        "The refund is your own share of the pension contributions — the employee share, {{STAT-2026.employeeRate}} of gross pay since 2018. It was charged only up to a monthly ceiling, which is set anew every year ({{STAT-2026.ceiling2026}} in 2026). Pay above the ceiling of its year was never charged, so nothing comes back on it. You don't have to work any of this out. The check above does it for your own dates and salary: it applies the actual statutory employee contribution rate and monthly ceiling (Beitragsbemessungsgrenze) of every year back to 1975 — including Deutsche-Mark periods and East/West differences — rather than a flat percentage. You enter your dates and one average salary, and you get one figure."
      ),
      {
        t: 'note',
        x: 'Illustrative calculation — not a case result and not a promised amount; the exact figure always comes from your official insurance record.',
      },
      p(
        'A gross salary of €8,000 a month in western Germany from January 2021 to December 2024 was above the ceiling in all four years, so the refundable share is €32,364 — not the €35,712 that 9.3% of the full salary would give. The difference of €3,348 was never contributed and is not refundable.',
        [{ k: 'b', x: '€32,364' }]
      ),
      p(
        'What no estimate can see is your record: months without contributions, a period posted from India under a certificate of coverage, or a salary that changed over the years all move the number. The exact refund follows your official insurance record.'
      ),
    ],
  },
  {
    id: 'the-managed-route',
    label: 'What it costs',
    h2: 'If you qualify — the managed route, and what it costs',
    blocks: [
      p(
        'You can apply to Deutsche Rentenversicherung yourself, and the pension office charges no application fee. From India — or from wherever you live now — that usually means a paper application, finding the correct pension office and handling German correspondence yourself overseas. Our managed service takes that work over. Most clients complete their side online, and you pay our service fee only if your refund succeeds. What it covers:'
      ),
      {
        t: 'ul',
        items: [
          {
            x: 'Before anything is filed. We check your eligibility, prepare your refund application and payment documents from the information and evidence you provide, and obtain and review the relevant pension-account information where required. We identify the recommended first pension office — for Indian citizens usually DRV Nord, unless another carrier holds your account — and our German partner law firm reviews and submits the claim.',
            sp: [{ k: 'b', x: 'Before anything is filed.' }],
          },
          {
            x: 'While the pension office works. Its letters are received at a German address, scanned to you and explained in plain English. If the pension office writes to you directly by mistake, send us a scan straight away with the date you received it.',
            sp: [{ k: 'b', x: 'While the pension office works.' }],
          },
          {
            x: 'Payout. Your refund is paid through the escrow account operated by our German partner law firm; after the agreed fee is deducted, the balance is transferred to the bank account you nominate. No German bank account is required (details in the payout question below).',
            sp: [{ k: 'b', x: 'Payout.' }],
          },
          {
            x: 'Digital in most cases. You submit your details and sign online. Every client has their identity and signature confirmed using their passport or an accepted equivalent — digitally or by an accepted notary or public authority, depending on the route; any local notary or certification cost is borne by you. When DRV Oldenburg-Bremen is responsible for your refund, we prepare your power of attorney and payment declaration and ask you to send us the signed originals — a limited exception rather than the rule.',
            sp: [{ k: 'b', x: 'Digital in most cases.' }],
          },
        ],
      },
      p(
        "The fee: Our fee for the managed refund is 9.75% of the refunded amount, capped at €2,500 including VAT, with no upfront service fee and no minimum service fee. No refund, no service fee. It covers the agreed managed administrative scope, including our partner law firm's support within that scope. We do not provide legal services, advice or representation, and separate representation in an objection, appeal or court proceeding is not included automatically. Details",
        [
          { k: 'b', x: 'The fee:' },
          { k: 'a', x: 'Details', href: PRICING },
        ]
      ),
    ],
  },
  {
    id: 'what-to-expect',
    label: 'What to expect',
    h2: 'What to expect',
    blocks: [
      p(
        'Amount. {{M-06.sentence}} Our retained records include completed refunds from {{M-17.low}} to {{M-17.high}} across all nationalities. Neither figure predicts your own refund — that follows your record, and the check above estimates it.',
        [{ k: 'b', x: 'Amount.' }]
      ),
      p(
        'Timing. {{TM-01.sentence}} {{M-12.sentence}} Individual processing times vary — see the full data and methodology. That clock starts when the complete application is submitted; the 24-month waiting period comes before it. Processing and payment dates depend on the responsible pension office and the payment route, so a specific date cannot be guaranteed.',
        [
          { k: 'b', x: 'Timing.' },
          {
            k: 'a',
            x: 'see the full data and methodology',
            href: PROCESSING_TIME,
          },
        ]
      ),
      p(
        'Reviews. {{M-15.sentence}}, including reviews aggregated from three other sources (checked {{M-15.checkedOn}}).',
        [
          { k: 'b', x: 'Reviews.' },
          { k: 'a', x: 'ProvenExpert', href: PROVEN_EXPERT },
        ]
      ),
    ],
  },
];

export const CREET_FAQ_H2 = 'Questions Indian citizens ask';

export const CREET_FAQ: RichFaqItem[] = [
  {
    q: 'Can I claim while living in India?',
    blocks: [
      p(
        'Yes — if you are an Indian citizen. For every other nationality, living in India blocks the refund: under the Germany–India social security agreement, a single German contribution month gives anyone residing in India the right to voluntary German insurance, and holding that right closes the refund. Indian citizens are exempt and can claim from India; the other three conditions still apply.'
      ),
    ],
  },
  {
    q: 'Do my EPF, EPS or NPS years count toward the 60 months?',
    blocks: [
      p(
        'No. Before German retirement age, the 60-month limit for Indian citizens counts German pension insurance months only — insured employment in Germany plus German credited months such as unemployment-benefit or child-raising periods. Indian EPF, EPS or NPS years never count toward the 60 months, never block a refund before retirement age and never restart the 24-month wait: an Indian citizen with 45 German months and 20 EPF years still has 45 German months — and an open refund claim. They matter only at German retirement age, where German and Indian periods are combined for the five-year qualifying period: if the combined periods reach five years, the retirement-age outcome is a German pension rather than a refund.'
      ),
    ],
  },
  {
    q: 'I have 59 German months — or exactly 60. What then?',
    blocks: [
      p(
        '59 months qualifies; 60 does not — and the count that decides is the one in your German insurance record. A calendar month with a single insured day counts in full, and months credited for German unemployment benefit or child-raising count too, so a record can hold more months than your employment dates suggest. If you are close to the line, the record is checked before anything is filed: we obtain and review the relevant account information during the managed process where required. From 60 months, a refund before retirement age is closed and you have earned a German old-age pension instead. The refund is the alternative to that pension, not an addition: a completed refund covers the whole refundable balance and dissolves the insurance relationship.'
      ),
    ],
  },
  {
    q: 'I hold an OCI card, or I have taken another citizenship. Which rules apply to me?',
    blocks: [
      p(
        "The rules follow the citizenships you hold on the day the claim is filed, and an OCI card is not Indian citizenship. If your new passport is American, Canadian or Australian, say, the exception for living in India no longer applies: the refund waits until you live outside India, and your new country's own rules apply (those three carry the 60-month limit as well). If it is German, EU, EEA, Swiss or British, there is no refund before retirement age, wherever you live."
      ),
    ],
  },
  {
    q: 'I am still inside the 24 months — when can I apply, and should I wait to start?',
    blocks: [
      p(
        "From the 1st of the 25th month after your last month of mandatory pension insurance — condition 4 above has the countries that count. You don't have to wait to start: sign up now, we prepare everything so your claim is filed on the first possible date — and before you confirm your identity for it, we ask you whether anything has changed. There is no deadline for applying for your own contributions; what you lose by waiting is interest, because none accrues for the years before you apply."
      ),
    ],
  },
  {
    q: 'I worked in the UK or another EU country after Germany, or I live there now. What changes?',
    blocks: [
      p(
        'Living in the EU or the UK closes the refund for as long as you live there; it opens again once your home is outside the EU and the UK. Mandatory pension insurance there also restarts the 24 months: the wait then runs from the month that insurance ends. Switzerland, Norway, Iceland and Liechtenstein are different — living or working there neither blocks the refund nor restarts the wait.'
      ),
    ],
  },
  {
    q: 'Which of my months in Germany actually count?',
    blocks: [
      p(
        'Every month for which statutory pension contributions were deducted for you. Regular employment — including under an EU Blue Card, which is a residence title and not an insurance status — is insured like any other job. A working-student job above the minijob threshold paid pension contributions too: the student privilege exempts health and unemployment insurance, not pension insurance. A period posted to Germany by an Indian employer under a certificate of coverage is different: under the Germany–India agreement you stayed in EPF and paid no German pension contributions during the posting, so there is nothing to count and nothing to refund from that period. The same goes for a scholarship or stipend without an employment contract. Unsure which case was yours? Only the official insurance record decides.'
      ),
    ],
  },
  {
    q: "Does the employer's share come back — and is the refund taxed?",
    blocks: [
      p(
        "The refund is your own share only: the employer's share stays in the system, whatever the number of months — that is the law, not a service limitation. Voluntary contributions and the compulsory contributions of self-employed people come back at 50%. German income tax is not deducted — German law exempts pension contribution refunds. How India, or the country you live in, treats the money is a separate question for a local adviser; we do not provide individual tax, pension or legal advice."
      ),
    ],
  },
  {
    q: 'Do I need a German bank account — can the money go to my account in India?',
    blocks: [
      p(
        'No German account is needed. For claims we manage, the refund is paid through the escrow account operated by our German partner law firm; after the agreed fee is deducted, the remaining balance is transferred to the bank account you nominate — Indian accounts included. A third-party account can be used where the required account-holder declaration and compliance checks are satisfied. Account-holder checks, international sanctions and banking restrictions can limit where — and in which currency — the money can be sent.'
      ),
    ],
  },
  {
    q: 'Does Creet handle my claim or see my data?',
    blocks: [
      p(
        'No. Creet is a referral partner: it links to this page, and we pay Creet a share of our fee when a refund referred through it is completed. It does not assess your eligibility, collect documents, handle your claim or receive any payment from you, and it receives no client data from us — only anonymous totals, such as the number of referrals and completed refunds. Your fee is the same as for every client. Germany Pension Refund does not use personal agents or local representatives to collect claim documents or manage claims. Approved affiliates may link to our website or, in limited cases, send us basic contact details; they do not handle the claim. If anyone claims to represent us, verify the contact with us directly. Our service fee is deducted only after your refund has reached the escrow account — there is no upfront service fee — so a request to pay our fee in advance does not come from us.'
      ),
    ],
  },
];

export const CREET_CLOSE = {
  h2: 'Ready?',
  text: 'Run the check above, or start your claim directly — you pay our service fee only if your refund succeeds.',
  cta: { label: 'Start my claim', href: FUNNEL_ENTRY },
  disclaimer:
    'Creet is a referral partner of Germany Pension Refund: we pay Creet a share of our fee when a refund referred through this page is completed. Your fee is the same as for every client, and Creet receives no client data.',
};
