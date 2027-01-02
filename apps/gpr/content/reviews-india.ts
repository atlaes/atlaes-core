/**
 * Reviews by Indian clients on /india, read from the published Wix page on
 * 2 January 2027. Names, titles and texts are the originals: spelling stays
 * as the reviewers wrote it. Each link opens the exact review on Trustpilot.
 */
import type { CountryReview } from './types';

const TRUSTPILOT = 'https://www.trustpilot.com/reviews/';

/** Above the video in the opening of the page. */
export const INDIA_FEATURED_REVIEW: CountryReview = {
  flag: '🇮🇳',
  name: 'Pranav',
  country: 'India',
  date: '2026-11-17',
  title: 'Seamless experience and Great Communication',
  text: [
    'The entire process was completed in about 6 weeks. From collecting initial documents from me to final payout. All communications with the German Pension office were handled and all important information was communicated with me properly. The entire process was made very easy and painless.',
  ],
  sourceUrl: TRUSTPILOT + '6afc14f2da23836f37055e1e',
};

/** The nine cards near the end of the page, in Wix order. */
export const INDIA_REVIEW_CARDS: CountryReview[] = [
  {
    name: 'Pradyumna',
    date: '2026-12-23',
    title: 'Thank you for your exceptional service',
    text: [
      'Thank you for your exceptional service, prompt responses and professionalism. I got my refund before deadline. Thank you very much!',
    ],
    id: '6b2baf8bf8dadf5f348337e6',
  },
  {
    name: 'Pavan',
    date: '2026-11-27',
    title: 'Professional service with good expertise',
    text: [
      'Excellent, got my pension refunded with the help of Germany pension fund. It took approximately 2-3 months to get refunded. Very professional and expert in there service',
    ],
    id: '6b08db6ae9d83e810215628c',
  },
  {
    name: 'Nandita',
    date: '2026-11-19',
    title: 'Very timely and friendly…',
    text: [
      'Very timely and friendly communications. I appreciate all the guidance and help during the entire process. All the very best',
    ],
    id: '6afed069fb2789e70eed2d16',
  },
  {
    name: 'Annirudh',
    date: '2026-12-08',
    title: 'Great and quick service',
    text: ['Great and quick service'],
    id: '6b215071202e67a9981d56d0',
  },
  {
    name: 'Raj',
    date: '2026-11-18',
    title: 'Great experience',
    text: [
      'Great experience! hassle free.. just submit a bunch of documents and everything was taken care of! Thanks Julia..',
    ],
    id: '6afd305bb925719b089e5116',
  },
  {
    name: 'Akash',
    date: '2026-12-15',
    title: 'Julia made the experience really…',
    text: [
      'Julia made the experience really simple. The instructions given by her were very simple. The process was explained very clearly. The final settlement was done in a matter of few weeks.',
    ],
    id: '6b1ffac6faec7f82583294f7',
  },
  {
    name: 'SHANTANU',
    date: '2026-11-12',
    title: 'Excellent experience with the Germany…',
    text: [
      'Excellent experience with the Germany Pension Refund team. Everything went exactly as planned. Johannes Kühn answered every question quickly and clearly, from my first enquiry in 2024 through to the final transfer. He kept me updated at each stage. That included my follow-ups after a long wait and a small question about the payment form, which he cleared up right away.',
      'The process was simple. I sent the documents once and the team handled all the German bureaucracy. The refund reached my account smoothly and on time. Thank you, Johannes and team. I would happily recommend you to anyone leaving Germany.',
    ],
    id: '6af473b16dfbefd86d661ba7',
  },
  {
    name: 'Prajesh',
    date: '2026-12-11',
    title: 'Detailed, Diligent, Proactive',
    text: [
      'I was assisted by Johannes who described the whole process in detail, gave realistic timelines and diligently came back with timely updates. Excellent service, excellent staff.',
    ],
    id: '6b1c19d1a6751d370e0ca2ca',
  },
  {
    name: 'Ian Melwil',
    date: '2026-11-05',
    title: 'Excellent service',
    text: [
      'Excellent. My case manager was Julia. She helped a lot in getting my refund.',
    ],
    id: '6aeb39292c1bbb95f7d43320',
  },
].map(({ id, ...card }) => ({
  ...card,
  flag: '🇮🇳',
  country: 'India',
  sourceUrl: TRUSTPILOT + id,
}));
