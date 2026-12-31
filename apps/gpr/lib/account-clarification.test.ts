import { describe, expect, it } from 'vitest';
import {
  dateParts,
  dateWords,
  flagsLeft,
  isChanged,
  isNews,
  joinDate,
  needsSignature,
  newActivity,
  withKind,
  type AccountClarification,
} from './account-clarification';

describe('questions about the insurance record', () => {
  it('keeps a date as exact as the client gave it', () => {
    for (const date of ['2015', '2015-03', '2015-03-04', ''])
      expect(joinDate(dateParts(date))).toBe(date);
    expect(joinDate({ year: '2015', month: '3', day: '' })).toBe('2015-03');
    expect(joinDate(dateParts(null))).toBe('');
    // A day without a month is no date: the server asks for it.
    expect(joinDate({ year: '2015', month: '', day: '4' })).toBe('2015--04');
    expect(dateWords('2015-03')).toBe('March 2015');
  });

  it('sends no employer for a time without one', () => {
    const job = {
      ...newActivity('a', { from: '2015-01-01' }),
      institution: 'Test Works',
    };
    expect(withKind(job, 'university').institution).toBe('Test Works');
    expect(withKind(job, 'unemployment').institution).toBe(null);
  });

  it('knows what is not saved yet', () => {
    const saved = { activities: [], explanation: null, noEvidence: false };
    expect(isChanged(undefined, saved)).toBe(false);
    expect(isChanged({ ...saved }, saved)).toBe(false);
    expect(isChanged({ ...saved, noEvidence: true }, saved)).toBe(true);
  });

  it('leaves out what the client just confirmed', () => {
    const flags = ['a', 'b'].map((key) => ({
      key,
      intervalId: null,
      message: key,
    }));
    expect(flagsLeft(flags, ['a']).map((f) => f.key)).toEqual(['b']);
  });

  it('asks for the signature only for the form, and only once', () => {
    const c = (form: object | null) => ({ form }) as AccountClarification;
    expect(needsSignature(c(null))).toBe(false);
    expect(needsSignature(c({ hasSignature: true, signed: false }))).toBe(true);
    expect(needsSignature(c({ hasSignature: true, signed: true }))).toBe(false);
    // Without a signature on file it is asked for later.
    expect(needsSignature(c({ hasSignature: false, signed: false }))).toBe(
      false
    );
  });

  it('shows the decision on the overview for four weeks', () => {
    const r = { endedOn: '2027-01-01' };
    expect(isNews(r, '2027-01-01')).toBe(true);
    expect(isNews(r, '2027-01-29')).toBe(true);
    expect(isNews(r, '2027-01-30')).toBe(false);
  });
});
