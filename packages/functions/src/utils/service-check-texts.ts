/**
 * Every text of "Other refunds from Germany": the card, the wording per
 * result, and the German e-mail to a former employer.
 *
 * NOT APPROVED yet, except the employer card, the "Free of charge" lines and
 * the example of an indication, which are quoted from the handover (ch. 10).
 * Results are drafts staff edit before they publish them. Nothing here is
 * sent by the platform: staff or the client copy the German e-mail.
 */
import { createHash } from 'crypto';
import type {
  CardChoice,
  CheckOutcome,
  CheckScheme,
  ClientStage,
} from './service-checks';

/**
 * Kept with every published finding. Change it with any change of a result
 * text (a test compares them). The German e-mail has its own version below.
 */
export const CHECK_TEXT_VERSION = '2026-12-31-draft-1';

export const CARD_COMMON = {
  section: 'Other refunds from Germany',
  ticks: [
    'Free of charge',
    'No obligation',
    'Does not affect your current refund application',
  ],
  button: 'Check my documents',
  noPayslip: "I don't have a payslip anymore",
  later: 'Maybe later',
  laterLine: 'You may have built up another German pension.',
  another: 'Check another employer',
} as const;

export interface CardText {
  title: string;
  paragraphs: string[];
}

const SUPPLEMENTARY: Partial<Record<CheckScheme, string>> = {
  vbl: 'VBL supplementary pension',
  zvk: 'ZVK supplementary pension',
  vddb: 'supplementary pension for theatre staff (VddB)',
  vddko: 'supplementary pension for orchestra musicians (VddKO)',
};

export function cardText(card: CardChoice): CardText {
  if (card.variant === 'employer') {
    const e = card.employer;
    return {
      title: `Could you have another pension from ${e}?`,
      paragraphs: [
        `${e} offers company pension benefits to some of its employees. You may have built up additional pension benefits during your time there, even if you weren't aware of it.`,
        `Upload a German payslip from ${e} or a pension statement, and we'll check this for you free of charge.`,
      ],
    };
  }
  if (card.variant === 'supplementary') {
    const e = card.employer;
    const named = card.scheme && SUPPLEMENTARY[card.scheme];
    return {
      title: `Could you have a supplementary pension from your time at ${e}?`,
      paragraphs: [
        `Many employees of universities, public offices and cultural institutions in Germany are covered by a supplementary pension${named ? `, such as the ${named}` : ', such as VBL or ZVK'}. It is separate from your state pension refund.`,
        `Upload a German payslip from ${e} or a pension statement, and we'll check this for you free of charge.`,
      ],
    };
  }
  return {
    title: 'Could you have another pension from your work in Germany?',
    paragraphs: [
      "Some employers in Germany offer their employees an additional pension. You may have built up benefits during your time there, even if you weren't aware of it.",
      "Upload a German payslip or a pension statement, and we'll check this for you free of charge.",
    ],
  };
}

/** Heading, text and label of each state in the account. */
export const STAGE_TEXTS: Record<
  ClientStage,
  { label: string; line: string | null }
> = {
  in_review: {
    label: 'Review in progress',
    line: "Thank you. We're checking this for you and will show the result here.",
  },
  more_information: { label: 'We need more information', line: null },
  inconclusive: { label: 'No clear result yet', line: null },
  finding: { label: 'Additional pension identified', line: null },
  waiting: {
    label: 'Additional pension identified',
    line: 'We can take the next step once your German pension refund has been approved.',
  },
  available: {
    label: 'Available now',
    line: 'We can now take the next step on this pension. Nothing starts and nothing costs you anything until you decide.',
  },
  on_hold: {
    label: 'Additional pension identified',
    line: "We'll contact you about the next step.",
  },
  closed: { label: 'Check closed', line: null },
};

/** "a company pension through your former employer, Example GmbH". */
const pension = (scheme: CheckScheme, employer: string | null) =>
  `${
    SUPPLEMENTARY[scheme]
      ? `a ${SUPPLEMENTARY[scheme]}`
      : scheme === 'company_pension'
        ? 'a company pension'
        : 'an additional pension'
  } through your former employer${employer ? `, ${employer}` : ''}`;

