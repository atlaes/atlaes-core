/**
 * /rules-by-country copy — verbatim from the Rules by Country handover
 * (Johannes, 30 Dec 2026). The country list itself comes from the registry
 * (`countryDirectoryGroups`), shared with the footer.
 */
import type { Block } from '@/content/types';
import { FUNNEL_ENTRY } from '@/content/registries/links';
import { COUNTRY_DIRECTORY } from '@/content/registries/countries';

export const DIRECTORY_META = {
  title: 'German Pension Refund Rules by Country – A–Z Guide',
  description:
    'Find your country’s guide to German pension refunds. Check how your citizenship, where you live and your contribution history affect your eligibility.',
};

export const DIRECTORY_CRUMBS = [
  { label: 'Home', href: '/' },
  { label: COUNTRY_DIRECTORY.label, href: COUNTRY_DIRECTORY.path },
];

export const DIRECTORY_HERO = {
  h1: 'German Pension Refund Rules by Country',
  blocks: [
    {
      t: 'p',
      x: 'Can you get your German pension contributions back? Start with your country of citizenship. Where you live now and how long you paid into the German pension system can also affect your answer.',
    },
    {
      t: 'p',
      x: 'For example, if you’re an Indian citizen living in Dubai, start with India. The UAE guide explains what living there means for your claim.',
      sp: [
        { k: 'a', x: 'India', href: '/india', after: 'start with ' },
        { k: 'a', x: 'UAE guide', href: '/uae' },
      ],
    },
  ] as Block[],
  cta: {
    label: 'Check my eligibility and estimate my refund',
    href: '/refund-calculator',
  },
};

export const DIRECTORY_LIST = {
  id: 'find-your-country',
  label: 'A–Z',
  h2: 'Find your country',
};

export const DIRECTORY_NOT_LISTED = {
  id: 'cant-find-your-country',
  label: 'Not listed',
  h2: 'Can’t find your country?',
  text: 'You can check your eligibility even if we don’t have a guide for your country. Depending on your citizenship, you may be able to claim a refund after five years or more of German pension contributions.',
  cta: { label: 'Check my eligibility', href: FUNNEL_ENTRY },
  link: {
    label: 'Read the general rules for other countries',
    href: '/other-countries',
  },
};

export const DIRECTORY_CITIZENSHIPS = {
  id: 'more-than-one-citizenship',
  label: 'Dual citizenship',
  h2: 'Do you hold more than one citizenship?',
  text: 'Every citizenship you hold matters. If you’re a citizen of Germany, another EU or EEA country, Switzerland or the UK, you generally can’t claim a refund of your own contributions before German retirement age. This also applies if you hold another citizenship.',
  link: {
    label: 'Read the complete refund guide',
    href: '/post/how-to-get-a-german-pension-refund#german-pension-refund-eligibility-before-retirement-age',
  },
};
