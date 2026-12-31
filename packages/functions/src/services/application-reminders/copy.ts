/**
 * The two reminders for an unfinished application: the handover's words
 * (v1.2 ch. 03). New wording: new version id. The page behind the stop link
 * has its texts in apps/gpr/content/pages/stop-reminders.ts.
 */
import type { ReminderKind } from '../../utils/application-reminder-rules';
import { greeting, p, type GprMail } from '../client-mails/gpr-mail';

export const APPLICATION_REMINDER_COPY_VERSION =
  'application-reminders-2026-12-31';

export function reminderMail(
  kind: ReminderKind,
  input: { firstName: string | null; url: string; stopUrl: string }
): GprMail {
  const button = {
    kind: 'button' as const,
    label: 'Continue my application',
    url: input.url,
  };
  const smallLink = { label: 'Stop application reminders', url: input.stopUrl };
  if (kind === 'application_first')
    return {
      subject: 'Your German pension refund application is saved',
      preheader: "We've saved your progress.",
      blocks: [
        greeting(input.firstName),
        p('You recently started your application for a German pension refund.'),
        p(
          "We've saved your progress, so you can pick up where you left off whenever you're ready."
        ),
        button,
        p(
          "If you have any questions along the way, simply reply to this email. We're happy to help."
        ),
      ],
      smallLink,
    };
  return {
    subject: 'Any questions about your German pension refund?',
    preheader: "You haven't completed your application yet.",
    blocks: [
      greeting(input.firstName),
      p("We noticed that you haven't completed your application yet."),
      p(
        "Perhaps you're still considering whether to proceed or have questions about how the process works."
      ),
      p(
        'Remember, there are no upfront fees. Our service fee is only payable if your pension refund is successful.'
      ),
      p(
        "If there's anything you'd like to clarify before placing your order, simply reply to this email."
      ),
      button,
    ],
    smallLink,
  };
}
