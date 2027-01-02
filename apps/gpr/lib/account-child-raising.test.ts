import { describe, expect, it } from 'vitest';
import { taskButton } from '@/components/account/HomePanel';
import type { AccountOpenTask } from './account-api';
import {
  childRaisingHref,
  draftOf,
  nextStep,
  noToTheRest,
  offersNo,
  readyToConfirm,
  shownDate,
  stepsOf,
  storedDate,
  toSave,
  visibleQuestions,
  type ChildRaising,
  type ChildRaisingSection,
  type Question,
} from './account-child-raising';

const section = (
  id: string,
  over: Partial<ChildRaisingSection> = {}
): ChildRaisingSection => ({
  id,
  childKey: id.split(':')[1] ?? null,
  title: 'Title',
  intro: null,
  usuallyNo: false,
  fields: [],
  values: {},
  problems: [],
  returned: [],
  ...over,
});
const missing = [{ field: 'x', message: 'Please answer this question.' }];
const q = (over: Partial<ChildRaising> = {}): ChildRaising => ({
  requestId: 'r',
  state: 'open',
  message: '',
  dueDate: null,
  revision: 1,
  done: 0,
  total: 1,
  complete: true,
  children: [{ key: 'a', name: 'Kim', done: 0, total: 2 }],
  sections: [
    section('applicant'),
    section('child:a', { title: 'The child' }),
    section('care', { problems: missing }),
  ],
  evidence: [
    {
      key: 'a:birth_certificate',
      childKey: 'a',
      kind: 'birth_certificate',
      label: 'Birth certificate',
      file: null,
      note: null,
      returned: [],
    },
  ],
  known: [],
  forms: [
    {
      id: 'f1',
      title: 'V0800 form',
      confirmed: false,
      summary: [],
      url: null,
      parentRequestId: null,
    },
  ],
  signs: false,
  confirmationText: '',
  button: '',
  ...over,
});

describe('the steps', () => {
  it('ask for the children after the client, and certificates with the child', () => {
    expect(stepsOf(q()).map((s) => s.id)).toEqual([
      'applicant',
      'children',
      'child:a',
      'evidence:a:birth_certificate',
      'care',
      'confirm',
    ]);
    expect(stepsOf(q())[2].title).toBe('Kim: The child');
  });

  it('go on where something is missing, also further up', () => {
    expect(nextStep(q(), null)).toBe('evidence:a:birth_certificate');
    expect(nextStep(q(), 'evidence:a:birth_certificate')).toBe('care');
    expect(nextStep(q(), 'care')).toBe('evidence:a:birth_certificate');
    const all = q({ sections: [section('applicant')], evidence: [] });
    expect(nextStep(all, 'applicant')).toBe('confirm');
  });
});

describe('dates', () => {
  it('as exactly as the client knows them', () => {
    expect(storedDate('3.5.2010')).toBe('2010-05-03');
    expect(storedDate(' 05.2010 ')).toBe('2010-05');
    expect(storedDate('2010')).toBe('2010');
    expect(storedDate('')).toBe('');
    expect(storedDate('unknown')).toBe('unknown');
    for (const wrong of ['31.02.2010', '13.2010', 'May 2010', '10'])
      expect(storedDate(wrong), wrong).toBeNull();
    for (const v of ['2010-05-03', '2010-05', '2010'])
      expect(storedDate(shownDate(v))).toBe(v);
  });

  it('are changed in lists too, and named when they cannot be read', () => {
    const fields: Question[] = [
      { key: 'born', label: '', type: 'date' },
      {
        key: 'periods',
        label: '',
        type: 'list',
        fields: [
          { key: 'from', label: '', type: 'date' },
          { key: 'place', label: '', type: 'text' },
        ],
      },
    ];
    const values = {
      born: '2010-05',
      periods: [{ from: '2011-01-02', place: '1-2' }],
    };
    const draft = draftOf(section('s', { fields, values }));
    expect(draft).toEqual({
      born: '05.2010',
      periods: [{ from: '02.01.2011', place: '1-2' }],
    });
    expect(toSave(fields, draft)).toEqual({ values, wrong: [] });
    expect(
      toSave(fields, { born: 'x', periods: [{ from: 'y', place: '' }] }).wrong
    ).toEqual(['born', 'periods.0.from']);
  });
});

it('asks a question only when it applies', () => {
  const fields: Question[] = [
    { key: 'sign', label: '', type: 'choice' },
    {
      key: 'why',
      label: '',
      type: 'long',
      when: [{ field: 'sign', is: ['no'] }],
    },
  ];
  expect(visibleQuestions(fields, {})).toHaveLength(1);
  expect(visibleQuestions(fields, { sign: 'no' })).toHaveLength(2);
});

describe('"no" to all open questions', () => {
  const ask = (key: string, over: Partial<Question> = {}): Question => ({
    key,
    label: '',
    type: 'choice',
    options: ['yes', 'no', 'unknown'].map((value) => ({ value, label: '' })),
    ...over,
  });
  const fields = [
    ask('a'),
    ask('b'),
    ask('c'),
    ask('hidden', { when: [{ field: 'a', is: ['yes'] }] }),
    ask('kind', { options: [{ value: 'x', label: '' }] }),
  ];

  it('leaves what was answered, and what is not asked', () => {
    const values = { b: 'unknown', c: 'yes', periods: [{ from: '2010' }] };
    expect(noToTheRest(fields, values)).toEqual({ ...values, a: 'no' });
  });

  it('is offered only where "no" is usual and more than one is open', () => {
    const s = { usuallyNo: true, fields };
    expect(offersNo(s, {})).toBe(true);
    expect(offersNo(s, { a: 'no', b: 'no' })).toBe(false);
    expect(offersNo({ ...s, usuallyNo: false }, {})).toBe(false);
  });
});

it('needs a tick for every form that is not confirmed yet', () => {
  expect(readyToConfirm(q(), [])).toBe(false);
  expect(readyToConfirm(q(), ['f1'])).toBe(true);
  expect(readyToConfirm(q({ complete: false }), ['f1'])).toBe(false);
  // A form to sign has to be there to be read.
  expect(readyToConfirm(q({ signs: true }), ['f1'])).toBe(false);
  const [form] = q().forms;
  expect(readyToConfirm(q({ forms: [{ ...form, confirmed: true }] }), [])).toBe(
    true
  );
});

it('the task of the overview leads to the questions', () => {
  const task = {
    id: 'r 1',
    button: 'questions',
    accepts: 'children',
  } as unknown as AccountOpenTask;
  expect(taskButton(task)).toEqual({
    href: childRaisingHref('r 1'),
    label: 'Answer the questions',
  });
  // Those about the insurance record have their own page.
  expect(taskButton({ ...task, accepts: 'questions' })?.href).toBe(
    '/account/clarification/r%201'
  );
});
