/**
 * The questions about raising children (/account/child-raising/[id]);
 * backend routes/child-raising.ts. The questions, what is missing and the
 * texts of the confirmation come from the server.
 */
import apiClient from './api';

export type Row = Record<string, string>;
export type Values = Record<string, string | Row[]>;

export interface Question {
  key: string;
  label: string;
  hint?: string;
  type: 'text' | 'long' | 'date' | 'country' | 'choice' | 'list';
  options?: { value: string; label: string }[];
  fields?: Question[];
  addLabel?: string;
  when?: { field: string; is: string[] }[];
  optional?: true;
  mayBeUnknown?: true;
}

export interface Returned {
  field: string | null;
  message: string;
}

export interface ChildRaisingSection {
  id: string;
  childKey: string | null;
  title: string;
  intro: string | null;
  /** Nearly always "no": offer it for all open questions at once. */
  usuallyNo: boolean;
  fields: Question[];
  values: Values;
  problems: { field: string; message: string }[];
  returned: Returned[];
}

export interface ChildRaisingEvidence {
  key: string;
  childKey: string;
  kind: string;
  label: string;
  file: { id: string; fileName: string } | null;
  /** Why it cannot be sent. */
  note: string | null;
  returned: Returned[];
}

export interface ChildRaisingForm {
  id: string | null;
  title: string;
  confirmed: boolean;
  summary: { section: string; label: string; value: string }[];
  url: string | null;
  parentRequestId: string | null;
}

export interface ChildRaising {
  requestId: string;
  state: 'open' | 'received' | 'done';
  message: string;
  dueDate: string | null;
  revision: number;
  done: number;
  total: number;
  complete: boolean;
  children: { key: string; name: string; done: number; total: number }[];
  sections: ChildRaisingSection[];
  evidence: ChildRaisingEvidence[];
  known: { label: string; value: string }[];
  forms: ChildRaisingForm[];
  /** The drawn signature is put on the forms. */
  signs: boolean;
  confirmationText: string;
  button: string;
}

export type Change =
  | { section: string; values: Values }
  | { addChild: true }
  | { removeChild: string }
  | { evidence: string; note: string };

export const UNKNOWN = 'unknown';
export const childRaisingHref = (requestId: string) =>
  '/account/child-raising/' + encodeURIComponent(requestId);

// ------------------------------------------------------------------ steps

export interface Step {
  /** Section id, 'children', 'evidence:<key>' or 'confirm'. */
  id: string;
  title: string;
  childKey: string | null;
  done: boolean;
  /** Sent back by us with a message. */
  returned: boolean;
}

/** In the order they are asked; a child's certificates follow the child. */
export function stepsOf(q: ChildRaising): Step[] {
  const name = (key: string) => q.children.find((c) => c.key === key)?.name;
  const steps: Step[] = [];
  for (const s of q.sections) {
    steps.push({
      id: s.id,
      title: s.childKey ? `${name(s.childKey)}: ${s.title}` : s.title,
      childKey: s.childKey,
      done: !s.problems.length,
      returned: s.returned.length > 0,
    });
    if (s.id === 'applicant')
      steps.push({
        id: 'children',
        title: 'Your children',
        childKey: null,
        done: q.children.length > 0,
        returned: false,
      });
    if (s.id === `child:${s.childKey}`)
      for (const e of q.evidence.filter((x) => x.childKey === s.childKey))
        steps.push({
          id: `evidence:${e.key}`,
          title: `${name(e.childKey)}: ${e.label}`,
          childKey: e.childKey,
          done: !!e.file || !!e.note,
          returned: e.returned.length > 0,
        });
  }
  return [
    ...steps,
    {
      id: 'confirm',
      title: 'Check and confirm',
      childKey: null,
      done: false,
      returned: false,
    },
  ];
}

/** The next one to do after this one, else the first, else the end. */
export function nextStep(q: ChildRaising, after: string | null): string {
  const steps = stepsOf(q);
  const open = (s: Step) => !s.done && s.id !== 'confirm';
  const at = steps.findIndex((s) => s.id === after);
  return (
    steps.slice(at + 1).find(open) ??
    steps.find(open) ?? { id: 'confirm' }
  ).id;
}

// ---------------------------------------------------------------- answers

/** Asked with the answers as typed so far. */
export const visibleQuestions = (
  fields: Question[],
  values: Values | Row
): Question[] =>
  fields.filter((f) =>
    (f.when ?? []).every((w) => w.is.includes(String(values[w.field] ?? '')))
  );

/** Asked now, not answered yet, and "no" is one of the answers. */
const openForNo = (fields: Question[], values: Values): Question[] =>
  visibleQuestions(fields, values).filter(
    (f) => !values[f.key] && f.options?.some((o) => o.value === 'no')
  );
