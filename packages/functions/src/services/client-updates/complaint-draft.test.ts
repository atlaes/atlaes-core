/** The two dates in the text about a complaint (launch task 69). */
import { describe, expect, it } from 'vitest';
import { complaintCallDue, waitInWords } from '../../utils/complaints';
import {
  complaintProblem,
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

  it('nothing moved: it stays', () =>
    expect(refreshComplaint(draft, false, dates)).toBeNull());

  it('a text from before gets the dates of today', () => {
    const old = {
      variables: { actionDate: '3 December 2026' },
      draftBody: "You've been waiting six months, and we follow up.",
    };
    const later = { ...dates, today: '2026-12-01', promised: null };
    expect(refreshComplaint(old, false, later)!.variables).toMatchObject({
      actionDate: '3 December 2026',
      customerUpdateDate: '15 December 2026',
    });
    expect(
      refreshComplaint(old, true, { ...later, submissionDate: '2026-09-01' })!
        .body
    ).toContain('waiting three months,');
  });

  it('a call whose day has passed is no next step; on its day it still is', () => {
    const on = (today: string) => complaintVariables({ ...dates, today });
    expect(on('2026-12-03').actionDate).toBe('3 December 2026');
    expect(on('2026-12-04').actionDate).toBeNull();
  });

  it('the client date is ahead and within two weeks, also before six months', () => {
    for (const promised of [null, '2026-11-10', '2026-11-19', '2026-12-17']) {
      const date = complaintVariables({
        ...dates,
        promised,
        submissionDate: '2026-09-19',
      }).customerUpdateDate!;
      expect(date).toBe('3 December 2026');
    }
  });

  it('refuses a wrong wait and a later promise', () => {
    const says = (text: string, promising: string | null = null) =>
      complaintProblem({ variables: {}, draftBody: text }, dates, promising);
    expect(says("You've been waiting three months.")).toContain('six months');
    expect(says('You have been waiting for 6 months.')).toBeNull();
    expect(says('We know waiting is hard.')).toBeNull();
    expect(says('', '2026-12-04')).toContain('3 December 2026 or earlier');
    expect(says('', '2026-12-03')).toBeNull();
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
