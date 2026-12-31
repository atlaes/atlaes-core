import { describe, expect, it } from 'vitest';
import {
  coveredSteps,
  dueStep,
  followUpDay,
  followUpDue,
  formEvidence,
  nextUp,
  planAfterDays,
  type ItemState,
} from './client-reminder-rules';

const A1002 = { days: [7, 14, 28], followUpDay: 35 };
const plan = planAfterDays('2027-02-15', A1002);
const START = '2027-01-01';
const fresh: ItemState = {
  sent: [],
  expectedDate: null,
  pausedUntil: null,
  resumedOn: null,
  followedUp: false,
};
const days = (from: string, n: number) =>
  Array.from({ length: n }, (_, i) =>
    new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10)
  );
/** Runs the job every day and writes down what it does. */
function play(over: Partial<ItemState> = {}, startsOn: string | null = START) {
  const s = { ...fresh, ...over, sent: [...(over.sent ?? [])] };
  const log: string[] = [];
  for (const day of days('2027-02-15', 90)) {
    const step = dueStep(plan, s, startsOn, day);
    if (step) {
      s.sent.push(step.key);
      log.push(`${day} ${step.key}`);
    }
    if (followUpDue(plan, s, startsOn, day)) {
      s.followedUp = true;
      log.push(`${day} task`);
    }
  }
  return log;
}

describe('the sequence', () => {
  it('the example of the handover: opened 15 February', () => {
    expect(play()).toEqual([
      '2027-02-22 r1',
      '2027-03-01 r2',
      '2027-03-15 r3',
      '2027-03-22 task',
    ]);
  });

  it('other documents: days 3, 7, 14 and 21', () => {
    expect(
      planAfterDays('2027-02-01', { days: [3, 7, 14], followUpDay: 21 })
    ).toEqual({
      steps: [
        { key: 'r1', on: '2027-02-04' },
        { key: 'r2', on: '2027-02-08' },
        { key: 'r3', on: '2027-02-15' },
      ],
      followUpOn: '2027-02-22',
    });
  });

  it('switched off: nothing', () => {
    expect(play({}, null)).toEqual([]);
  });

  it('nothing for a day before the start date', () => {
    expect(play({}, '2027-02-23')).toEqual([
      '2027-03-01 r2',
      '2027-03-15 r3',
      '2027-03-22 task',
    ]);
    // Past the last day at the start: no e-mail and no task.
    expect(play({}, '2027-03-23')).toEqual([]);
  });

  it('a missed day is made up for the day after, not later', () => {
    expect(dueStep(plan, fresh, START, '2027-02-23')?.key).toBe('r1');
    expect(dueStep(plan, fresh, START, '2027-02-24')).toBeNull();
  });

  it('after a gap only the newest, and never an older one', () => {
    expect(dueStep(plan, fresh, START, '2027-03-01')?.key).toBe('r2');
    const s = { ...fresh, sent: ['r2'] };
    expect(dueStep(plan, s, START, '2027-02-22')).toBeNull();
  });
});

describe('more time and pauses', () => {
  it('quiet until the date, no backlog, the rest as planned', () => {
    expect(play({ expectedDate: '2027-03-10' })).toEqual([
      '2027-03-15 r3',
      '2027-03-22 task',
    ]);
  });

  it('a date after the last day moves the task there', () => {
    expect(play({ expectedDate: '2027-04-02' })).toEqual(['2027-04-02 task']);
    expect(
      play({ pausedUntil: '2027-04-05', expectedDate: '2027-04-02' })
    ).toEqual(['2027-04-05 task']);
  });

  it('ended early: what fell into the pause is skipped', () => {
    expect(play({ resumedOn: '2027-03-02' })).toEqual([
      '2027-03-15 r3',
      '2027-03-22 task',
    ]);
  });

  it('no e-mail once a person follows up', () => {
    expect(play({ followedUp: true })).toEqual([]);
  });
});

it('a step of the next two days is covered by today’s e-mail', () => {
  const at = (day: string) =>
    coveredSteps(plan, fresh, START, day, 2).map((s) => s.key);
  expect(at('2027-02-19')).toEqual([]);
  expect(at('2027-02-20')).toEqual(['r1']);
  expect(at('2027-02-22')).toEqual([]);
});

it('says what comes next', () => {
  expect(nextUp(plan, fresh, START, '2027-02-16')).toEqual({
    what: 'email',
    step: 'r1',
    on: '2027-02-22',
  });
  const all = { ...fresh, sent: ['r1', 'r2', 'r3'] };
  expect(nextUp(plan, all, START, '2027-03-16')).toEqual({
    what: 'task',
    on: '2027-03-22',
  });
  expect(followUpDay(plan, { ...all, followedUp: true }, START)).toBeNull();
  expect(nextUp(plan, fresh, null, '2027-02-16')).toBeNull();
});

it('only a confirmed download of the current form counts', () => {
  const at = new Date();
  expect(formEvidence([], 'a', null)).toBe('none');
  expect(formEvidence([], 'a', at)).toBe('unclear');
  expect(formEvidence([{ fingerprint: 'a', confirmedAt: null }], 'a', at)).toBe(
    'unclear'
  );
  expect(formEvidence([{ fingerprint: 'b', confirmedAt: at }], 'a', at)).toBe(
    'unclear'
  );
  expect(
    formEvidence(
      [
        { fingerprint: 'b', confirmedAt: at },
        { fingerprint: 'a', confirmedAt: at },
      ],
      'a',
      null
    )
  ).toBe('current');
});

it('the start date counts for tasks too, by the day they open', () => {
  expect(followUpDay(plan, fresh, '2027-03-23')).toBeNull();
  // The client's date is after the start: that is the day of the task.
  const later = { ...fresh, expectedDate: '2027-04-10' };
  expect(followUpDay(plan, later, '2027-03-23')).toBe('2027-04-10');
  expect(followUpDay(plan, later, '2027-04-11')).toBeNull();
});

it('named in three e-mails: only the task is left', () => {
  const s = { ...fresh, sent: ['r1'], messages: 3 };
  expect(dueStep(plan, s, START, '2027-03-01')).toBeNull();
  expect(nextUp(plan, s, START, '2027-03-01')).toEqual({
    what: 'task',
    on: '2027-03-22',
  });
});