/** The draft staff start from. */
export function findingDraft(
  outcome: CheckOutcome,
  scheme: CheckScheme,
  employer: string | null
): { heading: string; body: string } {
  const at = employer ? ` from ${employer}` : '';
  switch (outcome) {
    case 'indication':
      return {
        heading: 'Additional pension identified',
        body: `We found an indication of ${pension(scheme, employer)}.`,
      };
    case 'next_step':
      return {
        heading: 'Additional pension identified',
        body: `Your documents show that you built up ${pension(scheme, employer)}.`,
      };
    case 'inconclusive':
      return {
        heading: 'No clear result yet',
        body: `The documents${at} do not show whether you have an additional pension. That does not rule one out: an employer can pay for a pension without a deduction on your payslip. A pension statement or a letter from the employer would help us find out.`,
      };
    case 'more_information':
      return {
        heading: 'We need one more document',
        body: `To complete the check we need another document${at}, for example a pension statement, a letter from the pension provider or a payslip from a different month.`,
      };
  }
}

export const HELP_TEXTS = {
  title: "You don't have a payslip anymore?",
  intro:
    'There are other ways to find out. A missing deduction on a payslip does not rule out a pension either, because employers may have paid for it alone.',
  statement:
    'Upload a pension statement or a letter from the pension provider instead.',
  email:
    'Send this German e-mail to the human resources department of your former employer. Then upload the answer here.',
  team: 'Or ask us for help and tell us what you remember.',
} as const;

const blank = '____________________';

/**
 * German e-mail a client or staff copy. Never sent by the platform. Names
 * the facts an employer needs and asks for the provider; claims nothing.
 */
export function employerEmail(p: {
  name: string | null;
  employer: string | null;
}): { subject: string; body: string } {
  return {
    subject: 'Anfrage zu einer betrieblichen Altersversorgung',
    body: [
      'Sehr geehrte Damen und Herren,',
      `ich war früher bei Ihnen${p.employer ? ` (${p.employer})` : ''} beschäftigt und möchte klären, ob für mich eine betriebliche Altersversorgung oder eine Zusatzversorgung besteht.`,
      [
        `Name: ${p.name ?? blank}`,
        `Geburtsdatum: ${blank}`,
        `Beschäftigt von / bis: ${blank}`,
        `Personalnummer (falls bekannt): ${blank}`,
      ].join('\n'),
      'Bitte teilen Sie mir mit:',
      [
        '1. ob während meiner Beschäftigung eine betriebliche Altersversorgung oder Zusatzversorgung für mich bestand, auch wenn sie allein vom Arbeitgeber finanziert wurde,',
        '2. bei welchem Versorgungsträger sie geführt wird und unter welcher Vertrags- oder Versicherungsnummer,',
        '3. an welche Stelle ich mich für eine Auskunft über meine Ansprüche wenden kann.',
      ].join('\n'),
      'Falls Sie nicht zuständig sind, leiten Sie diese Anfrage bitte an die zuständige Stelle weiter.',
      'Vielen Dank im Voraus.',
      `Mit freundlichen Grüßen\n${p.name ?? blank}`,
    ].join('\n\n'),
  };
}

/** The German e-mail as a manager reads it before approving it. */
export const EMPLOYER_EMAIL_SAMPLE = employerEmail({
  name: '[Name]',
  employer: '[Arbeitgeber]',
});

/**
 * Made from the text itself: an approval counts for exactly the e-mail that
 * was approved, and any change of it needs a new one.
 */
export const EMPLOYER_EMAIL_VERSION = `employer-email-${createHash('sha256')
  .update(
    JSON.stringify([
      EMPLOYER_EMAIL_SAMPLE,
      employerEmail({ name: null, employer: null }),
    ])
  )
  .digest('hex')
  .slice(0, 12)}`;
