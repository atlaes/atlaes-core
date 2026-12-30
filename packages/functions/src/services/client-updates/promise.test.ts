/** The promised date in a text (launch task 71). Pure. */
import { describe, expect, it } from 'vitest';
import * as admin from '../../../../../apps/admin/lib/promise-rules';
import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import { TEMPLATES } from './emails/templates';
import { promiseOfText, promisedDates, promiseVariable } from './promise';
import { renderTemplate } from './templates';

const base = {
  current: '2027-01-08',
  today: '2026-12-18',
  submissionDate: '2026-11-01',
  active: true,
};
const text = (date: string) =>
  `Hi Ana,\n\nNo news. I'll update you again by ${date}.`;

describe('the date in a text', () => {
  const keys = Object.keys(TEMPLATES) as ClientUpdateTemplate[];
  it('is found in every text that promises one, and in the admin app too', () => {
    const none: string[] = [];
    for (const template of keys) {
      const variables = {
        date: '8 January 2027',
        customerUpdateDate: '8 January 2027',
        [promiseVariable(template)]: '8 January 2027',
      };
      const { body } = renderTemplate({
        template,
        variables,
        customerTaskOpen: false,
      });
      if (!body.includes('8 January 2027')) {
        none.push(template);
        continue;
      }
      expect(promisedDates(body), template).toEqual(['2027-01-08']);
      expect(admin.promisedDates(body), template).toEqual(['2027-01-08']);
      const moved = admin.putPromise(body, '2027-01-15');
      expect(promisedDates(moved), template).toEqual(['2027-01-15']);
    }
    expect(none).toEqual([]);
  });

  it('ignores other dates', () => {
    const body =
      'We called the office on 3 December 2026. Please reply by 5 January 2027.';
    expect(promisedDates(body)).toEqual([]);
    expect(admin.promisedDates(body)).toEqual([]);
    expect(admin.putPromise(body, '2027-01-15')).toBe(body);
  });

  it('is the new promise once sent', () => {
    expect(promiseOfText({ ...base, body: text('15 January 2027') })).toEqual({
      date: '2027-01-15',
      problem: null,
    });
    // No date in the text: the client keeps the one they have.
    expect(promiseOfText({ ...base, body: 'Hi Ana,\n\nNo news.' })).toEqual({
      date: null,
      problem: null,
    });
  });

  it.each([
    [
      'two dates',
      {
        body: `${text('9 January 2027')} You'll hear from me by 12 January 2027.`,
      },
      'two dates',
    ],
    [
      'another date beside it',
      { body: text('9 January 2027'), confirmed: '2027-01-10' },
      'beside it',
    ],
    ['only beside it', { body: 'Hi', confirmed: '2027-01-10' }, 'does not say'],
    ['in the past', { body: text('1 December 2026') }, 'later day'],
    ['too far away', { body: text('16 January 2027') }, 'more than 28 days'],
    ['unreadable', { body: "You'll hear from me by 8 Jan." }, 'cannot be read'],
    ['none, and none on file', { body: 'Hi', current: null }, 'no date'],
    [
      'none, and the promise is due',
      { body: 'Hi', current: '2026-12-18' },
      'when the next one comes',
    ],
  ])('refuses: %s', (_name, over, problem) => {
    const res = promiseOfText({ ...base, ...over });
    expect(res.date).toBeNull();
    expect(res.problem).toContain(problem);
  });
});
