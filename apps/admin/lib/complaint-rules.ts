/**
 * Complaints to the pension office (launch task 69): labels and form checks.
 * Pure; tested from packages/functions/src/utils/complaint-rules.test.ts.
 * The lists are the ones of packages/functions/src/utils/complaints.ts.
 */

export type ComplaintDecision = 'file' | 'none';
export type ComplaintChannel = 'portal' | 'written';
export type ProofKind =
  | 'portal_confirmation'
  | 'delivery_receipt'
  | 'fax_report';

export const DECISION_LABELS: Record<ComplaintDecision, string> = {
  file: 'Send a complaint',
  none: 'No complaint',
};
export const CHANNEL_LABELS: Record<ComplaintChannel, string> = {
  portal: 'DRV portal',
  written: 'Letter or fax',
};
export const PROOF_LABELS: Record<ProofKind, string> = {
  portal_confirmation: 'Confirmation of the DRV portal',
  delivery_receipt: 'Delivery receipt of the letter',
  fax_report: 'Fax report',
};
/** What proves the way it was sent. */
export const PROOF_OF_CHANNEL: Record<ComplaintChannel, ProofKind[]> = {
  portal: ['portal_confirmation'],
  written: ['delivery_receipt', 'fax_report'],
};

export const addDays = (iso: string, days: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Days to choose from until the call: the setting first. */
export const callChoices = (setting: number): number[] => [
  setting,
  ...[14, 21, 28].filter((d) => d !== setting),
];

export interface SentForm {
  sentOn: string;
  channel: ComplaintChannel;
  kind: ProofKind | '';
  hasFile: boolean;
  officeReference: string;
  /** Days after sending, or a date of its own. */
  callAfter: number | 'date';
  callOn: string;
  /** Why a manager plans it later than staff may. */
  callReason: string;
}

/** The planned call as the server will set it; '' while a date is missing. */
export function callDateOf(
  f: Pick<SentForm, 'sentOn' | 'callAfter' | 'callOn'>,
  today: string
): string {
  if (f.callAfter === 'date') return f.callOn;
  if (!f.sentOn) return '';
  const due = addDays(f.sentOn, f.callAfter);
  return due < today ? today : due;
}

/** Later than staff may plan it, unless Settings says so. */
export const callIsLate = (
  f: Pick<SentForm, 'sentOn' | 'callAfter' | 'callOn'>,
  setting: number,
  lastCallDay: string,
  today: string
): boolean => {
  const call = callDateOf(f, today);
  return (
    call > lastCallDay && call > callDateOf({ ...f, callAfter: setting }, today)
  );
};

/** Why it cannot be recorded yet; null: it can. */
export function sentProblem(
  f: SentForm,
  /** The proof that is on file from before. */
  onFile: ProofKind | null,
  today: string,
  /** A late call (`callIsLate`): only a manager, with a reason. */
  late: { manager: boolean } | null = null
): string | null {
  if (!f.sentOn || f.sentOn > today)
    return 'Enter the date it was sent: today or earlier.';
  const kind = f.hasFile ? f.kind : onFile;
  if (!kind) return 'Upload the proof that it was sent.';
  if (!PROOF_OF_CHANNEL[f.channel].includes(kind))
    return 'The proof does not fit the way it was sent.';
  const call = callDateOf(f, today);
  if (!call || call < today)
    return 'Choose the date of the call: today or later.';
  if (late && !late.manager)
    return 'This call is too far ahead: choose an earlier day or ask a manager.';
  if (late && !f.callReason.trim()) return 'Give the reason for the late call.';
  return null;
}

export const sentBody = (f: SentForm, setting: number, today: string) => ({
  sentOn: f.sentOn,
  channel: f.channel,
  officeReference: f.officeReference.trim() || null,
  // The server counts the days of the setting itself.
  callOn: f.callAfter === setting ? null : callDateOf(f, today),
  callReason: f.callReason.trim() || null,
});

export interface ComplaintState {
  decision: ComplaintDecision;
  status: 'decided' | 'sent' | 'withdrawn';
  proof: unknown;
  call: unknown;
  returned: unknown;
}

/** One line on where a complaint stands. */
export function complaintStatus(c: ComplaintState): string {
  if (c.status === 'withdrawn') return 'Withdrawn';
  if (c.decision === 'none') return 'No complaint';
  if (c.status === 'decided')
    return c.proof
      ? 'Decided, proof on file, not recorded as sent yet'
      : 'Decided, not sent: the proof is missing';
  if (c.call) return 'Sent, call planned';
  return c.returned ? 'Sent, no next step from the office' : 'Sent';
}
