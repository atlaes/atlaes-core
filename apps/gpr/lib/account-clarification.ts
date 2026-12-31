/**
 * Questions about the insurance record (/account/clarification/[id]);
 * backend routes/clarifications.ts. The server decides what is missing and
 * what does not fit together; this keeps what the client is typing.
 */
import apiClient from './api';

export const ACTIVITIES = {
  employment: 'Employed',
  self_employment: 'Self-employed',
  school: 'School',
  vocational_training: 'Vocational training',
  university: 'University',
  unemployment: 'Unemployed',
  illness: 'Ill or unable to work',
  maternity: 'Pregnancy or maternity',
  parenting: 'Raising a child',
  care: 'Caring for a relative',
  service: 'Military or civilian service',
  other: 'Something else',
} as const;
export type ActivityKind = keyof typeof ACTIVITIES;

/** What the field for the place is called; null: none is needed. */
export const institutionLabel = (kind: ActivityKind): string | null =>
  kind === 'employment'
    ? 'Employer'
    : kind === 'school' ||
        kind === 'vocational_training' ||
        kind === 'university'
      ? 'School, university or training provider'
      : null;

export interface Activity {
  id: string;
  kind: ActivityKind;
  /** YYYY, YYYY-MM or YYYY-MM-DD */
  from: string;
  /** Null: not known. */
  to: string | null;
  approximate: boolean;
  country: string;
  institution: string | null;
  address: string | null;
  notes: string | null;
}

/** open: all of it; evidence: only documents; else we have it. */
export type ItemStatus = 'open' | 'evidence' | 'answered' | 'accepted';

export interface RecordPeriod {
  id: string;
  from: string;
  to: string;
  label: string | null;
  answer: 'confirmed' | 'corrected' | 'unsure' | null;
  correctedFrom: string | null;
  correctedTo: string | null;
  comment: string | null;
  status: ItemStatus;
  returnReason: string | null;
  version: number;
}

export interface AskedPeriod {
  id: string;
  from: string;
  to: string;
  question: string | null;
  evidenceRequest: string | null;
  activities: Activity[];
  explanation: string | null;
  noEvidence: boolean;
  status: ItemStatus;
  returnReason: string | null;
  version: number;
  files: { id: string; fileName: string; activityId: string | null }[];
}

export interface Flag {
  key: string;
  intervalId: string | null;
  periodId?: string;
  message: string;
}

export type FormAnswer = 'yes' | 'no' | 'unknown';
export type FormAnswers = Record<
  string,
  { answer: FormAnswer; details?: string | null } | undefined
>;

export interface AccountClarification {
  requestId: string;
  state: 'open' | 'received' | 'closed';
  message: string;
  dueDate: string | null;
  excerptUrl: string | null;
  periods: RecordPeriod[];
  intervals: AskedPeriod[];
  flags: Flag[];
  form: {
    questions: { key: string; text: string }[];
    answers: FormAnswers;
    status: ItemStatus;
    returnReason: string | null;
    version: number;
    hasSignature: boolean;
    signed: boolean;
    confirmationText: string;
    button: string;
  } | null;
}

export const clarificationHref = (requestId: string) =>
  '/account/clarification/' + encodeURIComponent(requestId);

// ------------------------------------------------------------------- dates

export interface DateParts {
  year: string;
  month: string;
  day: string;
}

/** A year alone is an answer; nothing is made more exact than it is. */
export function dateParts(date: string | null): DateParts {
  const [year = '', month = '', day = ''] = (date ?? '').split('-');
  return { year, month, day };
}

export function joinDate({ year, month, day }: DateParts): string {
  if (!year && !month && !day) return '';
  const two = (v: string) => (v ? v.padStart(2, '0') : v);
  if (day) return `${year}-${two(month)}-${two(day)}`;
  return month ? `${year}-${two(month)}` : year;
}

const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' '
  );
export const MONTH_NAMES = MONTHS;

export function dateWords(date: string): string {
  const { year, month, day } = dateParts(date);
  return [day && String(Number(day)), month && MONTHS[Number(month) - 1], year]
    .filter(Boolean)
    .join(' ');
}

// ------------------------------------------------------------------ drafts

/** What the client is typing for one period the office asks about. */
export type AskedDraft = Pick<
  AskedPeriod,
  'activities' | 'explanation' | 'noEvidence'
>;
export type RecordDraft = Pick<
  RecordPeriod,
  'answer' | 'correctedFrom' | 'correctedTo' | 'comment'
>;

