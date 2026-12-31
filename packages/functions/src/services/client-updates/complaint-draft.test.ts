/** The two dates in the text about a complaint (launch task 69). */
import { describe, expect, it } from 'vitest';
import { complaintCallDue, waitInWords } from '../../utils/complaints';
import {
  complaintVariables,
  oldCallProblem,
  refreshComplaint,
} from './complaint-draft';

const dates = {
  callDue: '2026-12-03',
  promised: '2026-11-27',
  submissionDate: '2026-05-04',
  today: '2026-11-19',
};
const body =
  "We're waiting for management's response and will follow up by 3 December 2026. We will write with your next update by 27 November 2026.";
const draft = { variables: complaintVariables(dates), draftBody: body } as any;

describe('dates of a complaint', () => {
  it('19 November plus 14 days is 3 December; never in the past', () => {
    expect(complaintCallDue('2026-11-19', 14, '2026-11-19')).toBe('2026-12-03');
    expect(complaintCallDue('2026-10-01', 14, '2026-11-19')).toBe('2026-11-19');
  });

  it('the wait in words', () => {
    expect([0, 1, 6, 13].map(waitInWords)).toEqual([
      'less than a month',
      'one month',
      'six months',
      '13 months',
    ]);
  });

  it('no call planned: the date is left open, which blocks sending', () => {
    expect(
      complaintVariables({ ...dates, callDue: null }).actionDate
    ).toBeNull();
  });

  it('nothing moved, or a text from before: it stays', () => {
    expect(refreshComplaint(draft, false, dates)).toBeNull();
    expect(
      refreshComplaint({ variables: {}, draftBody: body }, false, dates)
    ).toBeNull();
  });

  it('in a text staff changed, only the date that moved is replaced', () => {
    const now = { ...dates, callDue: '2026-12-10' };
    const fresh = refreshComplaint(draft, true, now)!;
    expect(fresh.body).toContain('follow up by 10 December 2026');
    expect(fresh.body).toContain('next update by 27 November 2026');
    expect(refreshComplaint(draft, false, now)!.body).toBeNull();
  });

  it('an old date written by hand has to be corrected first', () => {
    const own = { ...draft, draftBody: 'We call again on 3 December 2026.' };
    const moved = refreshComplaint(own, true, {
      ...dates,
      callDue: '2026-12-10',
    })!;
    const after = { variables: moved.variables, draftBody: moved.body };
    expect(oldCallProblem(after)).toContain('10 December 2026');
    expect(
      oldCallProblem({ ...after, draftBody: 'We call on 10 December 2026.' })
    ).toBeNull();
    const none = refreshComplaint(own, true, { ...dates, callDue: null })!;
    expect(
      oldCallProblem({ variables: none.variables, draftBody: none.body })
    ).toContain('no call');
  });
});
