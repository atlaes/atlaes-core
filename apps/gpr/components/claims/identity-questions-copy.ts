/**
 * "I need help" and "I need more time" beside the certificate (handover
 * v1.2, reminders for the A1002). Wording is ours, to be confirmed.
 * New wording: new version id.
 */
export const IDENTITY_QUESTIONS_COPY_VERSION = 'identity-questions-2026-12-31';

export const IDENTITY_QUESTIONS_COPY = {
  heading: 'Questions about your identity certificate?',
  helpTitle: 'I need help',
  helpLabel: 'What is unclear? (optional)',
  helpButton: 'Ask for help',
  sending: 'Sending…',
  helpAsked: (date: string) =>
    `You asked us for help on ${date}. We'll get back to you.`,
  timeTitle: 'I need more time',
  timeLabel: 'When do you expect to have it?',
  timeButton: 'Save this date',
  saving: 'Saving…',
  expected: (date: string) => `You told us you need until ${date}.`,
  noTime:
    'A later date cannot be chosen here. Please use “I need help” and tell us what is missing.',
  failed: 'That did not go through. Please try again.',
};
