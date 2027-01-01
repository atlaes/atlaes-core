import { describe, expect, it } from 'vitest';
import {
  NOTICE_LINES,
  deletionNoticeMail,
  openingLine,
} from './deletion-notice';
import { renderGprMail } from './gpr-mail';

const known = (on: string) => ({ on, known: true });

describe('the notice before an inactive account is deleted', () => {
  it('has the text of the handover', () => {
    const { text, subject } = renderGprMail(
      deletionNoticeMail({
        firstName: 'Mei',
        last: known('2024-02-10'),
        today: '2027-01-01',
        deleteOn: '2027-01-31',
      }),
      'Germany Pension Refund Team'
    );
    expect(subject).toBe(
      'Your Germany Pension Refund account is scheduled for deletion'
    );
    for (const line of [
      'Hi Mei,',
      "It's been almost three years since you last accessed your Germany Pension Refund account.",
      "To protect your personal information, we're planning to delete your inactive account on 31 January 2027.",
      "If you'd like to keep your account, simply log in before that date.",
      'Keep my account',
      '/auth',
      "Otherwise, there's nothing you need to do.",
      'Best regards,\nGermany Pension Refund Team',
    ])
      expect(text).toContain(line);
  });

  it('names the actual date when "almost three years" is not true', () => {
    const almost = /almost three years/;
    expect(openingLine(known('2024-04-01'), '2027-01-01')).toMatch(almost);
    expect(openingLine(known('2024-01-02'), '2027-01-01')).toMatch(almost);
    for (const on of ['2024-04-02', '2024-01-01', '2021-06-30'])
      expect(openingLine(known(on), '2027-01-01')).not.toMatch(almost);
    expect(openingLine(known('2021-06-30'), '2027-01-01')).toBe(
      'You last accessed your Germany Pension Refund account on 30 June 2021.'
    );
  });

  it('marks the two lines the handover does not have as drafts', () => {
    expect(NOTICE_LINES.filter((l) => !l.approved).map((l) => l.text)).toEqual([
      'You last accessed your Germany Pension Refund account on [date].',
      "You haven't accessed your Germany Pension Refund account since at least [date].",
    ]);
    expect(NOTICE_LINES).toHaveLength(7);
  });
});
