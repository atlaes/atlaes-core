import { describe, expect, it } from 'vitest';
import {
  completesWithoutAnswer,
  completionDueOn,
  finalDispatchOn,
  type CompletionCase,
} from './completion';
import { payoutCompletionSettingSchema } from '../ops-settings';

// Dispatched on Wednesday 6 January 2027; the working days are
// 7, 8, 11–15, 18, 19 (day 9), 20 (day 10).
const none = new Set<string>();
const base: CompletionCase = {
  signed: true,
  completed: false,
  receiptStatus: null,
  dispatchedOn: '2027-01-06',
  expectedArrival: null,
  unresolved: false,
};
const at = (
  today: string,
  over: Partial<CompletionCase> = {},
  startsOn: string | null = '2027-01-01',
  closures = none
) => completesWithoutAnswer({ ...base, ...over }, today, startsOn, closures);

describe('completion without an answer (launch handover ch. 09)', () => {
  it('not on working day 9, on working day 10', () => {
    expect(at('2027-01-19')).toBe(false);
    expect(at('2027-01-20')).toBe(true);
    // A closed day moves it.
    expect(at('2027-01-20', {}, '2027-01-01', new Set(['2027-01-11']))).toBe(
      false
    );
  });

  it('waits until a later estimate has passed; an earlier one changes nothing', () => {
    expect(at('2027-01-25', { expectedArrival: '2027-01-25' })).toBe(false);
    expect(at('2027-01-26', { expectedArrival: '2027-01-25' })).toBe(true);
    expect(completionDueOn('2027-01-06', '2027-01-08', none)).toBe(
      '2027-01-20'
    );
  });

  it('never with an open issue, an answer or no dispatch date', () => {
    const late = '2027-03-01';
    expect(at(late, { unresolved: true })).toBe(false);
    expect(at(late, { receiptStatus: 'not_received' })).toBe(false);
    expect(at(late, { receiptStatus: 'confirmed' })).toBe(false);
    expect(at(late, { dispatchedOn: null })).toBe(false);
    expect(at(late, { signed: false })).toBe(false);
    expect(at(late, { completed: true })).toBe(false);
  });

  it('is off until a manager sets the start date, and skips older transfers', () => {
    expect(payoutCompletionSettingSchema.parse({}).startsOn).toBeNull();
    expect(at('2027-03-01', {}, null)).toBe(false);
    expect(at('2027-03-01', {}, '2027-01-07')).toBe(false);
    expect(at('2027-03-01', {}, '2027-01-06')).toBe(true);
  });

  it('funding SummitFX is not the dispatch', () => {
    const r = { route: 'B', onwardTransferDate: null };
    expect(finalDispatchOn(r, '2027-01-06')).toBeNull();
    expect(
      finalDispatchOn({ ...r, onwardTransferDate: '2027-01-08' }, '2027-01-06')
    ).toBe('2027-01-08');
    expect(finalDispatchOn({ ...r, route: 'A' }, null)).toBeNull();
  });
});
