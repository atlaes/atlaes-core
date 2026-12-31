/**
 * The one e-mail before an inactive account is deleted. Text: handover v1.2
 * ch. 03 "Inactive account notice". Pure.
 */
import { formatLongDate } from '../client-updates/schedule';
import type { IsoDate } from '../payout-flow/deadlines';
import { greeting, p, pageUrl, type GprMail } from './gpr-mail';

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
  if (!last.known)
    return `You haven't accessed your Germany Pension Refund account since at least ${formatLongDate(last.on)}.`;
  if (months >= 33 && months < 36)
    return "It's been almost three years since you last accessed your Germany Pension Refund account.";
  return `You last accessed your Germany Pension Refund account on ${formatLongDate(last.on)}.`;
}

export function deletionNoticeMail(input: {
  firstName: string | null;
  last: LastAccess;
  today: IsoDate;
  deleteOn: IsoDate;
}): GprMail {
  const date = formatLongDate(input.deleteOn);
  return {
    subject: 'Your Germany Pension Refund account is scheduled for deletion',
    preheader: `To keep your account, log in before ${date}.`,
    blocks: [
      greeting(input.firstName),
      p(openingLine(input.last, input.today)),
      p(
        `To protect your personal information, we're planning to delete your inactive account on ${date}.`
      ),
      p("If you'd like to keep your account, simply log in before that date."),
      { kind: 'button', label: 'Keep my account', url: pageUrl('/auth') },
      p("Otherwise, there's nothing you need to do."),
    ],
  };
}
