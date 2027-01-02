/** What the staff card of the V0800 questionnaire says (apps/admin). */
import { describe, expect, it } from 'vitest';
import {
  changeLine,
  choicesOf,
  childRaisingLink,
  datesReadable,
  formVersionLine,
  historyLine,
  mailOf,
  parentLine,
  questionLabel,
  questionnaireStatus,
  returnChoices,
  returnItem,
  visibleQuestions,
} from '../../../../apps/admin/lib/child-raising-rules';
import { claimTabOf } from '../../../../apps/admin/lib/claim-tabs';

const date = (iso: string) => iso.slice(0, 10);

it('a letter leads to the card on its tab', () => {
  const url = new URL(childRaisingLink('c1', 'l1'), 'https://admin.example');
  expect(url.searchParams.get('childRaisingLetter')).toBe('l1');
  expect(claimTabOf(url.hash.slice(1), null)).toBe('documents');
});

it('a question carries its number on the official form', () => {
  expect(questionLabel({ nr: '6.2.1', label: 'Employer?' })).toBe(
    '6.2.1 Employer?'
  );
  expect(questionLabel({ label: 'Date of birth' })).toBe('Date of birth');
});

it('a stored earlier answer is shown, and not offered otherwise', () => {
  const f = {
    options: [{ value: 'mostly', label: 'Most' }],
    was: [{ value: 'yes', label: 'At some time' }],
  };
  expect(choicesOf(f, '').map((o) => o.value)).toEqual(['mostly']);
  expect(choicesOf(f, 'yes').map((o) => o.label)).toEqual([
    'Most',
    'At some time (earlier answer, ask again)',
  ]);
});

it('says whose turn it is', () => {
  const q = (
    state: string,
    status = 'confirmed',
    accepted: object | null = null
  ) =>
    questionnaireStatus({
      state,
      done: 2,
      total: 9,
      accepted,
      forms: [{ status }],
    } as never).text;
  expect(q('open')).toBe('With the client: 2 of 9 parts done');
  expect(q('received')).toContain('Please check');
  expect(q('received', 'changed')).toContain('Send it back');
  expect(q('accepted', 'confirmed', { version: 3, current: true })).toBe(
    'Accepted (version 3). Ready to be forwarded.'
  );
  expect(
    q('accepted', 'confirmed', { version: null, current: false })
  ).toContain('cannot be forwarded');
});

describe('the other parent', () => {
  const line = (parent: string, r: object | null = null) =>
    parentLine({ parent, parentRequest: r } as never);
  it('is named with the reason the client gave', () => {
    expect(line('none')).toBeNull();
    expect(line('signs')).toContain('by hand');
    expect(line('reason')).toContain('reason');
    expect(line('signs', { state: 'open', answers: [] })).toContain('still');
    expect(line('signs', { state: 'received', answers: ['No contact'] })).toBe(
      'Other parent: No contact'
    );
  });
});

it('names version, edition and dates of a form', () => {
  const v = {
    id: 'v',
    version: 2,
    state: 'superseded' as const,
    edition: '45024',
    createdAt: '2027-01-01T10:00:00Z',
    authorisedAt: '2027-01-02T10:00:00Z',
    supersededAt: '2027-01-04T10:00:00Z',
    supersededReason: 'Corrected',
    signed: true,
    hasFile: true,
    notPlaced: [],
    forwardedOn: ['2027-01-03'],
  };
  expect(formVersionLine(v, date)).toBe(
    'Version 2 (edition 45024): signed 2027-01-02, replaced 2027-01-04 (Corrected), forwarded 2027-01-03'
  );
  expect(
    formVersionLine(
      {
        ...v,
        edition: null,
        signed: false,
        supersededAt: null,
        forwardedOn: [],
      },
      date
    )
  ).toBe('Version 2 (answers only, no PDF): confirmed 2027-01-02');
});

it('the history names who and how, with the note', () => {
  const h = { version: 1, by: null, at: '2027-01-02T10:00:00Z', changes: [] };
  expect(
    historyLine({ ...h, byClient: true, channel: 'account', note: null }, date)
  ).toBe('Version 1, 2027-01-02: Sent by the client in the account');
  expect(
    historyLine({ ...h, byClient: false, channel: 'phone', note: 'Call' }, date)
  ).toBe('Version 1, 2027-01-02: Corrected by ATLAES by phone. Call');
});

it('a change shows old and new', () => {
  const c = { section: 'The child (Kim)', label: 'First name(s)' };
  const line = changeLine({ ...c, from: 'Kim', to: null });
  expect(line).toContain('The child (Kim)');
  expect(line).toContain('First name(s)');
  expect(line).toContain('Kim');
  expect(changeLine({ ...c, from: 'Kim', to: 'Kai' })).toMatch(/Kim.*Kai/);
});

it('sends back a question, a part or a certificate', () => {
  const choices = returnChoices({
    children: [{ key: 'a', name: 'Kim', done: 0, total: 1 }],
    sections: [
      {
        id: 'child:a',
        title: '§ 2 The child (Kim)',
        fields: [{ key: 'birthDate', label: 'Date of birth', type: 'date' }],
        values: {},
        problems: [],
      },
    ],
    evidence: [
      {
        key: 'a:birth_certificate',
        childKey: 'a',
        kind: 'birth_certificate',
        label: 'Birth certificate',
        file: null,
        note: null,
      },
    ],
  });
  expect(choices.map((c) => returnItem(c.value, ' x '))).toEqual([
    { section: 'child:a', field: null, message: 'x' },
    { section: 'child:a', field: 'birthDate', message: 'x' },
    { section: 'evidence:a:birth_certificate', field: null, message: 'x' },
  ]);
  expect(choices[2].label).toBe('Birth certificate: Kim');
});

it('an e-mail needs subject and text, or neither', () => {
  expect(mailOf(' ', '')).toBeNull();
  expect(mailOf('Subject', '')).toBeUndefined();
  expect(mailOf('Subject ', 'Text')).toEqual({
    subject: 'Subject',
    body: 'Text',
  });
});

it('checks dates in lists, and asks only what applies', () => {
  const fields = [
    { key: 'any', label: '', type: 'choice' as const },
    {
      key: 'rows',
      label: '',
      type: 'list' as const,
      when: [{ field: 'any', is: ['yes'] }],
      fields: [{ key: 'from', label: '', type: 'date' as const }],
    },
  ];
  expect(visibleQuestions(fields, { any: 'no' })).toHaveLength(1);
  expect(datesReadable(fields, { rows: [{ from: '2010-05' }] })).toBe(true);
  expect(datesReadable(fields, { rows: [{ from: '05.2010' }] })).toBe(false);
});
