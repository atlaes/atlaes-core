/** Admin screens of the identity step after the order (GPR). */

export type IdentityPhase = 'waiting' | 'questions' | 'review' | 'open';

export interface IdentityChanges {
  residence: boolean;
  citizenship: boolean;
  work: boolean;
  note?: string | null;
}

export const PHASE_LABELS: Record<IdentityPhase, string> = {
  waiting: 'Waiting for eligibility',
  questions: 'The client is asked whether anything has changed',
  review: 'The client reported a change: check it',
  open: 'Open: the client can have the certificate confirmed',
};

const CHANGE_LABELS: [keyof Omit<IdentityChanges, 'note'>, string][] = [
  ['residence', 'Moved to another address or country'],
  ['citizenship', 'Citizenship changed'],
  ['work', 'Started working in Germany or another country'],
];

export const changeList = (c: IdentityChanges): string[] =>
  CHANGE_LABELS.filter(([key]) => c[key]).map(([, label]) => label);

const HISTORY: Record<string, string> = {
  identity_change_reported:
    'The client reported a change before the certificate',
  identity_no_change: 'The client confirmed that nothing has changed',
  identity_link_resent: 'Link to the identity step e-mailed again',
  identity_change_checked: 'Reported change checked',
  identity_invitation_sent: 'Invitation to confirm the identity sent',
  identity_invitation_sent_again:
    'Invitation to confirm the identity sent again by staff',
};

/** Title in the claim's history; null for other entries. */
export function identityHistoryTitle(meta: {
  action?: unknown;
}): string | null {
  // The request itself; whether the e-mail went out has its own entry.
  if (meta.action === 'identity_link_requested')
    return 'The client asked for the link to the identity step';
  return typeof meta.action === 'string'
    ? (HISTORY[meta.action] ?? null)
    : null;
}

/** Whatever the filing date is by now: the staff task closes with it. */
export const needsCheck = (s: {
  changes: IdentityChanges | null;
  checkedAt: string | null;
}): boolean => !!s.changes && !s.checkedAt;

/** Under the earliest filing date: which e-mail the client still gets. */
export const FILE_FROM_MAIL = {
  confirm:
    'Once approved, the client gets an “anything changed?” e-mail two months before.',
  invitation:
    'The client is invited by e-mail when the identity step opens (see Identity step).',
  none: 'No further automatic e-mail goes to the client before this day.',
};

/** Backend services/identity-window/state.ts. */
export interface UninvitedOrders {
  open: number;
  waiting: number;
  sending: boolean;
}

const clients = (n: number) => `${n} ${n === 1 ? 'client' : 'clients'}`;

/** Null: nobody is left without an e-mail. */
export function uninvitedText(o: UninvitedOrders): string | null {
  const open = `${clients(o.open)} can confirm their identity and had no invitation`;
  if (o.sending)
    return o.open
      ? `${open}. The daily job sends it, except while the claim or contact is on hold or a privacy request stops it.`
      : null;
  if (!o.open && !o.waiting) return null;
  return `No invitations are sent now. ${open}; ${clients(o.waiting)} still ${o.waiting === 1 ? 'waits' : 'wait'} for their day.`;
}

/** "What did you check" is needed; the client is told only if ticked. */
export const checkBody = (note: string, notify: boolean) =>
  note.trim() ? { note: note.trim(), notify } : null;

/** Null while the input is not a whole number from 1 to 180. */
export function windowBody(
  days: string,
  startsOn: string
): { windowDays: number; invitationStartsOn: string | null } | null {
  const n = Number(days);
  if (!days.trim() || !Number.isInteger(n) || n < 1 || n > 180) return null;
  return { windowDays: n, invitationStartsOn: startsOn || null };
}
