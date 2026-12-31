/**
 * What the card "Requests to the client" shows and sends, apart from React.
 * Tested in packages/functions/src/utils/client-request-rules.test.ts (this
 * app has no test runner), so import types only.
 */
import type {
  AskInput,
  ClientRequest,
  MailResult,
  RequestAccepts,
  RequestChange,
  RequestEvent,
} from './client-requests-api';

import type { PromiseAnswer } from './client-emails-api';
import type { PromiseForm } from './promise-rules';

type FormatDate = (value: string | null, withTime?: boolean) => string;

export const ACCEPTS_LABEL: Record<RequestAccepts, string> = {
  files: 'Documents',
  text: 'A written answer',
  both: 'Documents or a written answer',
  signature: 'A signature',
  questions: 'questions about the insurance record',
  children: 'The questions about raising children',
};

/** What a request can be made with here; signatures have their own card. */
export const ACCEPTS_CHOICES = (['files', 'text', 'both'] as const).map(
  (value) => ({ value, label: ACCEPTS_LABEL[value] })
);

export const isActive = (r: Pick<ClientRequest, 'state'>) =>
  r.state === 'open' || r.state === 'received';

/** What staff check first, then what is with the client, then the rest. */
export function requestGroups<T extends Pick<ClientRequest, 'state'>>(
  rows: T[]
): { active: T[]; done: T[] } {
  return {
    active: [
      ...rows.filter((r) => r.state === 'received'),
      ...rows.filter((r) => r.state === 'open'),
    ],
    done: rows.filter((r) => !isActive(r)),
  };
}

export function requestState(
  r: Pick<ClientRequest, 'state' | 'receivedAt' | 'closedAt'>,
  formatDate: FormatDate
): { tone: 'info' | 'wait' | 'good' | 'neutral'; text: string } {
  switch (r.state) {
    case 'open':
      return { tone: 'wait', text: 'With the client' };
    case 'received':
      return {
        tone: 'info',
        text: `To check, received ${formatDate(r.receivedAt)}`,
      };
    case 'accepted':
      return { tone: 'good', text: `Accepted ${formatDate(r.closedAt)}` };
    case 'closed':
      return { tone: 'neutral', text: `Closed ${formatDate(r.closedAt)}` };
  }
}

