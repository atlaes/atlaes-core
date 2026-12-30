/** Rules of the DRV letters page; apps/admin has no test runner. */
import { describe, expect, it } from 'vitest';
import {
  LETTER_TABS,
  letterActions,
  outsideInput,
  pageLabel,
  parseTab,
} from '../../../../apps/admin/lib/letter-queue-rules';

const letter = (over: object = {}) =>
  ({
    status: 'matched',
    channel: 'client_letter',
    nextStepStatus: 'pending',
    case: {},
    outside: null,
    ...over,
  }) as any;
const can = (over: object = {}) =>
  Object.entries(letterActions(letter(over)))
    .filter(([, yes]) => yes)
    .map(([key]) => key);

describe('DRV letters page', () => {
  it('has the three tabs of the handover and opens on all pending', () => {
    expect(LETTER_TABS.map((t) => t.label)).toEqual([
      'Needs matching',
      'To review',
      'Handled',
    ]);
    expect(parseTab(null)).toBe('pending');
    expect(parseTab('handled')).toBe('handled');
    expect(parseTab('nonsense')).toBe('pending');
  });

  it('offers what fits the state of the letter', () => {
    expect(
      can({ status: 'needs_review', case: null, nextStepStatus: null })
    ).toEqual(['match', 'readAgain', 'dismiss', 'handOver']);
    expect(can()).toEqual(['match', 'nextStep', 'handOver']);
    expect(can({ nextStepStatus: 'done' })).toEqual([]);
    expect(can({ status: 'dismissed', nextStepStatus: null })).toEqual([]);
    expect(can({ channel: 'client_decision' })).toEqual(['verifyOnClaim']);
    expect(
      can({ status: 'outside', outside: { acknowledgedAt: null } })
    ).toEqual(['acknowledge', 'takeBack']);
    expect(
      can({
        status: 'outside',
        nextStepStatus: 'done',
        outside: { acknowledgedAt: 'x' },
      })
    ).toEqual(['takeBack']);
  });

  it('names the page only when there is more than one', () => {
    expect(pageLabel(1, 25, 25)).toBeNull();
    expect(pageLabel(2, 25, 61)).toBe('26–50 of 61');
    expect(pageLabel(3, 25, 61)).toBe('51–61 of 61');
  });

  it('wants all four details, or a reason instead of the deadline', () => {
    const form = {
      externalReference: ' X-1 ',
      responsiblePerson: 'Someone',
      deadline: '2026-01-31',
      noDeadline: false,
      noDeadlineReason: '',
      handoffNote: 'Scan sent',
    };
    // Also a day that has passed.
    expect(outsideInput(form)).toMatchObject({
      externalReference: 'X-1',
      deadline: '2026-01-31',
    });
    for (const key of ['externalReference', 'responsiblePerson', 'handoffNote'])
      expect(outsideInput({ ...form, [key]: ' ' })).toBeNull();
    expect(outsideInput({ ...form, deadline: '' })).toBeNull();
    const none = { ...form, noDeadline: true };
    expect(outsideInput(none)).toBeNull();
    expect(outsideInput({ ...none, noDeadlineReason: 'Info' })).toMatchObject({
      deadline: null,
      noDeadlineReason: 'Info',
    });
  });
});
