/**
 * What the card "Forwarded to the pension office" shows and sends, apart
 * from React. Tested in
 * packages/functions/src/utils/document-dispatch-rules.test.ts (this app has
 * no test runner), so import types only.
 */
import type { ClientRequest } from './client-requests-api';
import type {
  DispatchCandidate,
  DispatchChannel,
  DispatchInput,
  DispatchPage,
  DispatchRecord,
  UploadedFile,
} from './document-dispatches-api';

type FormatDate = (value: string | null) => string;

export const CHANNELS: { value: DispatchChannel; label: string }[] = [
  { value: 'portal', label: 'DRV portal' },
  { value: 'post', label: 'Post' },
];

export interface DispatchForm {
  /** One per form: a second click, or a retry, is the same dispatch. */
  key: string;
  forwardedOn: string;
  channel: DispatchChannel | '';
  pensionOffice: string;
  officeReference: string;
  letterId: string | null;
  submittedBy: string;
  notes: string;
  /** candidateKey → its name in the e-mail to the client. */
  chosen: Record<string, string>;
  /** Added in this form. */
  uploads: (UploadedFile & { label: string })[];
  proofs: UploadedFile[];
  officeActionDone: boolean;
  sentAgain: boolean;
}

export const candidateKey = (c: Pick<DispatchCandidate, 'source' | 'id'>) =>
  `${c.source}:${c.id}`;

/** A new form. From a request: with what it returned and nobody sent yet. */
export function newForm(
  key: string,
  page: Pick<DispatchPage, 'candidates' | 'pensionOffice' | 'people'>,
  from: {
    requestId?: string | null;
    letterId?: string | null;
    userId?: string | null;
  } = {}
): DispatchForm {
  const ready = page.candidates.filter(
    (c) => from.requestId && c.requestId === from.requestId && !c.sentOn.length
  );
  return {
    key,
    forwardedOn: '',
    channel: '',
    pensionOffice: page.pensionOffice ?? '',
    officeReference: '',
    letterId: from.letterId ?? null,
    submittedBy: page.people.some((p) => p.id === from.userId)
      ? from.userId!
      : '',
    notes: '',
    chosen: Object.fromEntries(ready.map((c) => [candidateKey(c), c.label])),
    uploads: [],
    proofs: [],
    officeActionDone: false,
    sentAgain: false,
  };
}

export function toggle(form: DispatchForm, c: DispatchCandidate): DispatchForm {
  const { [candidateKey(c)]: was, ...rest } = form.chosen;
  return {
    ...form,
    chosen: was === undefined ? { ...rest, [candidateKey(c)]: c.label } : rest,
  };
}

/** Chosen, and recorded as sent before. */
export const sentBefore = (
  form: DispatchForm,
  candidates: DispatchCandidate[]
): DispatchCandidate[] =>
  candidates.filter(
    (c) => c.sentOn.length && form.chosen[candidateKey(c)] !== undefined
  );

/** What to send, or what is missing. The server checks all of it again. */
export function dispatchInput(
  form: DispatchForm,
  page: Pick<DispatchPage, 'candidates' | 'officeAction'>,
  today: string
): { input: DispatchInput } | { missing: string } {
  const items = [
    ...page.candidates.flatMap((c) => {
      const label = form.chosen[candidateKey(c)];
      return label === undefined
        ? []
        : [{ source: c.source, id: c.id, label: label.trim() }];
    }),
    ...form.uploads.map((u) => ({
      source: 'upload' as const,
      id: u.documentId,
      label: u.label.trim(),
    })),
  ];
  const missing = !items.length
    ? 'Choose what was sent.'
    : items.some((i) => !i.label)
      ? 'Say in plain English what each document is.'
      : items.some((i) => /[[\]{}]/.test(i.label))
        ? 'Leave brackets out of the names of the documents.'
        : !form.forwardedOn
          ? 'Enter the day the documents were sent.'
          : form.forwardedOn > today
            ? 'The day is in the future.'
            : !form.channel
              ? 'Choose how the documents were sent.'
              : !form.pensionOffice.trim()
                ? 'Enter the office.'
                : !form.submittedBy
                  ? 'Choose who sent the documents.'
                  : !form.proofs.length
                    ? 'Add the submission confirmation.'
                    : sentBefore(form, page.candidates).length &&
                        !form.sentAgain
                      ? 'Confirm that the marked documents were sent once more.'
                      : null;
  if (missing) return { missing };
  return {
    input: {
      key: form.key,
      forwardedOn: form.forwardedOn,
      channel: form.channel as DispatchChannel,
      pensionOffice: form.pensionOffice.trim(),
      officeReference: form.officeReference.trim() || null,
      letterId: form.letterId,
      submittedBy: form.submittedBy,
      notes: form.notes.trim() || null,
      items,
      proofIds: form.proofs.map((p) => p.documentId),
      officeActionId: (form.officeActionDone && page.officeAction?.id) || null,
      sentAgain: form.sentAgain,
    },
  };
}

/** Under the name of something that can be chosen. */
export function candidateNote(
  c: Pick<
    DispatchCandidate,
    'source' | 'requestText' | 'receivedOn' | 'sentOn'
  >,
  formatDate: FormatDate
): string {
  return [
    c.source === 'claim_document' ? 'Document of the claim' : c.requestText,
    c.receivedOn && `from the client ${formatDate(c.receivedOn)}`,
    c.sentOn.length &&
      `forwarded ${c.sentOn.map((d) => formatDate(d)).join(', ')}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Where the e-mail to the client stands. */
export function mailLine(d: Pick<DispatchRecord, 'draftStatus' | 'voidedAt'>): {
  tone: 'wait' | 'good' | 'neutral';
  text: string;
} {
  switch (d.draftStatus) {
    case 'open':
      return { tone: 'wait', text: 'E-mail to the client is a draft' };
    case 'sending':
      return { tone: 'wait', text: 'E-mail to the client is being sent' };
    case 'sent':
    case 'done':
      return { tone: 'good', text: 'Client told' };
    default:
      return { tone: 'neutral', text: 'No e-mail to the client' };
  }
}

/** Something came back for this request that an office may be waiting for. */
export const mayForward = (
  r: Pick<ClientRequest, 'kind' | 'files' | 'history'>
): boolean =>
  r.kind !== 'correction' &&
  (r.files.some((f) => !f.removed) ||
    r.history.some((e) => e.action === 'answered'));
