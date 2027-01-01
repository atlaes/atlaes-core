/** What a draft may not go out with, and what counts as good news told. */
import { expect, it } from 'vitest';
import { hasPlaceholderText, progressProblem } from './text-gaps';
import { inCurrentWording } from './emails/former-wording';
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

it('each part needs a paragraph of its own (recheck, should 2)', () => {
  const t = 'F1_FUNDS_NEXT';
  const delay = 'Sorry, still no letter yet. We wrote to them today.';
  const good = next(delay, t);
  expect(progressProblem(t, good)).toBeNull();
  for (const filler of [
    'bla bla bla bla bla',
    'text text text text text',
    'bla blub bla blub bla blub',
    'please write something here later',
    'Acknowledge the delay and say what we have done',
  ])
    expect(progressProblem(t, next(filler, t)), filler).toContain('delay');
  const gone = good.replace(`${delay}\n\n`, '');
  expect(gone).not.toContain(delay);
  // Deleted, and another sentence or the greeting in other words.
  for (const body of [
    gone,
    gone.replace(
      "There's nothing you need to do at this stage.",
      'You do not need to do anything right now.'
    ),
    gone.replace(
      'Hi Ana,',
      'Hi Ana, I hope you and your family are all well today,'
    ),
    gone.replace(
      "We're now waiting for the official written decision from the pension office.",
      'We are still waiting for the written decision from the pension office.'
    ),
  ])
    expect(progressProblem(t, body), body).toContain('delay');
  // The other parts count as well.
  const [hi, own, item, ...rest] = good.split('\n\n');
  expect(progressProblem(t, [hi, own, ...rest].join('\n\n'))).toContain(
    'paragraph of their own'
  );
  const calls = 'This takes longer than we hoped. We called them twice.';
  expect(progressProblem(t, [hi, calls, ...rest].join('\n\n'))).toContain(
    'waiting for the written decision is missing'
  );
  expect(
    progressProblem(t, [hi, own, item, 'Best regards,\nX'].join('\n\n'))
  ).toContain('hears from us again is missing');
});

it('a further update about the money does not repeat the decision (Q145)', () => {
  const t = 'F2_DECISION_NEXT';
  const own = 'The money has still not arrived. We called them today.';
  const text = next(own, t);
  expect(text).toBe(
    `Hi Ana,\n\n${own}\n\nWe'll be in touch by 15 January 2027 at the latest.\n\nBest regards,\nYour Case Management Team at the Office`
  );
  expect(newsIn(text)).toEqual([]);
  expect(progressProblem(t, text)).toBeNull();
  // No word is asked for (review of wave 13).
  for (const s of [
    'The pension office has still not paid. We called them today.',
    'Nothing has arrived so far, so we called the office today.',
    'It is taking longer than we expected. We will call again on Monday.',
  ])
    expect(progressProblem(t, next(s, t)), s).toBeNull();
  expect(progressProblem(t, next('', t))).toContain('delay');
  expect(
    progressProblem(
      t,
      `Hi Ana,\n\n${own} We'll be in touch by 15 January 2027.`
    )
  ).toContain('paragraph of their own');
  // The sentence of the first update is no paragraph of their own.
  const first =
    "We've received the official decision and are now waiting for the funds to arrive in our partner law firm's escrow account.";
  expect(progressProblem(t, next(first, t))).toContain('delay');
  // An open draft from before: still seen as untouched.
  const before = next('', t).replace("We'll be", `${first}\n\nWe'll be`);
  expect(before).not.toBe(next('', t));
  expect(inCurrentWording({ templateKey: t, draftBody: before })).toBe(
    next('', t)
  );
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
  // Ordinary wording (recheck, should 1).
  for (const s of [
    'The payment has arrived.',
    'The refund of €4,250 has arrived.',
    'Your refund has been paid.',
    'The pension office paid out your refund yesterday.',
  ])
    expect(newsIn(s), s).toEqual(['funds']);
  expect(newsIn('Your application was successful.')).toEqual(['decision']);
  for (const s of [
    'The pension office has received your refund application.',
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
  // Every wrong day, once and in order; the planned one is not among them.
  const several = followUpReason(
    {
      templateKey: 'R1_ROUTINE',
      body: "We'll call the office on 14 January 2027. Our next follow-up is scheduled for 12 January 2027. We will follow up on 19 January 2027. We'll phone the office again on 14 January 2027.",
    },
    { today: '2027-01-08' },
    { date: '2027-01-19' }
  )!;
  expect(several.key).toBe(
    'action:12 January 2027,14 January 2027:19 January 2027'
  );
  expect(several.reason).toContain('not 12 January 2027 and 14 January 2027');
});
