/**
 * What the card "Raising children (V0800)" shows and sends, apart from
 * React. Tested in packages/functions/src/utils/child-raising-rules.test.ts
 * (this app has no test runner), so import types only.
 */
import type {
  FormVersion,
  Mail,
  Question,
  Questionnaire,
  QuestionnaireForm,
  Row,
  Values,
} from './child-raising-api';

type FormatDate = (iso: string) => string;
type Tone = 'neutral' | 'wait' | 'good' | 'bad';

export const UNKNOWN = 'unknown';

/** The card of the claim page, opened with the letter that asks for it. */
export const childRaisingLink = (claimId: string, letterId: string): string =>
  `/claims/${claimId}?childRaisingLetter=${letterId}#child-raising`;

const versionOf = (version: number | null | undefined): string =>
  version ? ` (version ${version})` : '';

export function questionnaireStatus(
  q: Pick<Questionnaire, 'state' | 'done' | 'total' | 'accepted' | 'forms'>
): { tone: Tone; text: string } {
  if (q.state === 'open')
    return {
      tone: 'wait',
      text: `With the client: ${q.done} of ${q.total} parts done`,
    };
  if (q.state === 'accepted')
    return q.accepted?.current
      ? {
          tone: 'good',
          text: `Accepted${versionOf(q.accepted.version)}. Ready to be forwarded.`,
        }
      : {
          tone: 'bad',
          text: 'Accepted, but the claim says something else now, for example another address. It cannot be forwarded: take the acceptance back and check it again.',
        };
  if (q.state === 'closed') return { tone: 'neutral', text: 'Closed' };
  return q.forms.every((f) => f.status === 'confirmed')
    ? { tone: 'wait', text: 'Received. Please check the answers.' }
    : {
        tone: 'bad',
        text: 'Changed after the client confirmed it. Send it back to the client.',
      };
}

export function formStatus(f: Pick<QuestionnaireForm, 'status'>): {
  tone: Tone;
  text: string;
} {
  if (f.status === 'confirmed')
    return { tone: 'good', text: 'Confirmed by the client' };
  return f.status === 'waiting'
    ? { tone: 'wait', text: 'Shown to the client, not confirmed yet' }
    : { tone: 'neutral', text: 'Not confirmed as it is now' };
}

export function parentLine(
  f: Pick<QuestionnaireForm, 'parent' | 'parentRequest'>
): string | null {
  const r = f.parentRequest;
  if (r) {
    if (r.answers.length) return `Other parent: ${r.answers.join(' · ')}`;
    if (r.state === 'open')
      return 'Other parent: the client still has to upload the form with their signature.';
    if (r.state === 'closed') return 'Other parent: the request was closed.';
    return r.state === 'accepted'
      ? 'Other parent: the signed form was accepted.'
      : 'Other parent: a signed form was uploaded. Check it under “Requests to the client”.';
  }
  if (f.parent === 'reason')
    return 'Other parent: cannot sign now; the reason is in the answers.';
  return f.parent === 'signs'
    ? 'Other parent: has to sign the official form by hand.'
    : null;
}

export function formVersionLine(v: FormVersion, date: FormatDate): string {
  const edition = v.edition ? `edition ${v.edition}` : 'answers only, no PDF';
  const done = v.authorisedAt
    ? `${v.signed ? 'signed' : 'confirmed'} ${date(v.authorisedAt)}`
    : `shown ${date(v.createdAt)}`;
  const gone = v.supersededAt
    ? `, replaced ${date(v.supersededAt)}${v.supersededReason ? ` (${v.supersededReason})` : ''}`
    : '';
  const sent = v.forwardedOn.length
    ? `, forwarded ${v.forwardedOn.map(date).join(', ')}`
    : '';
  return `Version ${v.version} (${edition}): ${done}${gone}${sent}`;
}

const CHANNELS: Record<string, string> = {
  account: 'in the account',
  phone: 'by phone',
  email: 'by e-mail',
  review: 'in our check',
};
export const historyLine = (
  h: Questionnaire['history'][number],
  date: FormatDate
): string =>
  `Version ${h.version}, ${date(h.at)}: ${h.byClient ? 'Sent by the client' : `Corrected by ${h.by?.name ?? 'ATLAES'}`} ${CHANNELS[h.channel] ?? h.channel}${h.note ? `. ${h.note}` : ''}`;

/** One answer a correction changed: "Children, First name: Kim → Kai". */
export const changeLine = (
  c: Questionnaire['history'][number]['changes'][number]
): string =>
  `${c.section}, ${c.label}: ${c.from ?? 'no answer'} → ${c.to ?? 'no answer'}`;

/** A question with its number on the official form: "6.2.1 Did you …". */
export const questionLabel = (f: Pick<Question, 'nr' | 'label'>): string =>
  f.nr ? `${f.nr} ${f.label}` : f.label;

/** What a choice offers; a stored answer from an earlier question too. */
export const choicesOf = (
  f: Pick<Question, 'options' | 'was'>,
  value: string
): { value: string; label: string }[] => [
  ...(f.options ?? []),
  ...(f.was ?? [])
    .filter((o) => o.value === value)
    .map((o) => ({ ...o, label: `${o.label} (earlier answer, ask again)` })),
];

/** To send back: a question, a whole part, or a certificate. */
export function returnChoices(
  q: Pick<Questionnaire, 'sections' | 'evidence' | 'children'>
): { value: string; label: string }[] {
  return [
    ...q.sections.flatMap((s) => [
      { value: s.id, label: `${s.title}: the whole part` },
      ...s.fields.map((f) => ({
        value: `${s.id}|${f.key}`,
        label: `${s.title}: ${questionLabel(f)}`,
      })),
    ]),
    ...q.evidence.map((e) => ({
      value: `evidence:${e.key}`,
      label: `${e.label}: ${q.children.find((c) => c.key === e.childKey)?.name ?? ''}`,
    })),
  ];
}
export function returnItem(
  value: string,
  message: string
): { section: string; field: string | null; message: string } {
  const [section, field] = value.split('|');
  return { section, field: field ?? null, message: message.trim() };
}

/** Both or neither; undefined: one of them is missing. */
export function mailOf(subject: string, body: string): Mail | undefined {
  const mail = { subject: subject.trim(), body: body.trim() };
  if (!mail.subject && !mail.body) return null;
  return mail.subject && mail.body ? mail : undefined;
}

// ------------------------------------------------ answers, as in apps/gpr

export const visibleQuestions = (
  fields: Question[],
  values: Values | Row
): Question[] =>
  fields.filter((f) =>
    (f.when ?? []).every((w) => w.is.includes(String(values[w.field] ?? '')))
  );

/** Dates are typed as they are stored; this says what is wrong with one. */
export const isStoredDate = (v: string): boolean =>
  !v || v === UNKNOWN || /^\d{4}(-\d{2}(-\d{2})?)?$/.test(v);

/** Whether every date of the draft can be read. */
export const datesReadable = (
  fields: Question[],
  values: Values | Row
): boolean =>
  fields.every((f) => {
    const v = values[f.key];
    if (Array.isArray(v))
      return v.every((row) => datesReadable(f.fields ?? [], row));
    return f.type !== 'date' || isStoredDate((v ?? '').trim());
  });
