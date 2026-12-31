import { describe, expect, it } from 'vitest';
import {
  deadlineHint,
  undatedLetters,
  ACTION_GROUPS,
  choiceOf,
  emptyDraft,
  forwardLink,
  handledBlock,
  mayReopen,
  newAction,
  reviewHint,
  settledElsewhere,
  suggestedActions,
  waitingText,
} from '../../../../apps/admin/lib/letter-action-rules';
import {
  ADDABLE_KINDS,
  countingDeadline,
  kindOfRequest,
  LETTER_ACTION_KINDS,
  REQUEST_KINDS,
  statusOfRequest,
  type LetterDeadline,
} from './letter-actions';

const counts = (over: object = {}): any => ({
  total: 3,
  required: 0,
  optional: 0,
  reviewed: false,
  steps: [],
  ...over,
});
const action = (over: object = {}): any => ({
  kind: 'internal',
  status: 'open',
  request: null,
  ...over,
});

describe('the choice of actions', () => {
  const choices = ACTION_GROUPS.flatMap((g) => g.choices);

  it('offers what the server takes, with the same words', () => {
    const of = (form: string) =>
      choices
        .filter((c) => c.form === form)
        .map((c) => c.kind)
        .sort();
    expect(of('here')).toEqual([...ADDABLE_KINDS].sort());
    expect(of('request')).toEqual([...REQUEST_KINDS].sort());
    expect(of('office')).toEqual(['change_office']);
    for (const c of choices)
      expect(c.label).toBe(LETTER_ACTION_KINDS[c.kind].label);
  });

  it('has the ten kinds of the handover', () => {
    for (const label of [
      'No action required',
      'Make available to customer',
      'Request customer confirmation',
      'Request additional documents',
      'Request additional information',
      'Initiate Kontenklärung',
      'Initiate Kindererziehungszeiten questionnaire',
      'Initiate deregistration process',
      'Handle internally',
      'Set follow-up date',
    ])
      expect(choices.map((c) => c.label)).toContain(label);
    expect(choiceOf('start_deregistration')!.hint).toMatch(/No fee is added/);
  });
});

describe('a new action', () => {
  it('needs a reason or a date where the server asks for one', () => {
    expect(newAction(emptyDraft('no_action'), 'a')).toBeNull();
    expect(newAction(emptyDraft('follow_up'), 'a')).toBeNull();
    expect(newAction(emptyDraft('request_documents'), 'a')).toBeNull();
    expect(
      newAction(emptyDraft('no_action', { outcome: ' Record only ' }), 'a')
    ).toMatchObject({ id: 'a', outcome: 'Record only', dueDate: null });
    expect(
      newAction(emptyDraft('internal', { title: ' P45 ', outcome: 'x' }), 'a')
    ).toMatchObject({ title: 'P45', outcome: null, required: true });
  });

  it('is suggested for each thing asked, required or not', () => {
    const facts: any[] = [
      { field: 'deadline', suggested: '2027-01-15', decided: null },
      {
        field: 'requests',
        suggested: [],
        decided: {
          value: [
            { item: 'P45', person: 'spouse', mandatory: true, needs: ['copy'] },
            {
              item: 'Withdrawal',
              person: 'unknown',
              mandatory: false,
              needs: [],
            },
          ],
        },
      },
    ];
    const label = (p: string) => p.toUpperCase();
    const drafts = suggestedActions(facts, label, []);
    expect(drafts).toMatchObject([
      {
        title: 'P45 (SPOUSE)',
        required: true,
        person: 'spouse',
        officeDeadline: '2027-01-15',
      },
      { title: 'Withdrawal', required: false },
    ]);
    expect(
      suggestedActions(facts, label, [{ title: 'P45 (SPOUSE)' }])
    ).toHaveLength(1);
    expect(suggestedActions([], label, [])).toEqual([]);
  });
});

