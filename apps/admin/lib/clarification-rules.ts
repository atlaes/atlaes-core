/**
 * What the Kontenklärung card shows and sends. Pure; tested in
 * packages/functions/src/utils/clarification-rules.test.ts.
 */
import type {
  Clarification,
  ClarificationActivity,
  ClarificationInterval,
  ClarificationPeriod,
} from './clarifications-api';

export const ACTIVITY_LABELS: Record<string, string> = {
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
};

/** Employer, school or university; the others need none. */
export const hasPlace = (kind: string): boolean =>
  ['employment', 'school', 'vocational_training', 'university'].includes(kind);

export const CHECK_LABELS = {
  original: 'I read the original letter and the insurance record',
  record: 'The insurance record belongs to this client',
  periods: 'The periods below are the ones in the letter',
  evidence: 'The documents the office asks for are listed below',
  deadline: 'The deadline is the one in the letter',
} as const;
export type CheckKey = keyof typeof CHECK_LABELS;

export const DECISION_CHECK_LABELS = {
  customer: 'The decision is addressed to this client',
  claim: 'It belongs to this claim and to this Kontenklärung',
  type: 'It is a Feststellungsbescheid, not a decision about the refund',
  complete: 'All pages and enclosures are there and readable',
  version: 'It is the newest version of this decision',
  dates: 'I compared the periods and dates with the record',
  amounts: 'I compared the amounts; every difference is in the note',
} as const;
export type DecisionCheckKey = keyof typeof DECISION_CHECK_LABELS;

/** "2015", "03/2015" or "04.03.2015": as exact as the client was. */
export function shownDate(d: string): string {
  const [y, m, day] = d.split('-');
  return day ? `${day}.${m}.${y}` : m ? `${m}/${y}` : y;
}
export const shownSpan = (p: { fromDate: string; toDate: string }) =>
  `${shownDate(p.fromDate)} – ${shownDate(p.toDate)}`;

