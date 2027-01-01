/**
 * What the full-screen review of a DRV letter shows, apart from React.
 * Tested in packages/functions/src/utils/letter-review-rules.test.ts (this
 * app has no test runner), so import types only.
 */
import type {
  Evidence,
  FactField,
  FactView,
  LetterBadge,
  LetterReading,
  LetterReview,
  RequestItem,
} from './letter-review-api';

export type Tone = 'neutral' | 'info' | 'wait' | 'good' | 'bad';

export const KIND_LABELS: Record<string, string> = {
  refund_decision: 'Refund decision',
  rejection: 'Rejection',
  document_request: 'Request for documents',
  reminder: 'Reminder',
  transfer_notice: 'Transfer to another office',
  insurance_record: 'Insurance record',
  clarification_decision: 'Decision on the insurance record',
  waiting_period_info: 'Information on the waiting period',
  refund_information: 'Information about the refund',
  no_insurance_found: 'No insurance found',
  other: 'Something else',
};

export const STATE_LABELS: Record<string, string> = {
  incoming_request: 'The office asks for something',
  notice: 'The office informs or decides',
  completed_response: 'A completed form or answer',
  blank_form: 'A blank form',
  unclear: 'Not clear',
};

export const PERSON_LABELS: Record<string, string> = {
  client: 'Client',
  spouse: 'Spouse',
  late_spouse: 'Late spouse',
  child: 'Child',
  unknown: 'Not clear for whom',
};

/** In the order of the screen. The case is confirmed apart from these. */
export const FACT_LABELS: Record<Exclude<FactField, 'case'>, string> = {
  kind: 'Kind of letter',
  state: 'What it is',
  deadline: 'Answer by',
  office: 'Pension office',
  requests: 'What the office asks for',
  issue_date: 'Date of the letter',
  reply_date: 'We answered on',
};

type FormatDate = (iso: string) => string;

export const requestText = (r: RequestItem): string =>
  `${r.item} (${[
    PERSON_LABELS[r.person] ?? r.person,
    r.mandatory ? 'required' : 'optional',
    ...r.needs,
  ].join(', ')})`;

/** The value as staff read it. */
export function factText(
  field: FactField,
  value: unknown,
  date: FormatDate
): string {
  if (field === 'requests') {
    const list = (value as RequestItem[] | null) ?? [];
    return list.length ? list.map(requestText).join('; ') : 'Nothing';
  }
  if (typeof value !== 'string' || !value)
    return field === 'reply_date' ? 'Not entered' : 'Not in the letter';
  if (field === 'kind') return KIND_LABELS[value] ?? value;
  if (field === 'state') return STATE_LABELS[value] ?? value;
  if (field === 'office' || field === 'case') return value;
  return date(value);
}

export const factOf = (
  review: Pick<LetterReview, 'facts'>,
  field: FactField
): FactView | undefined => review.facts.find((f) => f.field === field);

/** What counts now: the decision of a person, else what was read. */
export const currentValue = (f: FactView | undefined): unknown =>
  f?.decided ? f.decided.value : (f?.suggested ?? null);

/**
 * What the platform reads, beside a confirmed value that differs from it;
 * null: nothing to show. A person decides, the value does not change.
 */
export function otherReading(f: FactView, date: FormatDate): string | null {
  if (!f.decided || f.field === 'reply_date' || f.field === 'case') return null;
  const read = factText(f.field, f.suggested, date);
  return read === factText(f.field, f.decided.value, date) ? null : read;
}

/** Where in the letter a read value stands. */
export function evidenceOf(
  field: FactField,
  reading: LetterReading | null
): Evidence[] {
  if (!reading) return [];
  const one = (e: Evidence | null) => (e ? [e] : []);
  if (field === 'kind') return one(reading.kindEvidence);
  if (field === 'office') return one(reading.officeEvidence);
  if (field === 'deadline') return reading.deadlines;
  if (field === 'requests') return reading.requests;
  return [];
}

