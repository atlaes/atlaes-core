// Which step of "this payment belongs to another case" the payout shows.
// Plain functions, tested from the backend suite; the server checks again.

export interface AssignmentView {
  stopped: {
    at: string;
    kind: 'wrong_case' | 'old_process';
    reason: string | null;
    uncertain: boolean;
  } | null;
  started: string[];
  clientTold: boolean;
  problem: { code: string; text: string } | null;
  /** A returned payment is open; `problem`: why it is not all back yet. */
  moneyBack: {
    problem: string | null;
    /** The fee that was already transferred, else null. */
    fee: string | null;
  } | null;
  confirmNothingSent: boolean;
  correction: { at: string; by: string | null; reason: string } | null;
}

/**
 * `stop`: nothing stopped yet. `decide`: stopped, a manager takes it back or
 * lets it go on. `blocked`: stopped, and something has to happen before it
 * can be taken back. `old_process`: decided under Funds received.
 * `corrected`: taken back. `none`: cancelled some other way.
 */
export type AssignmentStep =
  | 'stop'
  | 'decide'
  | 'blocked'
  | 'old_process'
  | 'corrected'
  | 'none';

export function assignmentStep(v: AssignmentView): AssignmentStep {
  if (v.correction) return 'corrected';
  if (v.problem?.code === 'already_undone') return 'none';
  if (!v.stopped) return 'stop';
  if (v.stopped.kind === 'old_process') return 'old_process';
  return v.problem ? 'blocked' : 'decide';
}

/** What is still missing before "The money is back" can be saved. */
export function moneyBackMissing(f: {
  reason: string;
  nothingSent: boolean;
}): string | null {
  if (f.reason.trim().length < 5) return 'Enter the reason.';
  if (!f.nothingSent) return 'Confirm that nothing else was sent.';
  return null;
}

/** What is still missing before the assignment can be taken back. */
export function undoMissing(
  v: AssignmentView,
  f: { reason: string; evidence: string; nothingSent: boolean }
): string | null {
  if (f.reason.trim().length < 5) return 'Enter the reason.';
  if (f.evidence.trim().length < 5)
    return 'Enter what shows that the payment belongs elsewhere.';
  if (v.confirmNothingSent && !f.nothingSent)
    return 'Confirm that nothing was sent.';
  return null;
}
