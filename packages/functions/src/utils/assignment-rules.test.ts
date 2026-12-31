import { describe, expect, it } from 'vitest';
import {
  assignmentStep,
  moneyBackMissing,
  undoMissing,
  type AssignmentView,
} from '../../../../apps/admin/lib/assignment-rules';

const view: AssignmentView = {
  stopped: null,
  started: [],
  clientTold: false,
  problem: null,
  moneyBack: null,
  confirmNothingSent: false,
  correction: null,
};
const stopped = {
  at: '2026-12-01T10:00:00Z',
  kind: 'wrong_case' as const,
  reason: 'Another name',
  uncertain: false,
};
const problem = { code: 'execution_begun', text: 'Money was sent.' };

describe('payment on the wrong case', () => {
  it('shows the step that is next', () => {
    expect(assignmentStep(view)).toBe('stop');
    // Also what was sent already can be stopped.
    expect(assignmentStep({ ...view, problem })).toBe('stop');
    expect(assignmentStep({ ...view, stopped })).toBe('decide');
    expect(assignmentStep({ ...view, stopped, problem })).toBe('blocked');
    expect(
      assignmentStep({ ...view, stopped: { ...stopped, kind: 'old_process' } })
    ).toBe('old_process');
    expect(
      assignmentStep({
        ...view,
        problem: { code: 'already_undone', text: '' },
      })
    ).toBe('none');
    expect(
      assignmentStep({
        ...view,
        problem: { code: 'already_undone', text: '' },
        correction: { at: stopped.at, by: null, reason: 'x' },
      })
    ).toBe('corrected');
  });

  it('asks for reason, evidence and the word that nothing was sent', () => {
    const f = {
      reason: 'Wrong name',
      evidence: 'DRV letter',
      nothingSent: false,
    };
    expect(undoMissing(view, { ...f, reason: ' ' })).toMatch(/reason/);
    expect(undoMissing(view, { ...f, evidence: '' })).toMatch(/shows/);
    expect(undoMissing(view, f)).toBeNull();
    const signed = { ...view, confirmNothingSent: true };
    expect(undoMissing(signed, f)).toMatch(/nothing was sent/);
    expect(undoMissing(signed, { ...f, nothingSent: true })).toBeNull();
  });

  it('asks for a reason and the same word when the money is back', () => {
    const f = { reason: 'Wrong name', nothingSent: true };
    expect(moneyBackMissing({ ...f, reason: ' no ' })).toMatch(/reason/);
    expect(moneyBackMissing({ ...f, nothingSent: false })).toMatch(/nothing/);
    expect(moneyBackMissing(f)).toBeNull();
  });
});