/** What the reading found and could not turn into a value. */
export function readingHints(
  reading: LetterReading | null,
  claimOffice: string | null
): string[] {
  if (!reading) return [];
  const out: string[] = [];
  for (const d of reading.deadlines) {
    if (d.period && !d.date)
      out.push(
        `Page ${d.page} gives a period (“${d.period}”) without a date${
          d.for === 'objection' ? ' for an objection' : ''
        }. A person has to check when it starts.`
      );
    else if (d.for === 'objection')
      out.push(`Page ${d.page} names a date for an objection.`);
  }
  if (reading.receivingOffice)
    out.push(
      `The letter says the case goes to ${reading.receivingOffice}. Check it, then change the office on the claim.`
    );
  if (claimOffice && reading.office && claimOffice !== reading.office)
    out.push(`On the claim the office is ${claimOffice}.`);
  return out;
}

// ------------------------------------------------------------------ states

/** Not read so far, and the platform has a try left. */
export const readAgainLater = (
  review: Pick<LetterReview, 'translation' | 'pages'>
): boolean =>
  review.translation.status === 'waiting' &&
  !!review.translation.error &&
  !review.pages.length;

/**
 * No text at all (a picture is none), and no reading on its way: a person
 * records that they read the original, rule or not. Without it the letter
 * cannot be dismissed. A letter from before translations (no status) only
 * while it has no case.
 */
export const wantsPersonToRead = (
  review: Pick<LetterReview, 'translation' | 'original' | 'pages'>,
  hasCase: boolean
): boolean => {
  const { status } = review.translation;
  if (review.original?.outcome === 'checked') return false;
  if (readAgainLater(review)) return true;
  return (
    (!!status || !hasCase) &&
    status !== 'waiting' &&
    status !== 'running' &&
    !review.pages.some((p) => p.readable)
  );
};

/** The state of the translation and of the check, for the banner. */
export function originalNotice(
  review: Pick<LetterReview, 'translation' | 'original' | 'pages'>
): { tone: Tone; text: string } {
  const { translation: t, original: o } = review;
  if (!t.status)
    return {
      tone: 'neutral',
      text: 'This letter came in before translations. Read the original.',
    };
  if (o?.outcome === 'checked')
    return { tone: 'good', text: 'A German reader checked the original.' };
  if (t.status === 'done')
    return {
      tone: 'info',
      text: 'Machine translation, for staff only. The German original counts.',
    };
  if (o?.outcome === 'legible_copy')
    return {
      tone: 'bad',
      text: 'Part of the letter cannot be read. Ask the client for a legible copy.',
    };
  const unread = !review.pages.length;
  if (readAgainLater(review))
    return {
      tone: 'wait',
      text: `The platform could not read this letter yet and tries again by itself. ${
        t.checkRequired
          ? 'A German reader can check the original now; the letter cannot be closed before.'
          : 'Read the original.'
      }`,
    };
  if (t.status === 'waiting' || t.status === 'running')
    return {
      tone: 'wait',
      text: `${
        unread ? 'The letter is being read.' : 'The translation is being made.'
      }${t.checkRequired ? ' The letter cannot be closed before.' : ''}`,
    };
  const why = unread
    ? 'The platform could not read this letter.'
    : t.status === 'off'
      ? 'There is no translation: it is turned off.'
      : t.status === 'incomplete'
        ? 'The translation is not complete.'
        : 'The letter could not be translated.';
  if (!t.checkRequired)
    return {
      tone: unread ? 'wait' : 'neutral',
      text: `${why} Read the original.`,
    };
  return {
    tone: 'wait',
    text: `${why} A German reader has to check the original before the letter can be closed.`,
  };
}

/** On the card in the queue. */
export function badges(
  reading: LetterBadge | null,
  open: boolean,
  date: FormatDate
): { tone: Tone; text: string }[] {
  if (!reading || !open) return [];
  const out: { tone: Tone; text: string }[] = [];
  if (reading.deadline)
    out.push({
      tone: reading.deadlineConfirmed ? 'bad' : 'wait',
      text: `Answer by ${date(reading.deadline)}${
        reading.deadlineConfirmed ? '' : ' (read, not confirmed)'
      }`,
    });
  if (reading.original === 'needed')
    out.push({ tone: 'wait', text: 'German reader needed' });
  if (reading.original === 'legible_copy')
    out.push({ tone: 'bad', text: 'Legible copy needed' });
  if (reading.original === 'translating')
    out.push({ tone: 'info', text: 'Being translated' });
  return out;
}

