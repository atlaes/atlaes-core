/** What a draft may not go out with, and what counts as good news told. */
import { expect, it } from 'vitest';
import { hasPlaceholderText, progressProblem } from './text-gaps';
import { newsIn } from './told';
import { followUpReason, statedFollowUps } from './scheduled-choice';
import { renderTemplate } from './templates';

const next = (progress: string, t: 'F1_FUNDS_NEXT' | 'F2_DECISION_NEXT') =>
  renderTemplate({
    template: t,
    variables: {
      firstName: 'Ana',
      customerUpdateDate: '15 January 2027',
      caseManagerSignature: 'Your Case Management Team at the Office',
      interimProgress: progress,
    },
    accountUrl: 'https://example.com/account',
    customerTaskOpen: false,
  }).body;

it('a further interim update needs its own paragraph', () => {
  for (const t of ['F1_FUNDS_NEXT', 'F2_DECISION_NEXT'] as const) {
    for (const empty of ['TODO', '...', ' ', '-', 'x', 'TBD', 'Good news soon'])
      expect(progressProblem(t, next(empty, t)), empty).toContain('delay');
    // A changed date or signature is not that paragraph.
    expect(
      progressProblem(
        t,
        next('', t)
          .replace('15 January 2027', '12 January 2027')
          .replace('Best regards', 'Kind regards')
      )
    ).toContain('delay');
    expect(
      progressProblem(
        t,
        next('It takes longer than expected. We called them today.', t)
      )
    ).toBeNull();
  }
  expect(progressProblem('F1_FUNDS', 'Hi Ana,')).toBeNull();
});

it('finds placeholders, and no words of a normal text', () => {
  for (const s of ['TODO', 'A TBD b', 'Hi,\n\n...\n\nBye', 'Hi\ntodo\nBye'])
    expect(hasPlaceholderText(s), s).toBe(true);
  for (const s of [
    "There's nothing you need to do.",
    'We called them ... twice.',
    'Hi Ana,\n\n---\n\nBye',
  ])
    expect(hasPlaceholderText(s), s).toBe(false);
});

it('reads which good news a text tells', () => {
  expect(newsIn('The refund has arrived; the letter has not.')).toEqual([
    'funds',
  ]);
  expect(
    newsIn('The pension office has transferred your refund to our firm.')
  ).toEqual(['funds']);
  expect(newsIn('The office has approved your refund.')).toEqual(['decision']);
  expect(
    newsIn(
      "We've received the official decision and are now waiting for the funds to arrive."
    )
  ).toEqual(['decision']);
  for (const s of [
    "We're still waiting for the pension office's decision.",
    "Once the refund has arrived, we'll write to you.",
    "The refund hasn't arrived yet.",
    'We received your documents.',
  ])
    expect(newsIn(s), s).toEqual([]);
});

it('finds the follow-up a text names, and not the next update', () => {
  const dates = (s: string) => statedFollowUps(s, '2027-01-08');
  expect(dates('Our next follow-up is scheduled for 5 January 2027.')).toEqual([
    '2027-01-05',
  ]);
  expect(dates('We will follow up again on 20 January 2027.')).toEqual([
    '2027-01-20',
  ]);
  expect(dates("We'll call the office again by 20 January 2027.")).toEqual([
    '2027-01-20',
  ]);
  for (const s of [
    "We'll be in touch as soon as we have news, or by 5 February 2027 at the latest.",
    "We'll write again by 5 February 2027.",
    'We followed up on 3 January 2027.',
    "We'll follow up with you by 5 February 2027.",
  ])
    expect(dates(s), s).toEqual([]);
  // The value stored on the draft was renewed, the text was not.
  expect(
    followUpReason(
      {
        templateKey: 'R1_ROUTINE',
        body: 'Our next follow-up is scheduled for 12 January 2027.',
        statedAction: '19 January 2027',
      },
      { today: '2027-01-08' },
      { date: '2027-01-19' }
    )?.reason
  ).toContain('planned for 19 January 2027, not 12 January 2027');
});
