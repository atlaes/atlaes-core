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

/** Requests with a date are shown with the request itself. */
const OFFICE_REQUEST = 'office_request';

/** What the card "Document reminders" lists. */
export const documentSequences = (v: RemindersView) =>
  v.sequences.filter(
    (s) => s.kind !== OFFICE_REQUEST && (s.items.length || s.messages.length)
  );

/** Nothing owed and nothing sent: no card. */
export const showReminders = (v: RemindersView) =>
  documentSequences(v).length > 0;

/** The reminders of one request; null: none planned for it. */
export function requestReminder(
  v: RemindersView | undefined,
  requestId: string
): { item: ReminderItem; startsOn: string } | null {
  const s = v?.sequences.find((x) => x.kind === OFFICE_REQUEST);
  const item = s?.items.find((i) =>
    i.subjectKey.startsWith(`request:${requestId}:`)
  );
  return s?.startsOn && item ? { item, startsOn: s.startsOn } : null;
}

/** E-mails about requests with a date, for the whole claim. */
export const requestMessages = (v: RemindersView | undefined) =>
  v?.sequences.find((x) => x.kind === OFFICE_REQUEST)?.messages ?? [];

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

/** Settings of the requests with a date, as typed. */
export interface DueDateForm {
  windowDays: string;
  officeWorkingDays: string;
  firstAfterDays: string;
  lastBeforeDays: string;
  minSpacingDays: string;
  shortWindowDays: string;
  followUpAfterDays: string;
  startsOn: string;
}
export type DueDateNumber = Exclude<keyof DueDateForm, 'startsOn'>;

const DUE_DATE_MAX: Record<DueDateNumber, number> = {
  windowDays: 90,
  officeWorkingDays: 30,
  firstAfterDays: 90,
  lastBeforeDays: 30,
  minSpacingDays: 30,
  shortWindowDays: 30,
  followUpAfterDays: 30,
};

/** Null while it cannot be saved; the same limits as the server. */
export function dueDateBody(
  form: DueDateForm
): (Record<DueDateNumber, number> & { startsOn: string | null }) | null {
  const n = {} as Record<DueDateNumber, number>;
  for (const key of Object.keys(DUE_DATE_MAX) as DueDateNumber[]) {
    n[key] = Number(form[key]);
    if (!Number.isInteger(n[key]) || n[key] < 1 || n[key] > DUE_DATE_MAX[key])
      return null;
  }
  if (n.lastBeforeDays >= n.shortWindowDays) return null;
  if (n.shortWindowDays > n.windowDays) return null;
  return { ...n, startsOn: form.startsOn || null };
}
