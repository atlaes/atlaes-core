/**
 * The one e-mail before an inactive account is deleted. Text: handover v1.2
 * ch. 03 "Inactive account notice". Pure.
 *
 * source 'handover': word for word. source 'own': written here because the
 * handover gives none; to be approved. The admin shows which is which beside
 * the start date (NOTICE_LINES).
 */
import { formatLongDate } from '../client-updates/schedule';
import type { IsoDate } from '../payout-flow/deadlines';
import { greeting, p, pageUrl, type GprMail } from './gpr-mail';

const OPENINGS = {
  almost: {
    source: 'handover',
    text: () =>
      "It's been almost three years since you last accessed your Germany Pension Refund account.",
  },
  known: {
    source: 'own',
    text: (date: string) =>
      `You last accessed your Germany Pension Refund account on ${date}.`,
  },
  unknown: {
    source: 'own',
    text: (date: string) =>
      `You haven't accessed your Germany Pension Refund account since at least ${date}.`,
  },
} as const;

const SUBJECT = 'Your Germany Pension Refund account is scheduled for deletion';
const plan = (date: string) =>
  `To protect your personal information, we're planning to delete your inactive account on ${date}.`;
const KEEP =
  "If you'd like to keep your account, simply log in before that date.";
const ELSE = "Otherwise, there's nothing you need to do.";

/** The text for the manager who sets the start date. */
export const NOTICE_LINES: {
  text: string;
  approved: boolean;
  when?: string;
}[] = [
  { text: SUBJECT, approved: true },
  ...(
    [
      ['almost', 'Last access 33 to 36 months ago'],
      ['known', 'Any other known last access'],
      ['unknown', 'Last access not recorded'],
    ] as const
  ).map(([key, when]) => ({
    text: OPENINGS[key].text('[date]'),
    approved: OPENINGS[key].source !== 'own',
    when,
  })),
  { text: plan('[date]'), approved: true },
  { text: KEEP, approved: true },
  { text: ELSE, approved: true },
];

export interface LastAccess {
  on: IsoDate;
  /** False: only since when sign-ins are recorded is known. */
  known: boolean;
}

/**
 * The handover: "Use the actual last login date in the opening if the
 * default time description would be inaccurate." "Almost three years" is
 * said from 33 months until the three years are over.
 */
export function openingLine(last: LastAccess, today: IsoDate): string {
  const months =
    (Number(today.slice(0, 4)) - Number(last.on.slice(0, 4))) * 12 +
    Number(today.slice(5, 7)) -
    Number(last.on.slice(5, 7)) -
    (today.slice(8) < last.on.slice(8) ? 1 : 0);
  if (!last.known) return OPENINGS.unknown.text(formatLongDate(last.on));
  if (months >= 33 && months < 36) return OPENINGS.almost.text();
  return OPENINGS.known.text(formatLongDate(last.on));
}

export function deletionNoticeMail(input: {
  firstName: string | null;
  last: LastAccess;
  today: IsoDate;
  deleteOn: IsoDate;
}): GprMail {
  const date = formatLongDate(input.deleteOn);
  return {
    subject: SUBJECT,
    preheader: `To keep your account, log in before ${date}.`,
    blocks: [
      greeting(input.firstName),
      p(openingLine(input.last, input.today)),
      p(plan(date)),
      p(KEEP),
      { kind: 'button', label: 'Keep my account', url: pageUrl('/auth') },
      p(ELSE),
    ],
  };
}