export const offersNo = (
  s: Pick<ChildRaisingSection, 'usuallyNo' | 'fields'>,
  values: Values
): boolean => s.usuallyNo && openForNo(s.fields, values).length > 1;
/** An answer that was given stays, "I don't know" too. */
export const noToTheRest = (fields: Question[], values: Values): Values => ({
  ...values,
  ...Object.fromEntries(openForNo(fields, values).map((f) => [f.key, 'no'])),
});

/** '2010-05' as the client reads and types it: '05.2010'. */
export const shownDate = (stored: string): string =>
  stored === UNKNOWN ? stored : stored.split('-').reverse().join('.');

/** '3.5.2010', '05.2010' or '2010' as it is stored; null: not a date. */
export function storedDate(typed: string): string | null {
  const v = typed.trim();
  if (!v || v === UNKNOWN) return v;
  const m = /^(?:(?:(\d{1,2})[./])?(\d{1,2})[./])?(\d{4})$/.exec(v);
  if (!m) return null;
  const [, day, month, year] = m;
  const two = (n: string) => n.padStart(2, '0');
  const d = new Date(`${year}-${two(month ?? '1')}-${two(day ?? '1')}`);
  if (Number.isNaN(d.getTime()) || (day && d.getUTCDate() !== Number(day)))
    return null;
  return [year, month && two(month), day && two(day)].filter(Boolean).join('-');
}

const mapDates = <T>(
  fields: Question[],
  values: Values,
  run: (value: string, path: string) => T
): Record<string, T | string | Record<string, T | string>[]> =>
  Object.fromEntries(
    fields.map((f) => {
      const v = values[f.key];
      if (f.type === 'list')
        return [
          f.key,
          (Array.isArray(v) ? v : []).map((row, i) =>
            Object.fromEntries(
              (f.fields ?? []).map((x) => [
                x.key,
                x.type === 'date'
                  ? run(row[x.key] ?? '', `${f.key}.${i}.${x.key}`)
                  : (row[x.key] ?? ''),
              ])
            )
          ),
        ];
      const text = typeof v === 'string' ? v : '';
      return [f.key, f.type === 'date' ? run(text, f.key) : text];
    })
  );

/** What the fields show at first. */
export const draftOf = (s: ChildRaisingSection): Values =>
  mapDates(s.fields, s.values, shownDate) as Values;

export const DATE_HELP =
  'Day, month and year, or only what you know: 03.05.2010, 05.2010 or 2010';

/** What is saved, or the dates that cannot be read. */
export function toSave(
  fields: Question[],
  draft: Values
): { values: Values; wrong: string[] } {
  const wrong: string[] = [];
  const values = mapDates(fields, draft, (v, path) => {
    const date = storedDate(v);
    if (date === null) wrong.push(path);
    return date ?? '';
  }) as Values;
  return { values, wrong };
}

/** Every form that is not confirmed yet needs its own tick. */
export const toConfirm = (q: ChildRaising): ChildRaisingForm[] =>
  q.forms.filter((f) => !f.confirmed);
export const readyToConfirm = (
  q: ChildRaising,
  ticked: readonly string[]
): boolean =>
  q.state === 'open' &&
  q.complete &&
  toConfirm(q).every(
    (f) => !!f.id && (!q.signs || !!f.url) && ticked.includes(f.id)
  );

// -------------------------------------------------------------------- api

const url = (requestId: string, path = '') =>
  `/account/child-raising/${encodeURIComponent(requestId)}${path}`;
const post = async (
  requestId: string,
  path: string,
  body: object = {}
): Promise<ChildRaising> => {
  const form = body instanceof FormData;
  const { data } = await apiClient.post(
    url(requestId, path),
    body,
    form ? { headers: { 'Content-Type': 'multipart/form-data' } } : undefined
  );
  return data.questionnaire;
};

export async function getChildRaising(
  requestId: string
): Promise<ChildRaising> {
  const { data } = await apiClient.get(url(requestId));
  return data.questionnaire;
}
export const saveAnswers = (id: string, change: Change, revision: number) =>
  post(id, '/answers', { change, revision });
export function uploadCertificate(
  id: string,
  e: Pick<ChildRaisingEvidence, 'childKey' | 'kind'>,
  file: File
) {
  const form = new FormData();
  form.append('file', file);
  form.append('childKey', e.childKey);
  form.append('kind', e.kind);
  return post(id, '/evidence', form);
}
export const removeCertificate = (id: string, fileId: string) =>
  post(id, `/evidence/${encodeURIComponent(fileId)}/remove`);
export const prepareForms = (id: string) => post(id, '/prepare');
export const confirmForms = (id: string, forms: string[]) =>
  post(id, '/confirm', { forms });
export const cannotGetSignature = (
  id: string,
  form: string,
  explanation: string
) => post(id, '/no-signature', { form, explanation });