export function activityLine(a: ClarificationActivity): string {
  return [
    `${shownDate(a.from)} – ${a.to ? shownDate(a.to) : 'end not known'}${a.approximate ? ' (approximate)' : ''}`,
    ACTIVITY_LABELS[a.kind] ?? a.kind,
    a.institution,
    a.address,
    a.country,
    a.notes,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function periodAnswerLine(p: ClarificationPeriod): string {
  const said =
    p.answer === 'confirmed'
      ? 'The client confirmed these dates'
      : p.answer === 'corrected'
        ? `The client says: ${shownDate(p.correctedFrom ?? '')} – ${shownDate(p.correctedTo ?? '')}`
        : p.answer === 'unsure'
          ? 'The client is not sure'
          : 'No answer yet';
  return p.comment ? `${said}. “${p.comment}”` : said;
}

/** A missing file and "I have none" are two different things. */
export function evidenceLine(i: ClarificationInterval): string {
  if (i.evidence.length)
    return `${i.evidence.length} ${i.evidence.length === 1 ? 'document' : 'documents'}`;
  return i.noEvidence
    ? 'The client says that there are no documents for this period'
    : 'No document, and the client did not say that there is none';
}

export const isTranslated = (german: string): boolean =>
  !!german.trim() && !/[[\]]/.test(german);

/** As the server adds it to the reply, from the documents staff chose. */
export function attachedText(fileNames: string[]): string | null {
  if (!fileNames.length) return null;
  return [
    fileNames.length === 1
      ? 'Folgender Nachweis zu diesem Zeitraum ist beigefügt:'
      : 'Folgende Nachweise zu diesem Zeitraum sind beigefügt:',
    ...fileNames.map((n) => `– ${n.replace(/\s+/g, ' ').trim()}`),
  ].join('\n');
}

/** What "Ask again" sends. */
export function askAgainBody(
  c: Pick<Clarification, 'periods' | 'intervals' | 'officeDeadline'>,
  v: {
    reasons: Record<string, string>;
    only: Record<string, boolean>;
    questions: string;
    sign: boolean;
    dueDate: string;
    officeDeadline: string;
    mail: Clarification['askDraft'] | null;
  }
) {
  return {
    items: [...c.periods, ...c.intervals]
      .filter((i) => v.reasons[i.id]?.trim())
      .map((i) => ({
        id: i.id,
        reason: v.reasons[i.id].trim(),
        ...(v.only[i.id] ? { evidenceOnly: true } : {}),
      })),
    questionsReason: v.questions.trim() || null,
    sign: v.sign,
    dueDate: v.dueDate || null,
    // Only a new one: the old one may have passed.
    officeDeadline:
      v.officeDeadline && v.officeDeadline !== c.officeDeadline
        ? v.officeDeadline
        : null,
    mail: v.mail,
  };
}

/** Where the Kontenklärung is, in one line, and what comes next. */
export function stageOf(
  c: Pick<
    Clarification,
    'state' | 'periods' | 'intervals' | 'responses' | 'form' | 'endReason'
  >
): { tone: 'neutral' | 'wait' | 'info' | 'good'; label: string; next: string } {
  if (c.state === 'internal_review')
    return {
      tone: 'wait',
      label: 'Awaiting internal review',
      next: 'Compare the periods with the letter, then ask the client.',
    };
  if (c.state === 'with_customer')
    return {
      tone: 'info',
      label: 'Awaiting customer information',
      next: 'The client answers in the account. Enter here what they tell you on the phone or by e-mail.',
    };
  if (c.state === 'ended')
    return { tone: 'neutral', label: 'Ended', next: c.endReason ?? '' };
  const label = 'Customer response received';
  const [last] = c.responses;
  if ([...c.periods, ...c.intervals].some((i) => i.status !== 'accepted'))
    return {
      tone: 'wait',
      label,
      next: 'Check every answer and its German text.',
    };
  if (c.form.used && !c.form.signedVersion)
    return {
      tone: 'wait',
      label,
      next: 'The form has to be authorised by the client as it is now.',
    };
  if (last?.ready)
    return {
      tone: 'wait',
      label,
      next: 'The reply is approved. Submit it by hand, then record it under “Forwarded to the pension office”.',
    };
  return last?.forwardedOn
    ? {
        tone: 'good',
        label: 'Sent to the pension office',
        next: 'Waiting for the Feststellungsbescheid. The refund claim goes on.',
      }
    : { tone: 'wait', label, next: 'Approve the German reply.' };
}

/** Pages as people write them: "2, 4-6". Null: not readable. */
export function pagesFrom(text: string): number[] | null {
  const pages: number[] = [];
  for (const part of text.split(',').map((p) => p.trim())) {
    const m = /^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?$/.exec(part);
    if (!m) return null;
    const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
    if (!from || to < from) return null;
    for (let n = from; n <= to; n++) pages.push(n);
  }
  return pages.length ? pages : null;
}

export interface RecordLine {
  id?: string;
  from: string;
  to: string;
  page: string;
  /** Label of the record, or the question of the office. */
  text: string;
  evidenceRequest: string;
}
export const emptyLine = (): RecordLine => ({
  from: '',
  to: '',
  page: '',
  text: '',
  evidenceRequest: '',
});

/** What the form for the record sends; null while a date is missing. */
export function recordBody(
  scope: Clarification['scope'],
  useA0111: boolean,
  periods: RecordLine[],
  intervals: RecordLine[]
) {
  const filled = (l: RecordLine) => l.from || l.to || l.text;
  const lines = [periods.filter(filled), intervals.filter(filled)];
  if (lines.flat().some((l) => !l.from || !l.to)) return null;
  const base = (l: RecordLine) => ({
    ...(l.id ? { id: l.id } : {}),
    from: l.from,
    to: l.to,
    page: Number(l.page) || null,
  });
  return {
    scope,
    useA0111,
    periods: lines[0].map((l) => ({ ...base(l), label: l.text || null })),
    intervals: lines[1].map((l) => ({
      ...base(l),
      question: l.text || null,
      evidenceRequest: l.evidenceRequest || null,
    })),
  };
}

const EVENTS: Record<string, string> = {
  started: 'Started from the letter',
  record_saved: 'Periods of the letter saved',
  excerpt_set: 'Page of the insurance record chosen',
  checked: 'Letter checked',
  sent_to_client: 'Client asked',
  interval_answered: 'Answer about a period',
  period_answered: 'Answer about the record',
  questions_answered: 'Questions of the form answered',
  file_added: 'Document added',
  file_removed: 'Document removed',
  form_prepared: 'Form shown to the client',
  form_authorised: 'Form authorised by the client',
  submitted: 'Answers sent to us',
  submitted_by_staff: 'Answers completed by us',
  asked_again: 'Client asked again',
  signature_requested: 'Client asked to sign the form',
  item_reviewed: 'German text checked',
  reply_approved: 'Reply approved',
  decision_received: 'Feststellungsbescheid put into the account',
  discrepancy_told: 'Client says the decision is not right',
  discrepancy_settled: 'Message about the decision settled',
  ended: 'Ended',
};
const VIA: Record<string, string> = {
  phone: 'told on the phone',
  email: 'told by e-mail',
  correction: 'corrected by us',
};
export function eventLine(e: Clarification['events'][number]): string {
  return [
    `${EVENTS[e.action] ?? e.action}${e.via ? `, ${VIA[e.via] ?? e.via}` : ''}`,
    e.byClient ? 'client' : e.by,
  ]
    .filter(Boolean)
    .join(' · ');
}
