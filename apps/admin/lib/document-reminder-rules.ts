/** Reminders for documents the client still owes (GPR): admin screens. */

export type NextUp =
  | { what: 'email'; step: string; on: string }
  | { what: 'task'; on: string }
  | null;

export interface ReminderItem {
  kind: string;
  subjectKey: string;
  label: string;
  /** YYYY-MM-DD: the day the client was asked. */
  dayZero: string;
  ageDays: number;
  expectedDate: string | null;
  pausedUntil: string | null;
  helpAskedAt: string | null;
  helpMessage: string | null;
  followUp: {
    openedAt: string;
    doneAt: string | null;
    note: string | null;
    againOn: string | null;
  } | null;
  /** False: answered in writing; no e-mail, only the task. */
  mailable: boolean;
  next: NextUp;
}

export interface RemindersView {
  status: string[];
  sequences: {
    kind: string;
    label: string;
    /** Null: switched off. */
    startsOn: string | null;
    items: ReminderItem[];
    messages: { sentOn: string; variant: string; confirmed: boolean }[];
  }[];
  onHold: boolean;
  noEmail: boolean;
  orderedAt: string | null;
  lastActivityAt: string | null;
  formDownload: 'none' | 'current' | 'unclear' | null;
}

type FormatDate = (iso: string) => string;

/** Nothing owed and nothing sent: no card. */
export const showReminders = (v: RemindersView) =>
  v.sequences.some((s) => s.items.length > 0 || s.messages.length > 0);

const STEP_NAME: Record<string, string> = {
  r1: 'First',
  r2: 'Second',
  r3: 'Third',
};

/** What the platform does next for this document. */
export function nextText(
  item: ReminderItem,
  view: Pick<RemindersView, 'onHold' | 'noEmail'>,
  startsOn: string | null,
  date: FormatDate
): string {
  if (item.followUp && !item.followUp.doneAt) return 'Follow-up task is open';
  if (item.followUp?.againOn)
    return `Followed up; the task opens again ${date(item.followUp.againOn)} if this is still missing`;
  if (!startsOn) return 'Reminders are switched off in the settings';
  if (view.onHold) return 'On hold: no e-mail and no task until the hold ends';
  if (!item.next) return 'No further reminder';
  if (item.next.what === 'task')
    return `Follow-up task ${date(item.next.on)}, no e-mail before`;
  const name = STEP_NAME[item.next.step] ?? 'Next';
  return view.noEmail
    ? 'No e-mails to this client; the follow-up task still opens'
    : `${name} e-mail ${date(item.next.on)}`;
}

/** One line on what went out. */
export function sentText(
  messages: RemindersView['sequences'][number]['messages'],
  date: FormatDate
): string {
  if (!messages.length) return 'No reminder sent yet';
  const days = [...messages]
    .sort((a, b) => a.sentOn.localeCompare(b.sentOn))
    .map((m) => date(m.sentOn) + (m.confirmed ? '' : ' (not confirmed)'));
  return `Reminders sent: ${days.join(', ')}`;
}

export const DOWNLOAD_TEXT: Record<
  NonNullable<RemindersView['formDownload']>,
  string
> = {
  none: 'The client has not downloaded the certificate.',
  current: 'The client has downloaded the current certificate.',
  unclear:
    'Not certain whether the client has the current certificate. The e-mails are worded neutrally.',
};

/** Null while "Followed up" cannot be saved. */
export function followedUpBody(
  note: string,
  againOn: string,
  today: string
): { note: string; againOn: string } | null {
  return note.trim() && againOn > today ? { note: note.trim(), againOn } : null;
}

export interface SequenceForm {
  days: [string, string, string];
  followUpDay: string;
  startsOn: string;
}

/** Null while the numbers cannot be saved: 1 to 365, each later. */
export function sequenceBody(form: SequenceForm): {
  days: [number, number, number];
  followUpDay: number;
  startsOn: string | null;
} | null {
  const texts = [...form.days, form.followUpDay];
  const n = texts.map(Number);
  const valid = n.every(
    (x, i) =>
      !!texts[i].trim() &&
      Number.isInteger(x) &&
      x >= 1 &&
      x <= 365 &&
      (i === 0 || x > n[i - 1])
  );
  if (!valid) return null;
  return {
    days: [n[0], n[1], n[2]],
    followUpDay: n[3],
    startsOn: form.startsOn || null,
  };
}
