/** The promised date in a text (launch task 71). Pure. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as admin from '../../../../../apps/admin/lib/promise-rules';
import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import { TEMPLATES } from './emails/templates';
import { promiseOfText, promisedDates, promiseVariable } from './promise';
import { datesAhead, datesIn } from './promise-text';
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
    expect(
      promiseOfText({
        ...base,
        body: text('15 January 2027'),
        promisedUpdateDate: '2027-01-15',
      })
    ).toEqual({ date: '2027-01-15', problem: null });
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
      'a second date',
      {
        body: `${text('9 January 2027')} You'll hear from me by 12 January 2027.`,
        promisedUpdateDate: '2027-01-09',
      },
      'names 12 January 2027',
    ],
    [
      'another date in the field',
      { body: text('9 January 2027'), promisedUpdateDate: '2027-01-10' },
      'does not name 10 January 2027',
    ],
    [
      'only in the field',
      { body: 'Hi', promisedUpdateDate: '2027-01-10' },
      'does not name 10 January 2027',
    ],
    [
      'only in the subject',
      {
        subject: 'Next update 10 January 2027',
        body: 'Hi',
        promisedUpdateDate: '2027-01-10',
      },
      'does not name 10 January 2027',
    ],
    [
      'in the past',
      { body: text('1 December 2026'), promisedUpdateDate: '2026-12-01' },
      'later day',
    ],
    [
      'too far away',
      { body: text('16 January 2027'), promisedUpdateDate: '2027-01-16' },
      'more than 28 days',
    ],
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

describe('every date ahead is the promise or ticked', () => {
  const message = { ...base, today: '2026-12-31', acknowledgement: true };
  const D = '11 January 2027';
  const texts = [
    `By ${D} you'll hear from us again.`,
    `On ${D} we'll send you an update.`,
    `Our team will be in touch by ${D}.`,
    `Next update: ${D}.`,
    `You can expect our next message by ${D}.`,
    `We'll transfer your refund by ${D}.`,
    `Please send the form by ${D}.`,
  ];
  it.each(texts)('whatever the words: %s', (body) => {
    const silent = promiseOfText({ ...message, body });
    expect(silent.date).toBeNull();
    expect(silent.problem).toContain(D);
    expect(silent.problem).toContain('"Next update promised by"');
    expect(silent.problem).toContain('This date is not our next update');
    // Not this date.
    expect(
      promiseOfText({ ...message, body, otherDates: ['2027-01-12'] }).problem
    ).toContain(D);
    expect(
      promiseOfText({ ...message, body, otherDates: ['2027-01-11'] })
    ).toEqual({ date: null, problem: null });
    expect(
      promiseOfText({ ...message, body, promisedUpdateDate: '2027-01-11' })
    ).toEqual({ date: '2027-01-11', problem: null });
  });

  it('names every open date, also from the subject', () => {
    const { problem } = promiseOfText({
      ...message,
      subject: 'Your call on 5 January 2027',
      body: 'We call on 6.1. and write by 11 January.',
      otherDates: ['2027-01-06'],
    });
    expect(problem).toContain('5 January 2027 and 11 January 2027');
    expect(problem).toContain('"11 January"');
    expect(problem).not.toContain('6 January');
  });

  it('past dates and today need nothing', () => {
    for (const body of [
      'We were in touch with the office on 27 December.',
      'Your application was posted on 3 November 2026.',
      'We called the office today, 31 December 2026.',
      "You'll hear from us as soon as there is news.",
      '1. May we ask for your passport?\n2. March is fine.',
      'You were born on 12.03.80. The number is 65 120380 T 001, page 24/7.',
    ])
      expect(promiseOfText({ ...message, body }), body).toEqual({
        date: null,
        problem: null,
      });
  });

  it.each([
    '11 January 2027',
    '11th January, 2027',
    'the 11th of January',
    '11 Jan',
    '11 Jan. 2027',
    "11 Jan '27",
    '11-Jan-2027',
    'Monday, 11 January',
    'January 11, 2027',
    'Jan. 11th',
    '11. Januar 2027',
    '2027-01-11',
    '11.01.2027',
    '11.1.27',
    '11.1.',
    '11/01/2027',
    '01/11/2027',
    '11/1',
    '11\nJanuary 2027',
  ])('reads %s', (written) => {
    const body = `We'll write by ${written}`;
    expect(datesIn(body, '2026-12-31').map((d) => d.isos)).toEqual([
      expect.arrayContaining(['2027-01-11']),
    ]);
    expect(
      promiseOfText({ ...message, body, promisedUpdateDate: '2027-01-11' })
        .problem
    ).toBeNull();
    expect(promiseOfText({ ...message, body }).problem).not.toBeNull();
  });

  it('reads both days of a span', () => {
    for (const body of [
      'between 8 and 11 January 2027',
      '8–11 January',
      'January 8 to 11, 2027',
    ])
      expect(datesAhead(body, '2026-12-31').map((d) => d.iso)).toEqual([
        '2027-01-08',
        '2027-01-11',
      ]);
  });

  it('a day that does not exist is refused', () => {
    expect(
      promiseOfText({ ...message, body: 'We write by 31 February 2027.' })
        .problem
    ).toContain('is not a day');
  });

  it('a closed or stopped case has no next update', () => {
    const ended = {
      ...message,
      active: false,
      ended: true,
      body: `You'll hear from us again by ${D}.`,
    };
    const refused = promiseOfText({
      ...ended,
      promisedUpdateDate: '2027-01-11',
    });
    expect(refused.date).toBeNull();
    expect(refused.problem).toContain('has no next update');
    expect(promiseOfText(ended).problem).toContain('has no next update');
    expect(promiseOfText({ ...ended, otherDates: ['2027-01-11'] })).toEqual({
      date: null,
      problem: null,
    });
  });
});

describe('the form beside the text', () => {
  const next = { current: '2027-01-07', ended: false };
  const today = '2026-12-31';
  const view = (body: string, form: admin.PromiseForm = admin.emptyPromise) =>
    admin.promiseView(form, { subject: 'Hello', body }, next, today);

  it('fills the field from the wording, and ticks the rest', () => {
    const body =
      "Please reply by 5 January 2027. You'll hear from us by 11 January 2027.";
    const first = view(body);
    expect(first.date).toBe('2027-01-11');
    expect(first.others).toMatchObject([
      { iso: '2027-01-05', ticked: false, likePromise: false },
    ]);
    // Nothing is ticked for the sender.
    expect(first.answer).toEqual({
      promisedUpdateDate: '2027-01-11',
      otherDates: [],
    });
    const form = admin.tickDate(admin.emptyPromise, '2027-01-05', true);
    const { answer } = view(body, form);
    expect(answer.otherDates).toEqual(['2027-01-05']);
    expect(
      promiseOfText({
        ...base,
        today,
        body,
        acknowledgement: true,
        ...answer,
      })
    ).toEqual({ date: '2027-01-11', problem: null });
    expect(
      view(body, admin.tickDate(form, '2027-01-05', false)).answer.otherDates
    ).toEqual([]);
  });

  it('leaves other words to the sender', () => {
    const body = "By 11 January 2027 you'll hear from us again.";
    expect(view(body)).toMatchObject({
      date: '',
      others: [{ iso: '2027-01-11' }],
    });
    const chosen = admin.choosePromise(admin.emptyPromise, body, '2027-01-11');
    expect(chosen.body).toBe(body);
    expect(view(body, chosen.form)).toMatchObject({
      date: '2027-01-11',
      others: [],
    });
    // Taken back.
    const cleared = admin.choosePromise(chosen.form, body, '');
    expect(view(body, cleared.form).date).toBe('');
  });

  it('a new date goes into the sentence that promises one', () => {
    const body = "You'll hear from us by 8 January 2027.";
    const moved = admin.choosePromise(admin.emptyPromise, body, '2027-01-12');
    expect(moved.body).toBe("You'll hear from us by 12 January 2027.");
    expect(view(moved.body, moved.form).date).toBe('2027-01-12');
    // Emptied on purpose: the date still needs its tick.
    const none = admin.choosePromise(admin.emptyPromise, body, '');
    expect(view(body, none.form)).toMatchObject({
      date: '',
      others: [{ iso: '2027-01-08', likePromise: true }],
    });
  });

  it('a closed case gets no date', () => {
    const closed = admin.promiseView(
      admin.emptyPromise,
      { subject: '', body: "You'll hear from us by 8 January 2027." },
      { current: null, ended: true },
      today
    );
    expect(closed).toMatchObject({ date: '', others: [{}] });
    expect(closed.hint).toContain('no next update');
  });
});

describe('which sentence reads like our promise', () => {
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
  });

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
    expect(promisedDates(body)).toEqual([]);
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
    "We'll get back to you by Friday.",
    "You'll hear from us within ten days.",
    "We'll be in touch next week.",
    "We'll get back to you once you have sent the form by 2 January 2027.",
    "We'll ask the office to write to you by 5 January 2027.",
  ])('not filled in, but pointed out: %s', (body) => {
    expect(promisedDates(body)).toEqual([]);
    expect(
      admin.promiseView(
        admin.emptyPromise,
        { subject: '', body },
        { current: null, ended: false },
        '2026-12-31'
      ).hint
    ).toContain('may promise our next update');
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
    const old = promiseOfText({
      ...receipt,
      body: text('7 January 2027'),
      promisedUpdateDate: '2027-01-07',
    });
    expect(old.date).toBeNull();
    expect(old.problem).toContain('14 January 2027');
    expect(
      promiseOfText({
        ...receipt,
        body: text('14 January 2027'),
        promisedUpdateDate: '2027-01-14',
      })
    ).toEqual({ date: '2027-01-14', problem: null });
  });
});
