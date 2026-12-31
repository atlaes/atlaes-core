import { expect, it } from 'vitest';
import { renderGprMail } from '../client-mails/gpr-mail';
import { a1002DayZero } from './a1002';
import { a1002Mail, documentsMail } from './copy';

const A = { firstName: 'Juan', url: 'https://example.com/claims/1' };

it('every A1002 e-mail greets, has one button and the sign-off', () => {
  for (const step of ['r1', 'r2', 'r3'])
    for (const evidence of ['none', 'current', 'unclear'] as const) {
      const mail = a1002Mail(step, { ...A, evidence });
      const { text, html } = renderGprMail(mail);
      expect(text).toContain('Hi Juan,');
      expect(text).toContain('Germany Pension Refund Team');
      expect(mail.blocks.filter((b) => b.kind === 'button')).toHaveLength(1);
      expect(html).toContain('https://example.com/claims/1');
    }
});

it('says "we filled in the form" only to who never downloaded it', () => {
  const body = (evidence: 'none' | 'current' | 'unclear') =>
    renderGprMail(a1002Mail('r1', { ...A, evidence })).text;
  expect(body('none')).toContain("We've already filled in the form for you");
  expect(body('current')).toContain('leave section A3 unsigned');
  expect(body('unclear')).toContain('If you still need the form');
  expect(body('unclear')).not.toContain('A3');
});

it('the other documents: the list in every e-mail, guidance on day 7', () => {
  const items = [
    { label: 'Payslip', guidance: 'One from 2019 is enough.' },
    { label: 'Marriage certificate', guidance: null },
  ];
  const text = (step: string) =>
    renderGprMail(documentsMail(step, { ...A, items })).text;
  for (const step of ['r1', 'r2', 'r3']) {
    expect(text(step)).toContain('Payslip');
    expect(text(step)).toContain('Marriage certificate');
  }
  expect(text('r1')).not.toContain('One from 2019');
  expect(text('r2')).toContain('Payslip: One from 2019 is enough.');
});

it('day zero after a later filing date is the day the step opens again', () => {
  const window = {
    waited: true,
    invitedAt: new Date('2027-01-10T08:00:00Z'),
    invitedFileFrom: '2027-02-20',
    answeredAt: null,
    answeredFileFrom: null,
    changes: null,
    checkedAt: null,
  };
  const facts = {
    today: '2027-06-01',
    windowDays: 45,
    fileFrom: '2027-02-20',
    window,
  };
  expect(a1002DayZero(facts, '2026-12-01')).toBe('2027-01-10');
  expect(a1002DayZero({ ...facts, fileFrom: '2027-07-01' }, '2026-12-01')).toBe(
    '2027-05-17'
  );
  expect(
    a1002DayZero(
      { ...facts, window: { ...window, invitedAt: null } },
      '2026-12-01'
    )
  ).toBeNull();
  expect(a1002DayZero({ ...facts, window: null }, '2026-12-01')).toBe(
    '2026-12-01'
  );
});
