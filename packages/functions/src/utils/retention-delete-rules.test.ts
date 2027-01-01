import { describe, expect, it } from 'vitest';
import * as screen from '../../../../apps/admin/lib/privacy-deletion-rules';
import { RETENTION_CLASS_KEYS } from './privacy-periods';
import {
  DELETE_ORDER,
  DELETE_PHRASE,
  DELETION_REASONS,
  TURN_ON_PHRASES,
  deletionProblems,
  takesKeptRecords,
} from './retention-delete-rules';
import type { Candidate, Periods } from './retention-rules';

const periods = (over: Partial<Periods> = {}) =>
  ({
    ...Object.fromEntries(
      RETENTION_CLASS_KEYS.map((k) => [
        k,
        { amount: 1, unit: 'years', confirmed: true },
      ])
    ),
    ...over,
  }) as Periods;
const records = (table: string, ...ids: string[]) => ({ table, ids });
const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  class: 'contract_case',
  subjectType: 'claim',
  subjectId: 'c1',
  clockBasis: 'closure_recorded',
  clockOn: '2020-01-01',
  records: [records('shared.documents', 'd1')],
  exclusions: [],
  ...over,
});
const item = {
  key: 'contract_case:claim:c1',
  class: 'contract_case' as const,
  records: [records('shared.documents', 'd1')],
};
const year = { amount: 1, unit: 'years' };
const check = (
  candidates: Candidate[],
  p = periods(),
  approved: typeof year | undefined = year
) => deletionProblems(item, approved, p, candidates, '2027-01-01');

describe('right before the deletion', () => {
  it('passes only what is due, free and as approved', () => {
    expect(check([candidate()])).toEqual([]);
    expect(check([])).toEqual(['no_longer_due']);
    expect(check([candidate({ exclusions: ['hold_tax'] })])).toEqual([
      'hold_tax',
    ]);
    expect(check([candidate({ clockOn: '2026-12-01' })])).toEqual([
      'no_longer_due',
    ]);
    expect(
      check([candidate({ records: [records('shared.documents', 'd2')] })])
    ).toEqual(['records_changed']);
  });

  it('a period has to be confirmed, and the one that was approved', () => {
    const open = { amount: 1, unit: 'years', confirmed: false } as const;
    expect(check([candidate()], periods({ contract_case: open }))).toEqual([
      'period_not_confirmed',
    ]);
    expect(check([candidate()], periods(), { ...year, amount: 2 })).toEqual([
      'period_changed',
    ]);
    expect(
      deletionProblems(item, undefined, periods(), [candidate()], '2027-01-01')
    ).toEqual(['period_changed']);
  });

  it('another class without a confirmed period protects a shared file', () => {
    const letter = candidate({ class: 'contract_correspondence' });
    const open = { amount: 1, unit: 'years', confirmed: false } as const;
    expect(
      check([candidate(), letter], periods({ contract_correspondence: open }))
    ).toEqual(['no_longer_due']);
  });
});

it('nothing goes along that has its own period or was not approved', () => {
  const rows = (...keys: [string, string][]) =>
    new Map(keys.map(([t, id]) => [t, new Set([id])]));
  const listed = [candidate()];
  const own = [records('claims.claims', 'c1')];
  const claim: [string, string] = ['claims.claims', 'c1'];
  expect(takesKeptRecords(rows(claim), own, listed)).toBe(false);
  expect(
    takesKeptRecords(rows(claim, ['claims.intake_checks', 'x']), own, listed)
  ).toBe(false);
  expect(
    takesKeptRecords(rows(claim, ['shared.documents', 'd1']), own, listed)
  ).toBe(true);
  for (const table of ['claims.claims', 'shared.users'])
    expect(takesKeptRecords(rows([table, 'c2']), own, listed)).toBe(true);
});

