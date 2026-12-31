/**
 * The two reminders for a request with a date (to-do 85). BY_DATE is the
 * sentence of the handover (05-18); every other text is ours, to be
 * confirmed. The office's own deadline is never named. New wording: new
 * version id.
 */
import type { IsoDate } from '../payout-flow/deadlines';
import { formatLongDate } from '../client-updates/schedule';
import { greeting, p, type GprMail } from '../client-mails/gpr-mail';

export const OFFICE_REQUEST_COPY_VERSION = 'office-requests-2026-12-31';

const BY_DATE = (when: string) =>
  `Please provide the requested information ${when}, so we have sufficient time to review everything and respond to the pension office on your behalf.`;
const DELAY =
  'If we receive it later, this may delay the processing of your claim.';
const HELP =
  "Is something unclear, or are you having difficulties obtaining a document? Simply reply to this email. We're happy to help.";
const MORE_TIME =
  'If you need more time, you can tell us in your account by selecting I need more time.';

export interface OfficeRequestMailInput {
  firstName: string | null;
  url: string;
  items: {
    label: string;
    /** What was wrong with the last answer; null: first time. */
    guidance: string | null;
    dueDate: IsoDate;
  }[];
}

/** `step`: r1 (offers help) or r2 (names the date and a possible delay). */
export function officeRequestMail(
  step: string,
  { firstName, url, items }: OfficeRequestMailInput
): GprMail {
  const dates = [...new Set(items.map((i) => i.dueDate))].sort();
  const first = formatLongDate(dates[0]);
  const body = [
    greeting(firstName),
    p(
      step === 'r1'
        ? "This is a friendly reminder about your pension refund claim. We're still waiting for the following from you:"
        : "We're still waiting for the following from you:"
    ),
    {
      kind: 'bullets' as const,
      items: items.map((i) => `${i.label}: by ${formatLongDate(i.dueDate)}`),
    },
    ...items.flatMap((i) =>
      i.guidance
        ? [
            p(
              `What is still missing${items.length > 1 ? ` (${i.label})` : ''}: ${i.guidance}`
            ),
          ]
        : []
    ),
    p(BY_DATE(dates.length > 1 ? 'by these dates' : `by ${first}`)),
  ];
  const button = { kind: 'button' as const, label: 'Go to my account', url };
  if (step === 'r1')
    return {
      subject: 'A quick reminder: we still need something from you',
      preheader: `Please answer by ${first}.`,
      blocks: [...body, button, p(HELP), p(MORE_TIME)],
    };
  return {
    subject: `Please send us the missing information by ${first}`,
    preheader: 'We still need something from you for your claim.',
    blocks: [...body, p(DELAY), button, p(MORE_TIME), p(HELP)],
  };
}
