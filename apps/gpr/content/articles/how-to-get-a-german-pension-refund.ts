/**
 * The complete guide (handover of 30 December 2026, `guide-faq/guide`).
 *
 * The article text is the client's own file, kept byte for byte in
 * `how-to-get-a-german-pension-refund.html`; do not retype or reformat it.
 * `how-to-get-a-german-pension-refund.body.ts` is generated from it
 * (`scripts/build-guides.mjs --only how-to-get-a-german-pension-refund`).
 * It is rendered by `components/marketing/article/GuidePage.tsx`, so
 * `blocks` and `faq` are empty here. This record feeds the page settings,
 * the blog list and the sitemap.
 */
import { SITE_URL } from '../registries/links';
import type { ArticleData } from './types';
import body from './how-to-get-a-german-pension-refund.body';

const TITLE = 'How to Claim a German Pension Refund – Complete Guide';

export const GUIDE_BODY_HTML: string = body;

/** Original timestamps from `guide-meta.json`. */
export const GUIDE_PUBLISHED = '2025-07-15T15:00:00Z';
/** Advance only for a substantive editorial change. */
export const GUIDE_UPDATED = '2026-12-30T12:57:50.903Z';

/** Social and article image; the .svg beside it is the source. */
export const GUIDE_COVER = {
  url: SITE_URL + '/marketing/posts/how-to-get-a-german-pension-refund.png',
  width: 1200,
  height: 630,
  alt: 'The Complete Guide: How to Claim a German Pension Refund. GermanyPensionRefund.com, no refund, no fee.',
};

/** Separate from the editorial dates: no new legal review is implied. */
export const GUIDE_REVIEW_LINE =
  'Last legal and form review: 7 August 2026 · Service and processing-data update: {{M-12.calculatedOn}}';

/**
 * The client's `data-gpr-stat="timing"` paragraph with its figures taken
 * from the central store. One dated paragraph: text and figures change
 * together, at an approved release.
 */
export const GUIDE_TIMING_HTML =
  'In our <a href="/german-pension-refund-processing-time">{{M-12.reviewMonth}} review of {{M-12.total}} completed refunds</a>, the median time from complete submission to receipt in our German partner law firm’s escrow account was <strong>{{M-19.medianDays}} days</strong>. Of those {{M-12.total}} refunds, <strong>{{M-12.count}} ({{M-12.pctRounded}})</strong> reached escrow within {{M-12.days}} days. The transfer to your bank account comes afterwards. Individual processing times vary.';

/**
 * Anchors of the previous version of this guide → the heading that covers
 * the topic now. Kept so links from other pages, search results and
 * bookmarks still land.
 */
export const GUIDE_ANCHOR_ALIASES: Record<string, string> = {
  'what-can-be-refunded': '9v67o376704',
  'who-can-claim-a-german-pension-refund': 'ch75n903590',
  'german-pension-refund-eligibility-before-retirement-age': '71ql429222',
  'united-states': 'o7lod8108',
  india: 'mr8s18135',
  canada: 'njzza8160',
  australia: 'cg0vx8189',
  brazil: 'lr53c8216',
  'south-korea': 'zrgj18245',
  philippines: 'o042s8272',
  albania: 'rp2ba8299',
  moldova: 'ne81x8326',
  'north-macedonia': 'ixomv8355',
  uruguay: 'l9ixo8382',
  japan: 'tj5ar8409',
  israel: '4mt548438',
  türkiye: 'as4oj8463',
  'bosnia-and-herzegovina-kosovo-montenegro-and-serbia': 'o67uz8488',
  chile: 'n06lm8511',
  morocco: '0zmvc8532',
  tunisia: '9rtwy8556',
  'united-kingdom': 's078i8579',
  'german-eu-eea-and-swiss-citizens': 'da44f8592',
  'what-about-china-mexico-vietnam-and-every': 'ss6t08609',
  'how-the-60-months-are-counted': 'y8odr8630',
  'special-cases-when-you-should-ask-us': 'rp8648640',
  'german-eu-eea-swiss-and-uk-citizens': 'c4lz78644',
  'if-you-have-reached-german-retirement-age': '2toal8648',
  'if-someone-with-german-contributions-has-died': 'ki5ea8658',
  'every-citizenship-counts-including-the-passport-you': '0s4pd8674',
  'if-you-are-a-refugee-or-stateless': '171ih8682',
  'exempt-assignments-and-civil-servants-when-theres': '8aqrj8688',
  'how-much-can-you-get-back': 'zyky58725',
  'what-can-reduce-or-change-the-amount': 'jhe298749',
  'did-you-also-have-a-company-pension': 'mumuy8787',
  'when-can-you-apply': 'i15ls8807',
  'what-can-restart-the-waiting-period': '27m8i8834',
  'what-if-you-apply-too-early': 'hb12a8845',
  'what-documents-do-you-need': 'a4r0p8865',
  'how-to-claim-the-refund-yourself': 'i26kv8953',
  'where-should-you-send-it': 'i2tl28995',
  'which-german-pension-office-handles-your-application': 'twvk29047',
  'what-happens-after-you-apply': 'jibmp9079',
  'when-the-pension-office-asks-for-more': 'a69809107',
  'a-final-confirmation-in-agreement-country-cases': 'abkai9134',
  'how-the-money-reaches-you': 'vnlwe9146',
  'how-long-does-a-german-pension-refund': 'tecem9168',
  'what-if-the-pension-office-rejects-your': 'gxzin9277',
  'should-you-claim-yourself-or-use-a': 'k7e9t9339',
  'how-we-researched-this-guide': 'mds6l732805',
  faq: '80w8c9426',
};

const page: ArticleData = {
  path: '/post/how-to-get-a-german-pension-refund',
  kind: 'post',
  lang: 'en',
  title: TITLE,
  meta: 'Can you claim a German pension refund after leaving Germany? Check the 24-month wait, find form V0901 and learn how to apply directly to DRV for free.',
  h1: TITLE,
  headline: TITLE,
  eyebrow: 'Complete guide',
  rail: 'Refund guide',
  crumbs: [
    { label: 'Home', href: '/' },
    { label: 'Blog', href: '/blog' },
    { label: TITLE },
  ],
  reviewLine:
    'By Johannes Kühn · Published 15 July 2025 · Updated 30 December 2026',
  showReviewer: true,
  datePublished: GUIDE_PUBLISHED.slice(0, 10),
  dateModified: GUIDE_UPDATED.slice(0, 10),
  imageUrl: GUIDE_COVER.url,
  blocks: [],
  faq: [],
  faqInSchema: false,
  cta: [],
  source:
    'guide-faq/guide/guide-body.html, guide-meta.json and GPR-Guide-Karl-2026-12-30.md',
};

export default page;
