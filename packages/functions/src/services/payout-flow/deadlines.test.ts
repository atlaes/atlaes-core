import { describe, expect, it } from 'vitest';
import {
  capReviewDate,
  currentReviewDate,
  formalDeadline,
  verifiedDatesProblem,
} from './deadlines';

const today = '2026-12-18';

describe('formal objection deadline', () => {
  it('a stored date without verification never shows', () => {
    expect(
      formalDeadline(
        { objectionDeadline: '2027-01-10', deadlineVerifiedAt: null },
        today
      )
    ).toEqual({ status: 'unverified', date: null });
  });

  it('is open on the day itself and passed the day after', () => {
    const d = { objectionDeadline: today, deadlineVerifiedAt: new Date() };
    expect(formalDeadline(d, today).status).toBe('verified');
    expect(formalDeadline(d, '2026-12-19')).toEqual({
      status: 'passed',
      date: today,
    });
  });

  it('needs both dates, in order, and no future notification', () => {
    expect(verifiedDatesProblem('2026-12-10', '2027-01-10', today)).toBeNull();
    expect(verifiedDatesProblem(null, '2027-01-10', today)).toMatch(/both/);
    expect(verifiedDatesProblem('2026-12-10', null, today)).toMatch(/both/);
    expect(verifiedDatesProblem('2026-12-20', '2027-01-20', today)).toMatch(
      /future/
    );
    expect(verifiedDatesProblem('2026-12-10', '2026-12-10', today)).toMatch(
      /after/
    );
  });

  it('nobody is notified before the decision is made', () => {
    const of = (decisionDate: string | null) =>
      verifiedDatesProblem('2026-12-10', '2027-01-10', today, decisionDate);
    expect(of('2026-12-11')).toMatch(/before the date of the decision/);
    expect(of('2026-12-10')).toBeNull();
    expect(of(null)).toBeNull();
  });
});

describe('requested review date', () => {
  it('stays 7 days before a verified deadline, or on it when close', () => {
    expect(capReviewDate('2027-01-20', '2027-01-15', today)).toBe('2027-01-08');
    expect(capReviewDate('2027-01-05', '2027-01-15', today)).toBe('2027-01-05');
    expect(capReviewDate('2027-01-05', '2026-12-22', today)).toBe('2026-12-22');
    expect(capReviewDate('2027-01-05', '2026-12-01', today)).toBe('2027-01-05');
  });

  it('is renewed when the payout opens after it ran out', () => {
    const base = { today, setByAdmin: false, deadline: null };
    expect(currentReviewDate({ ...base, reviewBy: '2026-11-01' })).toBe(
      '2027-01-01'
    );
    expect(currentReviewDate({ ...base, reviewBy: '2027-01-30' })).toBe(
      '2027-01-30'
    );
    expect(
      currentReviewDate({
        ...base,
        reviewBy: '2026-12-21',
        setByAdmin: true,
      })
    ).toBe('2026-12-21');
  });
});