it('a record of a payment never goes along unnoticed', () => {
  const rows = new Map([['claims.payout_new', new Set(['p1'])]]);
  const money = new Set(['claims.payout_new']);
  expect(takesKeptRecords(rows, [], [], money)).toBe(true);
  const own = [records('claims.payout_new', 'p1')];
  expect(takesKeptRecords(rows, own, [], money)).toBe(false);
});

it('every class has its place in the order', () => {
  expect([...DELETE_ORDER].sort()).toEqual([...RETENTION_CLASS_KEYS].sort());
});

describe('the screen', () => {
  it('uses the words of the server', () => {
    expect(screen.DELETION_REASONS).toEqual(DELETION_REASONS);
    expect(screen.DELETE_PHRASE).toBe(DELETE_PHRASE);
    expect(screen.TURN_ON_PHRASES).toEqual(TURN_ON_PHRASES);
  });

  it('says why nothing can be deleted, and what happened', () => {
    const d = { approved: 3, deleted: 1, partly: 0 };
    expect(screen.deletionBlock(false, d)).toMatch('turned off');
    expect(screen.deletionBlock(true, d)).toBeNull();
    expect(
      screen.deletionBlock(true, { approved: 1, deleted: 1, partly: 0 })
    ).toMatch('Every approved item of this run is deleted');
    expect(
      screen.deletionBlock(true, { approved: 2, deleted: 1, partly: 1 })
    ).toMatch('Something was kept');
    expect(
      screen.deletionSummary({
        approved: 2,
        deleted: 1,
        partly: 1,
        skipped: 0,
        failed: 0,
        filesWaiting: 0,
        open: 0,
        log: [],
      })
    ).toBe('1 of 2 approved items deleted, 1 partly deleted');
    expect(
      screen.deletionSummary({
        ...d,
        skipped: 1,
        failed: 1,
        filesWaiting: 2,
        open: 0,
        log: [],
      })
    ).toBe(
      '1 of 3 approved items deleted, 1 skipped, 1 failed, 2 files still to be deleted'
    );
    const log = { counts: { a: 1, b: 2 }, files: 1, reasons: [] };
    expect(screen.logText({ ...log, result: 'deleted' } as any)).toBe(
      '3 records, 1 file'
    );
    expect(
      screen.logText({
        ...log,
        result: 'skipped',
        reasons: ['hold_tax'],
      } as any)
    ).toBe('Hold: tax');
    expect(
      screen.logText({
        ...log,
        result: 'deleted',
        reasons: ['shared_kept'],
        notice: { how: 'sent', toldOn: '2027-01-01', deleteOn: '2027-01-31' },
      } as any)
    ).toBe(
      '3 records, 1 file; What another claim still uses was kept; Client told on 2027-01-01, for 2027-01-31'
    );
    const partly = (claims: string[], counts: object) =>
      ({
        result: 'partly',
        reasons: [],
        kept: { records: 1, claims },
        counts,
        files: 0,
      }) as any;
    const claim = '12345678-0000-4000-8000-000000000000';
    expect(screen.logText(partly([claim], { a: 1 }))).toBe(
      'Kept: 1 record, still used by claim 12345678; Deleted: 1 record, 0 files'
    );
    expect(screen.resultText(partly([claim], { a: 1 }))).toBe('Partly deleted');
    // Nothing of it is gone: the word "deleted" does not appear as a result.
    expect(screen.resultText(partly([], {}))).toBe('Kept');
    expect(screen.logText(partly([], {}))).toBe(
      'Kept: 1 record, not approved or confirmed for deletion; no claim uses it any more'
    );
    expect(screen.filesWaitingText(0)).toBeNull();
    expect(screen.filesWaitingText(2)).toMatch('2 stored files');
  });

  it('names the state of a notice', () => {
    const text = (n: object) => screen.noticeText(n as any, (d) => d ?? '');
    expect(text({ state: 'sent', deleteOn: '2027-01-31' }).text).toBe(
      'Sent, deletion from 2027-01-31'
    );
    expect(text({ state: 'problem', problem: 'returned' })).toEqual({
      tone: 'bad',
      text: 'The e-mail came back',
    });
  });
});