export const askedDraft = (p: AskedPeriod): AskedDraft => ({
  activities: p.activities,
  explanation: p.explanation,
  noEvidence: p.noEvidence,
});
export const recordDraft = (p: RecordPeriod): RecordDraft => ({
  answer: p.answer,
  correctedFrom: p.correctedFrom,
  correctedTo: p.correctedTo,
  comment: p.comment,
});

/** Typed and not saved yet. */
export const isChanged = <T extends AskedDraft | RecordDraft | FormAnswers>(
  draft: T | undefined,
  saved: T
): boolean => !!draft && JSON.stringify(draft) !== JSON.stringify(saved);

export function newActivity(id: string, period: { from: string }): Activity {
  return {
    id,
    kind: 'employment',
    from: period.from.slice(0, 4),
    to: null,
    approximate: false,
    country: '',
    institution: null,
    address: null,
    notes: null,
  };
}

/** Another kind of activity: an employer that is not asked for is not sent. */
export const withKind = (a: Activity, kind: ActivityKind): Activity => ({
  ...a,
  kind,
  institution: institutionLabel(kind) ? a.institution : null,
});

/** The flags the client has to look at, with those just confirmed left out. */
export const flagsLeft = (flags: Flag[], confirmed: string[]): Flag[] =>
  flags.filter((f) => !confirmed.includes(f.key));

/** The completed form is read and authorised in the last step. */
export const needsSignature = (c: AccountClarification): boolean =>
  !!c.form && c.form.hasSignature && !c.form.signed;

// --------------------------------------------------------------------- api

const url = (requestId: string, path = '') =>
  `/account/clarification/${encodeURIComponent(requestId)}${path}`;

export async function getClarification(
  requestId: string
): Promise<AccountClarification> {
  const { data } = await apiClient.get(url(requestId));
  return data.clarification;
}

export async function saveAsked(
  requestId: string,
  p: AskedPeriod,
  draft: AskedDraft
): Promise<AccountClarification> {
  const { data } = await apiClient.put(url(requestId, `/intervals/${p.id}`), {
    version: p.version,
    ...draft,
  });
  return data.clarification;
}

export async function saveRecord(
  requestId: string,
  p: RecordPeriod,
  draft: RecordDraft
): Promise<AccountClarification> {
  const { data } = await apiClient.put(url(requestId, `/periods/${p.id}`), {
    version: p.version,
    ...draft,
  });
  return data.clarification;
}

export async function saveFormAnswers(
  requestId: string,
  version: number,
  answers: FormAnswers
): Promise<AccountClarification> {
  const { data } = await apiClient.put(url(requestId, '/questions'), {
    version,
    answers,
  });
  return data.clarification;
}

export async function addProof(
  requestId: string,
  intervalId: string,
  file: File
): Promise<AccountClarification> {
  const form = new FormData();
  form.append('intervalId', intervalId);
  form.append('file', file);
  const { data } = await apiClient.post(url(requestId, '/files'), form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.clarification;
}

export async function removeProof(
  requestId: string,
  fileId: string
): Promise<AccountClarification> {
  const { data } = await apiClient.delete(url(requestId, `/files/${fileId}`));
  return data.clarification;
}

export async function prepareForm(
  requestId: string
): Promise<{ formId: string; url: string }> {
  const { data } = await apiClient.post(url(requestId, '/form'));
  return data.form;
}

export async function sendAnswers(
  requestId: string,
  body: {
    confirmedFlags: string[];
    form: { id: string; confirmed: boolean } | null;
  }
): Promise<{
  sent: boolean;
  flags: Flag[];
  clarification: AccountClarification;
}> {
  const { data } = await apiClient.post(url(requestId, '/submit'), body);
  return data;
}

// ------------------------------------------------ the decision of the office

export interface ClarificationResult {
  id: string;
  /** YYYY-MM-DD */
  endedOn: string;
  document: { title: string; url: string } | null;
  discrepancy: { text: string; sentOn: string; settled: boolean } | null;
}
export const RESULTS_HREF = '/account/clarification';

/** Shown on the overview for four weeks. */
export const isNews = (
  r: Pick<ClarificationResult, 'endedOn'>,
  today: string
): boolean => Date.parse(today) - Date.parse(r.endedOn) <= 28 * 86_400_000;

export async function getClarificationResults(): Promise<
  ClarificationResult[]
> {
  const { data } = await apiClient.get('/account/clarification/results');
  return data.results ?? [];
}

export async function tellDiscrepancy(
  id: string,
  text: string
): Promise<ClarificationResult[]> {
  const { data } = await apiClient.post(
    `/account/clarification/results/${id}/discrepancy`,
    { text }
  );
  return data.results ?? [];
}