interface CaseFacts {
  case: { claimId: string } | null;
  knownCase: unknown;
  matchMethod: string | null;
}

/** Whether a person confirmed whose letter it is. */
export function caseState(
  l: CaseFacts,
  review: Pick<LetterReview, 'facts'>
): 'confirmed' | 'proposed' | 'none' {
  if (!l.case) return l.knownCase ? 'proposed' : 'none';
  if (l.matchMethod === 'admin') return 'confirmed';
  return factOf(review, 'case')?.decided?.value === l.case.claimId
    ? 'confirmed'
    : 'proposed';
}

/** What is still open on the letter, always in sight. */
export function openItems(
  l: CaseFacts & {
    status: string;
    channel: string;
    nextStepStatus: 'pending' | 'done' | null;
    reading: LetterBadge | null;
  },
  review: Pick<LetterReview, 'facts' | 'reading'>
): string[] {
  const open =
    l.status !== 'outside' &&
    (l.status === 'needs_review' || l.nextStepStatus === 'pending');
  if (!open) return [];
  const out: string[] = [];
  if (l.channel === 'client_decision')
    out.push('Verify the decision on the claim');
  else if (!l.case) out.push('File the letter to a case, or dismiss it');
  else if (caseState(l, review) === 'proposed') out.push('Confirm the case');
  if (l.reading?.original === 'needed')
    out.push('Have a German reader check the original');
  if (l.reading?.original === 'legible_copy')
    out.push('Ask for a legible copy');
  if (l.reading?.original === 'translating')
    out.push('Wait for the translation');
  for (const page of l.reading?.blankPages ?? [])
    out.push(`Look at page ${page}: no text was found on it`);
  const undecided = (field: FactField) => !factOf(review, field)?.decided;
  if (undecided('kind')) out.push('Confirm the kind of letter');
  if (review.reading?.deadlines.length && undecided('deadline'))
    out.push('Confirm the deadline');
  if (review.reading?.requests.length && undecided('requests'))
    out.push('Confirm what the office asks for');
  if (l.case && l.channel !== 'client_decision') out.push('Take the next step');
  return out;
}

/** What usually comes next for this kind of letter; a person decides. */
export function suggestedSteps(review: Pick<LetterReview, 'facts'>): string[] {
  const kind = currentValue(factOf(review, 'kind'));
  const requests = (currentValue(factOf(review, 'requests')) ??
    []) as RequestItem[];
  const required = requests.filter((r) => r.mandatory).length;
  const optional = requests.length - required;
  if (kind === 'refund_decision') return ['Record the decision'];
  if (kind === 'rejection')
    return ['Ask for an internal review', 'Check the objection deadline'];
  if (kind === 'transfer_notice')
    return ['Check the new office and change it on the claim'];
  if (kind === 'document_request' || kind === 'reminder' || requests.length)
    return [
      required
        ? `Ask the client for ${required} required item${required === 1 ? '' : 's'}`
        : 'Check what is asked for',
      ...(optional ? [`${optional} optional: send if it is there`] : []),
    ];
  return ['Read the letter and note what follows from it'];
}

// ------------------------------------------------------------------- pages

/**
 * The PDF at one page, whole page, without the viewer's thumbnails. The
 * browser's viewer cannot say where the reader scrolled to, so the page
 * buttons of the screen move both sides.
 */
export const pdfPage = (url: string, page: number) =>
  `${url.split('#')[0]}#page=${page}&view=Fit&pagemode=none`;

/** Links to the file work for five minutes; after four a new one is used. */
export const LINK_FRESH_MS = 4 * 60_000;
export const isFreshLink = (loadedAt: number, now: number) =>
  now - loadedAt < LINK_FRESH_MS;

export const clampPage = (page: number, count: number) =>
  Math.min(Math.max(1, page), Math.max(1, count));

export type Pane = 'both' | 'original' | 'translation';

/** The wide pane again: back to both. */
export const togglePane = (
  now: Pane,
  wanted: 'original' | 'translation'
): Pane => (now === wanted ? 'both' : wanted);
