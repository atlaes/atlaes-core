// Completing a payout task. Plain functions, tested from the backend suite;
// the server checks again.

export interface CompletableTask {
  /** The task settles money: only with this right, and with a note. */
  managerCapability?: string | null;
}

export const taskNoteHint = (t: CompletableTask): string =>
  t.managerCapability ? 'How it was settled (required)' : 'Note (optional)';

export const mayComplete = (t: CompletableTask, note: string): boolean =>
  !t.managerCapability || note.trim().length > 0;
