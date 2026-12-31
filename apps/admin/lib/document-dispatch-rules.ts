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
  TakenBack,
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
  accessCodeExpiresOn: string;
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

/** The letter a link names, only when it is one of this claim. */
export const letterOf = (
  page: Pick<DispatchPage, 'letters'>,
  id: string | null | undefined
): string | null => page.letters.find((l) => l.id === id)?.id ?? null;

/** A new form. From a request: with what it returned and nobody sent yet. */
export function newForm(
  key: string,
  page: Pick<
    DispatchPage,
    'candidates' | 'pensionOffice' | 'people' | 'letters'
  >,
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
    letterId: letterOf(page, from.letterId),
    submittedBy: page.people.some((p) => p.id === from.userId)
      ? from.userId!
      : '',
    notes: '',
    accessCodeExpiresOn: '',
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
  page: Pick<
    DispatchPage,
    'candidates' | 'officeAction' | 'letters' | 'firstDay'
  >,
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
  const codeDays = accessCodeRange(today);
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
            : page.firstDay && form.forwardedOn < page.firstDay
              ? 'The day is before the application was submitted.'
              : page.letters.some(
                    (l) =>
                      l.id === form.letterId && l.receivedOn > form.forwardedOn
                  )
                ? 'The day is before the letter arrived.'
                : !form.channel
                  ? 'Choose how the documents were sent.'
                  : !form.pensionOffice.trim()
                    ? 'Enter the office.'
                    : !form.submittedBy
                      ? 'Choose who sent the documents.'
                      : form.accessCodeExpiresOn &&
                          (form.accessCodeExpiresOn < codeDays.min ||
                            form.accessCodeExpiresOn > codeDays.max)
                        ? 'Check the year the access code expires.'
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
      accessCodeExpiresOn: form.accessCodeExpiresOn || null,
      items,
      proofIds: form.proofs.map((p) => p.documentId),
      officeActionId: (form.officeActionDone && page.officeAction?.id) || null,
      sentAgain: form.sentAgain,
    },
  };
}

/** As the server (services/document-dispatches/rules.ts). */
export const ACCESS_CODE_YEARS = { from: 2020, ahead: 10 } as const;

/** The first and the last day an access code can expire. */
export const accessCodeRange = (today: string) => ({
  min: `${ACCESS_CODE_YEARS.from}-01-01`,
  max: `${Number(today.slice(0, 4)) + ACCESS_CODE_YEARS.ahead}-12-31`,
});

/** A warning only: the documents did go out. */
export const accessCodeWarning = (
  forwardedOn: string,
  expiresOn: string | null
): string | null =>
  forwardedOn && expiresOn && forwardedOn > expiresOn
    ? 'The access code had expired on the day the documents were sent. Check that the office received them.'
    : null;

/** Two different dates of the office, each under its own name. */
export const officeDates = (
  d: Pick<DispatchRecord, 'replyDue' | 'accessCodeExpiresOn'>,
  formatDate: FormatDate
): string =>
  [
    d.replyDue && `Reply deadline ${formatDate(d.replyDue)}`,
    d.accessCodeExpiresOn &&
      `Portal access code expires on ${formatDate(d.accessCodeExpiresOn)}`,
  ]
    .filter(Boolean)
    .join(' · ');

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

/** What staff read after "Recorded in error". */
export function takenBackMessage(r: TakenBack): string {
  const { requests, officeStep } = r.reopened;
  return [
    'Taken back.',
    requests &&
      (requests === 1
        ? 'The request is open for staff again.'
        : `${requests} requests are open for staff again.`),
    officeStep === 'reopened' &&
      'The step with the office is open again, with its old date.',
    officeStep === 'covered' &&
      'The step with the office stays closed: another record has the same documents.',
    officeStep === 'changed' &&
      'The case has another step with the office by now: check whether the reply is still due.',
    r.clientWasTold &&
      'The client already has the e-mail about it: write to them if it was wrong.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Something came back for this request that an office may be waiting for. */
export const mayForward = (
  r: Pick<ClientRequest, 'kind' | 'files' | 'history'>
): boolean =>
  r.kind !== 'correction' &&
  (r.files.some((f) => !f.removed) ||
    r.history.some((e) => e.action === 'answered'));
