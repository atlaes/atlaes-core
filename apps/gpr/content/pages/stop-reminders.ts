/**
 * /stop-reminders: the page behind "Stop application reminders" in the two
 * reminder e-mails. Ours, to be confirmed. New wording: new version id.
 */
export const PATH = '/stop-reminders';
export const STOP_REMINDERS_COPY_VERSION = 'stop-reminders-2026-12-31';

export const STOP_REMINDERS_META = {
  title: 'Stop application reminders | Germany Pension Refund',
  description: 'Stop the reminders about your unfinished application.',
};

export const STOP_REMINDERS = {
  crumbs: [
    { label: 'Home', href: '/' },
    { label: 'Stop reminders', href: PATH },
  ],
  eyebrow: 'Your application',
  h1: 'Stop application reminders',
  lead: "We'll no longer remind you to complete your application. What you have entered stays saved, and you can continue at any time.",
  button: 'Stop reminders',
  sending: 'One moment...',
  done: "Done. We won't send you any more reminders about your application.",
  invalid:
    'This link is not valid. Please use the link in our latest email, or reply to that email and we will stop the reminders for you.',
  failed: 'That did not work. Please try again.',
};
