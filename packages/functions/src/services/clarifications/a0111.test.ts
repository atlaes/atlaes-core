import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { testA0111 } from '../../test/a0111-template';
import {
  a0111Values,
  contentKeyOf,
  fillA0111,
  parentingToReview,
  QUESTION_KEYS,
  questionsProblem,
  templateProblems,
  type A0111Answers,
} from './a0111';
import { A0111_TEMPLATE } from './a0111-template';
import type { Activity } from './rules';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const answers = (over: A0111Answers = {}): A0111Answers => ({
  ...Object.fromEntries(
    QUESTION_KEYS.map((k) => [k, { answer: 'no', details: null }])
  ),
  ...over,
});
const activity = (from: string): Activity => ({
  id: from,
  kind: 'unemployment',
  from,
  to: null,
  approximate: false,
  country: 'DE',
  institution: null,
  address: null,
  notes: null,
});
const valuesOf = (a: A0111Answers, activities: Activity[] = []) =>
  a0111Values({
    person: { vsnr: '11010190Q501', lastName: 'Test' },
    answers: a,
    record: [{ from: '2016-01-01', to: '2016-12-31' }],
    activities,
  });

describe('the form A0111', () => {
  it('never turns an unknown answer into a no', () => {
    const unknown = answers({
      priorRefund: { answer: 'unknown', details: null },
    });
    const values = valuesOf(unknown);
    expect(values.answers.priorRefund).toBeUndefined();
    expect(values.answers.education).toBe('no');
    expect(questionsProblem({})).toContain('I don');
    expect(questionsProblem(unknown)).toBe(null);
  });

  it('marks a parenting answer for staff', () => {
    expect(parentingToReview(answers())).toBe(false);
    expect(
      parentingToReview(answers({ parenting: { answer: 'yes', details: 'x' } }))
    ).toBe(true);
  });

  it('is another version when an answer changes', () => {
    const one = valuesOf(answers());
    expect(contentKeyOf('1', one)).toBe(contentKeyOf('1', valuesOf(answers())));
    expect(contentKeyOf('2', one)).not.toBe(contentKeyOf('1', one));
    const other = answers({ education: { answer: 'yes', details: null } });
    expect(contentKeyOf('1', valuesOf(other))).not.toBe(contentKeyOf('1', one));
  });

  it('is filled, signed, and continued on a sheet for more periods', async () => {
    const template = await testA0111(2);
    expect(await templateProblems(template)).toEqual([]);
    const values = valuesOf(
      answers(),
      ['2010', '2011', '2012', '2013'].map(activity)
    );
    const shown = await fillA0111(template, values, null);
    const signed = await fillA0111(template, values, {
      png: PNG,
      on: '2026-12-30',
    });
    // The form and one sheet; the signed one has the picture too.
    expect((await PDFDocument.load(shown)).getPageCount()).toBe(2);
    expect((await PDFDocument.load(signed)).getPageCount()).toBe(2);
    expect(signed.length).toBeGreaterThan(shown.length);
  });

  it('refuses a template whose names do not fit', async () => {
    const template = await testA0111();
    template.fields.text.lastName = 'Not there';
    expect(await templateProblems(template)).toEqual([
      'Field "Not there" is missing',
    ]);
    await expect(fillA0111(template, valuesOf({}), null)).rejects.toThrow(
      'does not fit'
    );
  });

  it('the template in the repository', async () => {
    // Without the official PDF there is no made-up one.
    if (!A0111_TEMPLATE) expect(A0111_TEMPLATE).toBe(null);
    else expect(await templateProblems(A0111_TEMPLATE)).toEqual([]);
  });
});