describe('what the letter waits for', () => {
  it('says so on the card and at the old step', () => {
    expect(waitingText(null)).toBeNull();
    expect(handledBlock(null)).toBeNull();
    // Optional ones hold nothing up.
    expect(waitingText(counts({ optional: 2 }))).toBeNull();
    expect(handledBlock(counts({ optional: 2 }))).toBeNull();
    expect(waitingText(counts({ required: 1 }))).toMatch(/1 required action /);
    expect(waitingText(counts({ required: 2, reviewed: true }))).toBe(
      'Reviewed · waiting for 2 actions'
    );
    expect(handledBlock(counts({ required: 2 }))).toMatch(/2 required actions/);
  });

  it('says what finishing the review does', () => {
    expect(reviewHint(counts())).toMatch(/closes the letter/);
    expect(reviewHint(counts({ required: 1, optional: 1 }))).toMatch(
      /stays open for 1 required action .*1 optional action does not/
    );
  });

  it('settles a request on the claim, and opens only its own actions', () => {
    const asked = (state: string) => action({ request: { state } });
    expect(settledElsewhere(asked('open'))).toBe(true);
    expect(settledElsewhere(asked('closed'))).toBe(false);
    expect(settledElsewhere(action())).toBe(false);
    expect(mayReopen(action({ status: 'done' }))).toBe(true);
    expect(mayReopen(action())).toBe(false);
    expect(mayReopen(action({ status: 'done', kind: 'change_office' }))).toBe(
      false
    );
    expect(mayReopen({ ...asked('accepted'), status: 'done' })).toBe(false);
  });
});

it('leads to the forwarding form of the claim, with the letter', () => {
  expect(forwardLink('c1', 'l1')).toBe('/claims/c1?forwardLetter=l1#forwarded');
});

it('a request to the client decides about its action', () => {
  expect(kindOfRequest('text')).toBe('request_information');
  expect(kindOfRequest('files')).toBe('request_documents');
  expect(statusOfRequest('accepted')).toBe('done');
  expect(statusOfRequest('closed')).toBe('not_needed');
  // A reply alone settles nothing.
  expect(statusOfRequest('received')).toBe('open');
});

describe('the deadline that counts', () => {
  const letter = (
    letterDate: string | null,
    deadline: string | null,
    over: Partial<LetterDeadline> = {}
  ): LetterDeadline => ({
    letterId: `${letterDate} ${deadline}`,
    role: 'reminder',
    letterDate,
    deadline,
    received: '2026-12-20',
    ...over,
  });
  const own = letter('2026-12-01', '2027-01-05', { role: 'own' });
  const counts = (...letters: LetterDeadline[]) =>
    [letters, [...letters].reverse()].map(
      (l) => countingDeadline(l)?.deadline ?? null
    );
  const both = (d: string | null) => [d, d];

  it('is of the newest letter date, in any order', () => {
    expect(counts(own)).toEqual(both('2027-01-05'));
    expect(counts(own, letter('2026-12-10', null))).toEqual(both('2027-01-05'));
    const [old, last] = [
      letter('2026-12-10', '2027-01-30'),
      letter('2026-12-28', '2027-01-12'),
    ];
    expect(counts(own, old, last)).toEqual(both('2027-01-12'));
    expect(counts(letter('2026-11-01', null, { role: 'own' }))).toEqual(
      both(null)
    );
  });

  it('of two with the same date, of the one received later', () => {
    expect(
      counts(
        letter('2026-12-10', '2027-01-30', { received: '2026-12-21' }),
        letter('2026-12-10', '2027-01-12', { received: '2026-12-22' })
      )
    ).toEqual(both('2027-01-12'));
  });

  it('is the earlier one while a letter date is not known', () => {
    expect(counts(own, letter(null, '2027-01-02'))).toEqual(both('2027-01-02'));
    expect(counts(own, letter(null, '2027-02-02'))).toEqual(both('2027-01-05'));
  });

  it('is of the first letter only if no other gives one', () => {
    const original = letter(null, '2026-12-05', { role: 'original' });
    expect(counts(own, original)).toEqual(both('2027-01-05'));
    expect(counts({ ...own, deadline: null }, original)).toEqual(
      both('2026-12-05')
    );
  });
});

describe('the letters behind a deadline on the screen', () => {
  const says = (letterId: string, over: object = {}) => ({
    letterId,
    fileName: `${letterId}.pdf`,
    role: 'reminder' as const,
    letterDate: '2026-12-10',
    deadline: '2027-01-12',
    counts: false,
    ...over,
  });

  it('says whether the chosen letter counts', () => {
    const [one, two] = [says('one'), says('two', { counts: true })];
    expect(deadlineHint([one], 'one')).toBe(
      'The old date stays in the history.'
    );
    expect(deadlineHint([one, two], 'two')).toContain('counts now');
    expect(deadlineHint([one, two], 'one')).toContain('Another letter’s date');
  });

  it('warns while the order of two deadlines is not known', () => {
    const undated = says('two', { letterDate: null });
    expect(undatedLetters([says('one'), undated])).toBe(true);
    expect(undatedLetters([undated])).toBe(false);
    expect(undatedLetters([says('one'), { ...undated, deadline: null }])).toBe(
      false
    );
  });
});
