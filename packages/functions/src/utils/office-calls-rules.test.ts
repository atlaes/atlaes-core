/** apps/admin/lib/office-calls-rules.ts: the call screen. */
import { describe, expect, it } from 'vitest';
import {
  elapsedText,
  emptyForm,
  groupByOffice,
  inRange,
  missing,
  nextAtOffice,
  nextDateOf,
  openCallNote,
  clientUpdateOf,
  suggestClientUpdate,
  toInput,
} from '../../../../apps/admin/lib/office-calls-rules';

const today = '2027-01-05';
const item = (key: string, over: object = {}) => ({
  key,
  claimId: `claim-${key}`,
  office: 'DRV Nord',
  officeId: 'nord' as string | null,
  dueDate: today,
  time: null as string | null,
  urgent: false,
  overdue: false,
  hardDeadline: null,
  mine: true,
  owner: { id: 'me', name: 'Me' } as { id: string; name: string } | null,
  ...over,
});

describe('the list', () => {
  it('goes office by office, what stands out first', () => {
    const groups = groupByOffice(
      [
        item('a'),
        item('b', { office: 'DRV Bund', officeId: 'bund' }),
        item('c', { office: 'DRV Bund', officeId: 'bund', time: '10:00' }),
        // The same office, written differently.
        item('d', { office: 'Deutsche Rentenversicherung Nord' }),
        item('e', { office: null, officeId: null }),
      ],
      today
    );
    expect(groups.map((g) => g.items.map((i) => i.key))).toEqual([
      ['c', 'b'],
      ['a', 'd'],
      ['e'],
    ]);
  });

  it('shows an urgent call before its day, a planned one not', () => {
    const later = { dueDate: '2027-01-20' };
    expect(inRange(item('a', later), 'due', today)).toBe(false);
    expect(inRange(item('a', { ...later, urgent: true }), 'due', today)).toBe(
      true
    );
    expect(inRange(item('a', later), 'all', today)).toBe(true);
  });

  it('goes on with my or nobody’s next case at the same office', () => {
    const done = item('done');
    const others = { mine: false, owner: { id: 'x', name: 'X' } };
    const next = (...rows: ReturnType<typeof item>[]) =>
      nextAtOffice([done, ...rows], done, today)?.key ?? null;
    expect(next(item('bund', { officeId: 'bund' }), item('n'))).toBe('n');
    expect(next(item('theirs', others))).toBeNull();
    expect(next(item('free', { mine: false, owner: null }))).toBe('free');
    expect(next(item('same', { claimId: done.claimId }))).toBeNull();
  });
});

describe('the form', () => {
  const form = (over: object = {}) => ({
    ...emptyForm(today, 'action:1'),
    reached: 'yes' as const,
    outcome: ' Final processing ',
    ...over,
  });

  it('takes the suggested date until the person chooses one', () => {
    const suggestion = { dueDate: '2027-01-07' };
    expect(nextDateOf(form(), suggestion)).toBe('2027-01-07');
    expect(nextDateOf(form({ nextDate: '2027-01-12' }), suggestion)).toBe(
      '2027-01-12'
    );
    // Cleared on purpose: no follow-up.
    expect(nextDateOf(form({ nextDate: '' }), suggestion)).toBe('');
    expect(nextDateOf(form(), { dueDate: null })).toBe('');
  });

  it('says what is missing', () => {
    expect(missing(form(), '')).toBeNull();
    expect(missing(form({ reached: '' }), '')).toMatch(/reached/);
    expect(missing(form({ outcome: ' ' }), '')).toMatch(/what happened/);
    expect(missing(form({ reached: 'no' }), '')).toMatch(/next attempt/);
    expect(missing(form({ itemKey: 'decision:1' }), '')).toMatch(/decision/);
    expect(missing(form({ nextTime: '10:00' }), '')).toMatch(/date/);
    expect(missing(form({ clientTask: true }), '')).toMatch(/Client service/);
  });

  it('sends nothing about a person when nobody was reached', () => {
    const sent = toInput(
      form({
        reached: 'no',
        personReached: 'X',
        newOffice: 'Y',
        clientNote: 'Z',
        uncertain: true,
        correctsContactId: 'c1',
        contact: { name: 'N', directLine: '', extension: '' },
      }),
      '2027-01-07',
      'r1'
    );
    expect(sent).toMatchObject({
      requestId: 'r1',
      reached: false,
      personReached: null,
      newOffice: null,
      clientNote: null,
      uncertain: false,
      correctsContactId: null,
      outcome: 'Final processing',
      caseContact: null,
      clientTask: null,
      next: { dueDate: '2027-01-07', time: null, agreed: false },
    });
    expect(toInput(form(), '', 'r1').next).toBeNull();
  });
});

it('names the call that is open before another one is requested', () => {
  const d = (kind: 'office_call' | 'client_update', label: string) => ({
    kind,
    label,
    dueDate: '2027-01-07',
    owner: null,
  });
  const date = (v: string) => v;
  expect(openCallNote(undefined, date)).toBeNull();
  expect(openCallNote([d('client_update', 'News')], date)).toBeNull();
  expect(
    openCallNote([d('office_call', 'Ask'), d('office_call', 'B')], date)
  ).toBe(
    'A call is open on this case already: Ask, 2027-01-07, nobody assigned (and 1 more). Create another one only if it is about something else.'
  );
});

it('names the share as time passed', () => {
  expect(
    elapsedText({
      postedOn: '2026-08-31',
      sixMonthsOn: '2027-02-28',
      months: 7,
      percent: 117,
    })
  ).toBe('117 % of the six months has passed (7 full months since posting)');
});

describe('what the client is told', () => {
  const f = (over: object = {}) => ({
    ...emptyForm(today, 'action:1'),
    reached: 'yes' as const,
    ...over,
  });
  const before = [{ reached: true }];
  it.each([
    ['nobody reached', { reached: 'no' }, before, 'none'],
    ['the first answer', {}, [{ reached: false }], 'now'],
    ['a correction', { correctsContactId: 'c1' }, before, 'now'],
    ['another office', { newOffice: 'DRV Bund' }, before, 'now'],
    ['an estimate', { uncertain: true }, before, 'now'],
    ['still processing', {}, before, 'next'],
  ])('suggests for %s', (_name, over, history, choice) => {
    expect(suggestClientUpdate(f(over), history).choice).toBe(choice);
  });

  it('the person can choose otherwise, but not for a failed call', () => {
    const data = { clientUpdates: true, history: before };
    expect(clientUpdateOf(f({ clientUpdate: 'none' }), data)).toBe('none');
    expect(
      clientUpdateOf(f({ reached: 'no', clientUpdate: 'now' }), data)
    ).toBe('none');
    // Another service, or a stopped case: nothing to choose.
    expect(clientUpdateOf(f(), { ...data, clientUpdates: false })).toBeNull();
  });
});
