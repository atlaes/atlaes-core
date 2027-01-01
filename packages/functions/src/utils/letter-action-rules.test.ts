import { describe, expect, it } from 'vitest';
import {
  deadlineHint,
  deadlineNotices,
  ACTION_GROUPS,
  choiceOf,
  emptyDraft,
  forwardLink,
  handledBlock,
  mayReopen,
  newAction,
  officeDateNote,
  processLink,
  requestLink,
  reviewHint,
  settledElsewhere,
  suggestedActions,
  waitingText,
} from '../../../../apps/admin/lib/letter-action-rules';
import { claimTabOf } from '../../../../apps/admin/lib/claim-tabs';
import { letterOf } from '../../../../apps/admin/lib/document-dispatch-rules';
import {
  ADDABLE_KINDS,
  countingDeadline,
  deadlineOutcome,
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
  const link = forwardLink('c1', 'l1');
  expect(link).toBe('/claims/c1?forwardLetter=l1#forwarded');
  // Read there by DocumentDispatchCard, which is on this tab.
  const { searchParams, hash } = new URL(link, 'https://admin.example');
  const page = { letters: [{ id: 'l1' }] } as never;
  expect(letterOf(page, searchParams.get('forwardLetter'))).toBe('l1');
  expect(claimTabOf(hash.slice(1), null)).toBe('documents');
});

it('leads from Kontenklärung and deregistration to their sections', () => {
  const at = (kind: string) =>
    processLink(action({ kind }), 'c1')?.href.split('#')[1];
  expect(at('start_clarification')).toBe('kontenklaerung');
  expect(claimTabOf('kontenklaerung', null)).toBe('documents');
  expect(at('start_deregistration')).toBe('deregistration-surcharge');
  expect(claimTabOf('deregistration-surcharge', null)).toBe('payout');
  expect(at('internal')).toBeUndefined();
  expect(
    processLink(action({ kind: 'start_clarification', status: 'done' }), 'c1')
  ).toBeNull();
  // Once the client was asked, too.
  expect(requestLink('start_clarification', 'c1')).toBe(
    '/claims/c1#kontenklaerung'
  );
  expect(requestLink('start_child_periods', 'c1')).toBe(
    '/claims/c1#child-raising'
  );
  expect(requestLink('request_documents', 'c1')).toBe(
    '/claims/c1#client-requests'
  );
  expect(choiceOf('start_clarification')?.hint).not.toMatch(/by hand/);
});

it('says whether the date of the office is confirmed before it goes along', () => {
  const note = (deadline: string | null, deadlineConfirmed: boolean) =>
    officeDateNote({ deadline, deadlineConfirmed }, (d) => `<${d}>`);
  expect(note('2027-01-15', false)).toMatchObject({ unconfirmed: true });
  expect(note('2027-01-15', false).text).toContain(
    '<2027-01-15> (read, not confirmed)'
  );
  expect(note('2027-01-15', true)).toMatchObject({ unconfirmed: false });
  expect(note('2027-01-15', true).text).toContain('<2027-01-15> (confirmed)');
  expect(note(null, false).text).toMatch(/No date to answer by was read/);
  expect(note(null, true).text).toMatch(/Staff confirmed/);
  expect(officeDateNote(null, String).unconfirmed).toBe(true);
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
    recordedOn: '2026-12-20',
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

  it('of two with the same date, is the earlier one, and says so', () => {
    const same = [
      letter('2026-12-10', '2027-01-12'),
      letter('2026-12-10', '2027-01-30'),
    ];
    expect(counts(own, ...same)).toEqual(both('2027-01-12'));
    expect(deadlineOutcome([own, ...same]).unsure).toBe('same_date');
    // Older letters of one day, or the same deadline: nothing is unclear.
    const newer = letter('2026-12-20', '2027-02-01');
    expect(deadlineOutcome([...same, newer]).unsure).toBeNull();
    expect(deadlineOutcome([same[0], same[0]]).unsure).toBeNull();
  });

  it('is the earlier one while a letter date is not known', () => {
    expect(counts(own, letter(null, '2027-01-02'))).toEqual(both('2027-01-02'));
    expect(counts(own, letter(null, '2027-02-02'))).toEqual(both('2027-01-05'));
  });

  it('is of the first letter only if no other gives one', () => {
    const original = letter(null, '2027-01-02', { role: 'original' });
    const undated = { ...own, letterDate: null };
    expect(counts(own, original)).toEqual(both('2027-01-05'));
    expect(counts(undated, { ...original, letterDate: '2026-11-01' })).toEqual(
      both('2027-01-05')
    );
    expect(counts({ ...own, deadline: null }, original)).toEqual(
      both('2027-01-02')
    );
  });

  it('is not one that had passed when it was recorded, if another is ahead', () => {
    const late = letter('2026-12-15', '2026-12-18');
    expect(counts(own, late)).toEqual(both('2027-01-05'));
    expect(deadlineOutcome([own, late]).passed).toBe(late);
    // Nothing else to work to, or an older letter: no question.
    expect(counts({ ...own, deadline: null }, late)).toEqual(
      both('2026-12-18')
    );
    expect(deadlineOutcome([late]).passed).toBeNull();
    const old = letter('2026-11-10', '2026-12-18');
    expect(deadlineOutcome([own, old]).passed).toBeNull();
    // It passed after it was recorded: it stays the one that counts.
    const known = { ...late, recordedOn: '2026-12-16' };
    expect(counts(own, known)).toEqual(both('2026-12-18'));
    expect(deadlineOutcome([own, known]).passed).toBeNull();
  });

  it('asks about a passed first letter while the reminder has no date', () => {
    const original = letter('2026-11-01', '2026-12-01', { role: 'original' });
    const undated = { ...own, letterDate: null };
    expect(deadlineOutcome([undated, original])).toMatchObject({
      counts: { deadline: '2027-01-05' },
      passed: { deadline: '2026-12-01' },
    });
    expect(deadlineOutcome([own, original]).passed).toBeNull();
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

  it('says why a deadline is used, while the action is open', () => {
    const a = {
      status: 'open' as const,
      currentDeadline: '2027-01-12',
      deadlineUnsure: null,
      passedDeadline: null,
    };
    const texts = (over: object) =>
      deadlineNotices({ ...a, ...over }, (v) => v ?? '');
    expect(texts({})).toEqual([]);
    expect(texts({ deadlineUnsure: 'same_date' })[0]).toContain('same date');
    expect(texts({ deadlineUnsure: 'undated' })[0]).toContain('not known');
    const [passed] = texts({ passedDeadline: '2026-12-01' });
    expect(passed).toContain('2026-12-01');
    expect(passed).toContain('2027-01-12');
    expect(texts({ passedDeadline: '2026-12-01', status: 'done' })).toEqual([]);
  });
});
