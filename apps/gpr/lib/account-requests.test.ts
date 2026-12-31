import { describe, expect, it } from 'vitest';
import { answerProblem, moreTimeRange } from './account-requests';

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