/** The dates of a request, always both when both are known. */
export function dateLine(
  r: Pick<
    ClientRequest,
    'dueDate' | 'officeDeadline' | 'expectedDate' | 'remindersPaused'
  >,
  formatDate: FormatDate
): string {
  return [
    r.dueDate && `Client’s date ${formatDate(r.dueDate)}`,
    r.officeDeadline && `Office deadline ${formatDate(r.officeDeadline)}`,
    r.expectedDate &&
      `Client expects ${formatDate(r.expectedDate)}${
        r.remindersPaused ? ' (reminders paused until then)' : ''
      }`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The office's deadline moved to before the date the client was given. */
export const lateDateText = (
  r: Pick<ClientRequest, 'dueDate' | 'officeDeadline'>,
  formatDate: FormatDate
): string =>
  `The client’s date (${formatDate(r.dueDate)}) is after the office deadline (${formatDate(r.officeDeadline)}). Set a new date under “Change dates” and tell the client. Nothing was sent to the client.`;

/** Files of the latest round, which are the ones to check. */
export const filesToCheck = <T extends Pick<ClientRequest, 'files' | 'round'>>(
  r: T
) => r.files.filter((f) => f.round === r.round && !f.removed);

/** One wrong file can go; the last one cannot, that is asking again. */
export const mayRemoveFile = (
  r: Pick<ClientRequest, 'state' | 'files' | 'round'>
) =>
  (r.state === 'received' || r.state === 'accepted') &&
  filesToCheck(r).length > 1;

/**
 * Accepting may put the files in place of the claim's document. An upload
 * for a correction of a whole document has done so already.
 */
export const mayMakeCurrent = (
  r: Pick<
    ClientRequest,
    'state' | 'documentRole' | 'kind' | 'part' | 'files' | 'round'
  >
): boolean =>
  r.state === 'received' &&
  !!r.documentRole &&
  !(r.kind === 'correction' && !r.part) &&
  filesToCheck(r).length > 0;

const EVENT: Record<RequestEvent['action'], string> = {
  opened: 'Asked',
  uploaded: 'Sent a file',
  file_removed: 'Took out a file',
  answered: 'Answered',
  accepted: 'Accepted',
  accept_withdrawn: 'Acceptance taken back',
  forwarded: 'Forwarded to the pension office',
  forward_undone: 'Forwarding recorded in error, open again',
  closed: 'Closed',
  reopened: 'Asked again',
  dates_changed: 'Dates changed',
  help_asked: 'Asked for help',
  help_done: 'Help given',
  more_time: 'Asked for more time',
  more_time_done: 'Date of the client settled',
};

export function eventLine(
  e: Pick<RequestEvent, 'action' | 'by' | 'byClient' | 'details' | 'at'>,
  formatDate: FormatDate
): string {
  const d = e.details ?? {};
  const extra =
    (e.action === 'uploaded' || e.action === 'file_removed') &&
    typeof d.fileName === 'string'
      ? `: ${d.fileName}`
      : e.action === 'more_time' && typeof d.expectedDate === 'string'
        ? `, until ${formatDate(d.expectedDate)}`
        : '';
  const who = e.byClient ? 'client' : (e.by ?? 'platform');
  return `${formatDate(e.at, true)} · ${EVENT[e.action] ?? e.action}${extra} (${who})`;
}

// ------------------------------------------------------------------- forms

export interface AskItem {
  text: string;
  accepts: RequestAccepts;
  documentRole: string;
  part: string;
}
export interface AskForm {
  items: AskItem[];
  dueDate: string;
  officeDeadline: string;
  /** From the page of a letter. */
  letterId?: string | null;
  form: { documentId: string; fileName: string } | null;
  mail: { subject: string; body: string; promise?: PromiseForm } | null;
}

export const emptyItem = (): AskItem => ({
  text: '',
  accepts: 'files',
  documentRole: '',
  part: '',
});

/** What staff read after saving, about the e-mail. */
export const mailNote = (
  r: Partial<MailResult>,
  /** An e-mail was meant to go out. */
  wanted: boolean
): string => {
  if (r.emailed) return 'Saved. The client was e-mailed.';
  if (!wanted) return 'Saved. No e-mail was sent.';
  if (r.emailedBefore)
    return 'The client has this request and its e-mail already. No second e-mail was sent.';
  const why = r.emailProblems?.length ? `: ${r.emailProblems.join('. ')}` : '';
  return `Saved, but the e-mail was not sent${why}. Contact the client another way.`;
};

/** Null while something is missing. */
export function askInput(
  f: AskForm,
  /** What the sender says about the dates in the e-mail. */
  answer?: PromiseAnswer
): AskInput | null {
  if (!f.items.length || f.items.some((i) => !i.text.trim())) return null;
  if (f.mail && (!f.mail.subject.trim() || !f.mail.body.trim())) return null;
  return {
    items: f.items.map((i) => ({
      text: i.text.trim(),
      accepts: i.accepts,
      documentRole: i.documentRole || null,
      // A part of nothing says nothing.
      part: (i.documentRole && i.part.trim()) || null,
    })),
    dueDate: f.dueDate || null,
    officeDeadline: f.officeDeadline || null,
    letterId: f.letterId || null,
    formDocumentId: f.form?.documentId ?? null,
    message: f.mail && {
      subject: f.mail.subject.trim(),
      body: f.mail.body.trim(),
      ...answer,
    },
  };
}

/** A start for the e-mail: what is asked, and the sign-off. Staff edit it. */
export function mailStart(
  f: Pick<AskForm, 'items' | 'dueDate'>,
  signature: string,
  formatDate: FormatDate
): string {
  const asked = f.items.map((i) => i.text.trim()).filter(Boolean);
  const list = asked.length > 1 ? asked.map((t, i) => `${i + 1}. ${t}`) : asked;
  return [
    ...list,
    f.dueDate
      ? `Please answer in your account by ${formatDate(f.dueDate)}.`
      : 'Please answer in your account.',
    signature,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export type RowForm =
  | { kind: 'accept'; text: string; makeCurrent: boolean }
  | { kind: 'close'; text: string }
  | {
      kind: 'reopen';
      text: string;
      part: string;
      dueDate: string;
      /** Not for corrections: they have none. */
      officeDeadline?: string;
    }
  | { kind: 'dates'; text: string; dueDate: string; officeDeadline: string }
  | { kind: 'remove'; text: string; documentId: string; fileName: string }
  | { kind: 'help' | 'more_time'; text: string };

/** What a form on a request sends; null while its reason is missing. */
export function changeOf(f: RowForm): RequestChange | null {
  const text = f.text.trim();
  if (f.kind === 'accept')
    return {
      action: 'accept',
      body: { note: text || null, makeCurrent: f.makeCurrent },
    };
  if (!text) return null;
  switch (f.kind) {
    case 'close':
      return { action: 'close', body: { reason: text } };
    case 'reopen':
      return {
        action: 'reopen',
        body: {
          reason: text,
          part: f.part.trim() || null,
          dueDate: f.dueDate || null,
          ...(f.officeDeadline !== undefined && {
            officeDeadline: f.officeDeadline || null,
          }),
        },
      };
    case 'dates':
      return {
        action: 'dates',
        body: {
          dueDate: f.dueDate || null,
          officeDeadline: f.officeDeadline || null,
          reason: text,
        },
      };
    case 'remove':
      return {
        action: 'remove',
        documentId: f.documentId,
        body: { reason: text },
      };
    case 'help':
    case 'more_time':
      return { action: 'settle', body: { what: f.kind, note: text } };
  }
}
