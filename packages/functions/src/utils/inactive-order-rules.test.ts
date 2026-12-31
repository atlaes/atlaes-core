import { describe, expect, it } from 'vitest';
import {
  checkInactive,
  decisionProblem,
  hasMoved,
  stoppedDays,
  type InactiveFacts,
  type Owed,
} from './inactive-order-rules';

const owed = (over: Partial<Owed> = {}): Owed => ({
  subjectKey: 'a1002',
  label: 'Certificate',
  since: '2027-02-15',
  dueDate: null,
  expectedDate: null,
  ...over,
});
const facts = (over: Partial<InactiveFacts> = {}): InactiveFacts => ({
  owed: [owed()],
  lastAnswerOn: null,
  stops: [],
  reminders: ['2027-02-22'],
  standsStill: null,
  ...over,
});
const state = (f: InactiveFacts, today: string) =>
  checkInactive(f, 24, today)?.state;

describe('when an order counts as inactive', () => {
  it('24 months after the client first owed something, not a day earlier', () => {
    expect(state(facts(), '2029-02-14')).toBe('counting');
    expect(state(facts(), '2029-02-15')).toBe('due');
    expect(checkInactive(facts(), 12, '2028-02-15')?.state).toBe('due');
    const two = [owed(), owed({ subjectKey: 'b', since: '2026-12-01' })];
    expect(checkInactive(facts({ owed: two }), 24, '2029-01-01')).toMatchObject(
      { owedSince: '2026-12-01', dueOn: '2028-12-01', state: 'due' }
    );
  });

  it('owes nothing: never', () => {
    expect(checkInactive(facts({ owed: [] }), 24, '2040-01-01')).toBeNull();
  });

  it('an answer starts the count again; reminders before it do not count', () => {
    const f = facts({ lastAnswerOn: '2027-06-01' });
    expect(state(f, '2029-05-31')).toBe('counting');
    expect(state(f, '2029-06-01')).toBe('no_reminder');
    expect(
      state({ ...f, reminders: ['2027-02-22', '2027-07-01'] }, '2029-06-01')
    ).toBe('due');
  });

  it('without a reminder it is listed, not due', () => {
    expect(state(facts({ reminders: [] }), '2029-02-15')).toBe('no_reminder');
  });

  it("the client's own date and a date ahead come first", () => {
    const asked = [owed({ expectedDate: '2027-04-15' })];
    const f = facts({ owed: asked, reminders: ['2027-05-01'] });
    expect(state(f, '2029-04-14')).toBe('counting');
    expect(state(f, '2029-04-15')).toBe('due');
    expect(
      checkInactive(
        facts({ owed: [owed({ dueDate: '2029-03-01' })] }),
        24,
        '2029-02-20'
      )
    ).toMatchObject({
      state: 'stopped',
      standsStill: 'The client has time until 2029-03-01',
    });
    expect(
      state(facts({ owed: [owed({ dueDate: '2027-03-01' })] }), '2029-02-15')
    ).toBe('due');
  });

  it('days of holds are added, overlapping ones once', () => {
    const stops = [
      { from: '2027-03-01', to: '2027-03-11' },
      { from: '2027-03-06', to: '2027-03-21' },
      { from: '2026-01-01', to: '2027-02-20' },
    ];
    expect(stoppedDays(stops, '2027-02-15', '2029-01-01')).toBe(25);
    expect(state(facts({ stops }), '2029-03-11')).toBe('counting');
    expect(state(facts({ stops }), '2029-03-12')).toBe('due');
    // Still going on: every day moves the end.
    const open = [{ from: '2028-12-01', to: null }];
    expect(state(facts({ stops: open }), '2030-12-01')).toBe('counting');
  });

  it('on hold today: no review', () => {
    expect(state(facts({ standsStill: 'On hold' }), '2029-02-15')).toBe(
      'stopped'
    );
  });

  it('a pause does not close an open review, an answer does', () => {
    const at = checkInactive(facts(), 24, '2029-02-15')!;
    const paused = facts({ stops: [{ from: '2029-02-16', to: null }] });
    expect(hasMoved(at, checkInactive(paused, 24, '2029-03-01'))).toBe(false);
    const answered = facts({ lastAnswerOn: '2029-02-20' });
    expect(hasMoved(at, checkInactive(answered, 24, '2029-03-01'))).toBe(true);
    expect(hasMoved(at, null)).toBe(true);
  });
});

it('ending an order needs a reason, a day and the clause of the terms', () => {
  const end = {
    decision: 'end' as const,
    reason: 'No answer since 2027',
    effectiveOn: '2029-04-01',
    termsBasis: 'Clause 1',
  };
  const today = '2029-03-01';
  const problem = (over: object) => decisionProblem({ ...end, ...over }, today);
  expect(problem({})).toBeNull();
  expect(problem({ reason: ' ' })).toBe('Give the reason');
  expect(problem({ effectiveOn: null })).toMatch(/date/);
  expect(problem({ termsBasis: null })).toMatch(/clause/);
  expect(problem({ effectiveOn: '2029-02-28' })).toMatch(/past/);
  expect(
    problem({ decision: 'continue', effectiveOn: null, termsBasis: null })
  ).toBeNull();
});
