/** The promised date in a text (launch task 71). Pure. */
import { readFileSync } from 'node:fs';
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
    // A message without a date: the client keeps the one they have.
    expect(
      promiseOfText({
        ...base,
        body: 'Hi Ana,\n\nNo news.',
        acknowledgement: true,
      })
    ).toEqual({ date: null, problem: null });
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
    ['none in an update', { body: 'Hi' }, 'when the next one comes'],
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

describe('which sentence is our promise', () => {
  it('is read by the same code in the admin app', () => {
    const read = (path: string) =>
      readFileSync(new URL(path, import.meta.url), 'utf8');
    expect(read('../../../../../apps/admin/lib/promise-text.ts')).toBe(
      read('./promise-text.ts')
    );
  });

  const D = '8 January 2027';
  // Handover v1.2, chapters 04 to 07, with [date] filled in.
  it.each([
    `We'll keep you informed as soon as there's any news. In any case, you'll hear from us again by ${D}.`,
    `We'll be in touch as soon as we have news, or by ${D} at the latest.`,
    `We'll be back in touch by ${D}, or sooner if anything changes.`,
    `You can leave this with us. We'll keep you informed and get back to you by ${D} at the latest.`,
    `We'll keep you informed of any developments and get back to you by ${D}, even if we haven't received a response by then.`,
    `We'll be in touch as soon as we receive any news, or by ${D} at the latest.`,
    `There's nothing you need to do at this stage. We'll be in touch as soon as everything is ready, or by ${D} at the latest.`,
    `We'll be in touch by ${D} at the latest.`,
    // And what staff write.
    `We'll write to you again by ${D}.`,
    `We’ll get back to you by ${D}.`,
    `I will let you know by ${D}.`,
    `We'll contact the office and\nget back to you by ${D}.`,
    `Your next update will arrive by ${D}.`,
    `Please reply by 2 January 2027 and we'll get back to you by ${D}.`,
    `Our next follow-up is scheduled for 5 January 2027. You'll hear from us again by ${D}.`,
    `We'll contact the office again by 5 January 2027. We'll be in touch by ${D}.`,
    `We posted it on 3 November 2026 and called on 27 December 2026. You'll hear from us by ${D}.`,
    `Please upload your passport to your account by 2 January 2027. You'll hear from us by ${D}.`,
  ])('ours: %s', (body) => {
    expect(promisedDates(body)).toEqual(['2027-01-08']);
    expect(admin.promisedDates(body)).toEqual(['2027-01-08']);
    expect(admin.putPromise(body, '2027-01-09')).toBe(
      body.replace(D, '9 January 2027')
    );
    expect(promiseOfText({ ...base, body, current: null })).toEqual({
      date: '2027-01-08',
      problem: null,
    });
  });

  const message = { ...base, today: '2026-12-31', acknowledgement: true };
  it.each([
    'Please get in touch with your former employer by 2 January 2027.',
    'Please get in touch with us by 2 January 2027.',
    'Please upload your passport to your account by 2 January 2027.',
    'You need to get in touch with the bank by 2 January 2027.',
    'We have been in touch with the pension office on 27 December 2026.',
    'We have been in touch with the office on 27 December.',
    'We were in touch by 27 December 2026.',
    'Your application was posted on 3 November 2026.',
    'The office will get back to us by 5 January 2027.',
    'The office expects to decide by 5 January 2027.',
    "We'll get in touch with the office again by 5 January 2027.",
    "We'll call the pension office again by 5 January 2027.",
    "We'll keep you informed; please send the form by 2 January 2027.",
    "We'll let you know about the call on 27 December 2026.",
    "We'll get back to you about your letter of 2 January 2027.",
  ])('not ours: %s', (body) => {
    expect(promiseOfText({ ...message, body })).toEqual({
      date: null,
      problem: null,
    });
    expect(admin.putPromise(body, '2027-01-09')).toBe(body);
  });

  it.each([
    "We'll send you news by 11 January 2027.",
    "We'll have an answer by 11 January 2027.",
    'Expect news from us by 11 January 2027.',
    "We'll get back to you by 11 January.",
    "We'll get back to you on 11 January 2027.",
    "We'll get back to you by January 11, 2027.",
    "We'll get back to you by 11.1.2027.",
    "We'll get back to you by 31 February 2027.",
    "We'll get back to you by Friday.",
    "You'll hear from us within ten days.",
    "We'll be in touch next week.",
    "We'll get back to you once you have sent the form by 2 January 2027.",
    "We'll ask the office to write to you by 5 January 2027.",
  ])('refused, with the sentence: %s', (body) => {
    const res = promiseOfText({ ...message, body: `Hi Ana,\n\n${body}` });
    expect(res.date).toBeNull();
    expect(res.problem).toContain(body);
    expect(res.problem).toContain('hear from us again by 8 January 2027');
    expect(admin.messagePromiseHint(body, null)).toContain('No clear date');
  });

  it('a weekday goes with its date', () => {
    const body = "We'll get back to you by Friday, 8 January 2027.";
    expect(promisedDates(body)).toEqual(['2027-01-08']);
    expect(admin.putPromise(body, '2027-01-11')).toBe(
      "We'll get back to you by 11 January 2027."
    );
  });

  it('a receipt keeps the date the client has', () => {
    const receipt = {
      ...base,
      current: '2027-01-14',
      acknowledgement: true,
      receipt: true,
    };
    const old = promiseOfText({ ...receipt, body: text('7 January 2027') });
    expect(old.date).toBeNull();
    expect(old.problem).toContain('14 January 2027');
    expect(
      promiseOfText({ ...receipt, body: text('14 January 2027') })
    ).toEqual({ date: '2027-01-14', problem: null });
  });
});
