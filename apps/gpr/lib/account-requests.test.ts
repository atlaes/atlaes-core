import { describe, expect, it } from 'vitest';
import type { AccountOpenTask } from './account-api';
import {
  answerProblem,
  dueSentence,
  moreTimeRange,
  owedTasks,
} from './account-requests';

describe('answering a request', () => {
  it('needs what was asked for', () => {
    expect(answerProblem('files', 0, 'text')).toBeTruthy();
    expect(answerProblem('files', 1, '')).toBeNull();
    expect(answerProblem('text', 1, ' ')).toBeTruthy();
    expect(answerProblem('text', 0, 'Berlin')).toBeNull();
    expect(answerProblem('both', 0, ' ')).toBeTruthy();
    expect(answerProblem('both', 1, '')).toBeNull();
    expect(answerProblem('both', 0, 'Berlin')).toBeNull();
    // Neither a file nor a text is a signature.
    expect(answerProblem('signature', 1, 'I agree')).toBeTruthy();
  });

  it('more time: from tomorrow, over the end of the year', () => {
    expect(moreTimeRange('2026-12-31', '2027-06-29')).toEqual({
      min: '2027-01-01',
      max: '2027-06-29',
    });
  });

  it('more time: nothing to choose once it is used up', () => {
    expect(moreTimeRange('2026-12-31', '2026-12-31')).toBeNull();
    expect(moreTimeRange('2026-12-31', null)).toBeNull();
  });
});

it('open items: only what is still owed, the earliest first', () => {
  const task = (id: string, over: Partial<AccountOpenTask>) =>
    ({ id, dueDate: null, receivedAt: null, ...over }) as AccountOpenTask;
  const tasks = [
    task('open', {}),
    task('received', { receivedAt: '2027-02-01' }),
    task('due', { dueDate: '2027-03-01' }),
  ];
  expect(owedTasks(tasks).map((t) => t.id)).toEqual(['due', 'open']);
  expect(owedTasks([tasks[1]])).toEqual([]);
});

it('says until when, and after that day that it is not too late', () => {
  const say = (today: string) => dueSentence('2027-01-18', today, (d) => d);
  expect(say('2027-01-18')).toBe('Please send this by 2027-01-18.');
  expect(say('2027-01-19')).toContain('You can still send it now');
});
