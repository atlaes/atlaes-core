/**
 * Every wording of the Kontenklärung in one place: the German reply to the
 * pension office and the drafts for the client. DRAFTS, to be confirmed by
 * ATLAES, except where marked "word for word" (handover v1.2). Nothing here
 * is sent by itself: staff read and send each text. Pure.
 */
import type { Activity, ActivityKind, PeriodAnswer, Span } from './rules';

// ------------------------------------------------- German reply (drafts)

/** Word for word; only with the client's explicit statement. */
export const NO_EVIDENCE_DE =
  'Für diesen Zeitraum liegen unserem Mandanten keine Nachweise mehr vor.';

const KINDS_DE: Record<ActivityKind, string> = {
  employment: 'Beschäftigung',
  self_employment: 'Selbständige Tätigkeit',
  school: 'Schulbesuch',
  vocational_training: 'Berufsausbildung',
  university: 'Studium',
  unemployment: 'Arbeitslosigkeit',
  illness: 'Krankheit',
  maternity: 'Schwangerschaft/Mutterschaft',
  parenting: 'Kindererziehung',
  care: 'Pflege eines Angehörigen',
  service: 'Wehr- oder Zivildienst',
  other: 'Sonstige Zeit',
};

/** "2013", "03/2013" or "04.03.2013": as exact as the client was. */
export function dateDe(d: string): string {
  const [y, m, day] = d.split('-');
  return day ? `${day}.${m}.${y}` : m ? `${m}/${y}` : y;
}
const spanDe = (s: Span) => `${dateDe(s.from)} bis ${dateDe(s.to)}`;

const regions = new Intl.DisplayNames(['de'], { type: 'region' });
export function countryDe(code: string): string {
  try {
    return regions.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Words of the client are in English. They stand in the draft in brackets
 * until staff put them into German; such a draft cannot be approved.
 */
const translate = (words: string) =>
  `[ÜBERSETZEN: ${words.trim().replace(/[[\]]/g, '')}]`;
export const untranslated = (text: string): boolean => /[[\]]/.test(text);

export function activityDe(a: Activity): string {
  const when = a.to
    ? spanDe({ from: a.from, to: a.to })
    : `ab ${dateDe(a.from)} (Ende nicht bekannt)`;
  const where = [a.institution, a.address, countryDe(a.country)]
    .map((v) => v?.trim())
    .filter(Boolean)
    .join(', ');
  return `– ${when}${a.approximate ? ' (ungefähre Angabe)' : ''}: ${KINDS_DE[a.kind]}, ${where}${a.notes?.trim() ? `. ${translate(a.notes)}` : ''}`;
}

export function intervalDe(i: {
  from: string;
  to: string;
  activities: Activity[];
  explanation: string | null;
  noEvidence: boolean;
}): string {
  return [
    `Zeitraum ${spanDe(i)}:`,
    ...[...i.activities]
      .sort((a, b) => a.from.localeCompare(b.from))
      .map(activityDe),
    i.explanation?.trim() ? translate(i.explanation) : null,
    i.noEvidence ? NO_EVIDENCE_DE : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Something more about a period the office has our answer for already.
 * `documents`: there are new ones to choose, which are the answer then.
 */
export const supplementDe = (
  i: Span & { noEvidence: boolean; documents: boolean }
): string =>
  [
    `Zeitraum ${spanDe(i)}:`,
    'Ergänzend zu unserer bisherigen Stellungnahme teilen wir Ihnen mit:',
    i.noEvidence ? NO_EVIDENCE_DE : i.documents ? null : '[ERGÄNZEN]',
  ]
    .filter(Boolean)
    .join('\n');

/**
 * What goes with the text of a period: written by the platform from the
 * documents staff chose, so that it never names others. Null without any.
 */
export function attachedDe(fileNames: string[]): string | null {
  if (!fileNames.length) return null;
  return [
    fileNames.length === 1
      ? 'Folgender Nachweis zu diesem Zeitraum ist beigefügt:'
      : 'Folgende Nachweise zu diesem Zeitraum sind beigefügt:',
    ...fileNames.map((n) => `– ${n.replace(/\s+/g, ' ').trim()}`),
  ].join('\n');
}

/** Says that something is enclosed, in any of the usual ways. */
export const saysAttached = (german: string): boolean =>
  /beigef[üu]gt|beigelegt|beiliegend|\banbei\b|lieg(t|en) bei\b|f[üu]gen wir\b[^.]*\bbei\b|\bin der anlage|\bals anlage/i.test(
    german
  );

export function periodDe(p: {
  from: string;
  to: string;
  label: string | null;
  answer: PeriodAnswer | null;
  correctedFrom: string | null;
  correctedTo: string | null;
  comment: string | null;
}): string {
  const head = `Beitragszeit ${spanDe(p)}${p.label ? ` (${p.label.replace(/[[\]]/g, '')})` : ''}:`;
  const said =
    p.answer === 'confirmed'
      ? 'Die gespeicherten Daten sind zutreffend.'
      : p.answer === 'corrected'
        ? `Nach Angabe unseres Mandanten lautet der zutreffende Zeitraum ${spanDe({ from: p.correctedFrom!, to: p.correctedTo! })}.`
        : 'Unser Mandant kann diese Zeit nicht sicher bestätigen.';
  return [head, said, p.comment?.trim() ? translate(p.comment) : null]
    .filter(Boolean)
    .join('\n');
}

/** The whole reply, for the portal's text field or a letter. */
export function replyDe(input: {
  name: string;
  vsnr: string | null;
  letterDate: string | null;
  items: string[];
}): string {
  return [
    `Kontenklärung${input.vsnr ? `, Versicherungsnummer ${input.vsnr}` : ''}, ${input.name}`,
    'Sehr geehrte Damen und Herren,',
    `zu Ihrer Anfrage zum Versicherungsverlauf${input.letterDate ? ` vom ${dateDe(input.letterDate)}` : ''} teilen wir Ihnen Folgendes mit:`,
    ...input.items,
    'Mit freundlichen Grüßen',
  ].join('\n\n');
}

// ----------------------------------------------------- client (drafts)

/** The card in the account. */
export const REQUEST_TITLE = 'Questions about your insurance record';
export const REQUEST_TEXT =
  'The German pension office has questions about your insurance record. Please check the periods in your record and tell us what you did in the periods the office asks about.';
export const REQUEST_BUTTON = 'Answer the questions';

/** For staff to change and send, with the start and with later questions. */
export const askDraft = {
  subject: 'Questions about your German insurance record',
  body: [
    'The German pension office is working on your refund application and has questions about your insurance record.',
    'Please sign in to your account. There you see the part of the record it is about, and you can tell us in English what you did in each period. If you have documents for a period, you can add them there. They are optional unless we ask for a specific document.',
    'Your refund application continues in the meantime.',
  ].join('\n\n'),
};

/** How the reply is called in the e-mail that it was forwarded. */
export const REPLY_LABEL = 'answers about your insurance record';
export const FORM_LABEL = 'signed insurance record form (A0111)';

// ------------------------------------------ Feststellungsbescheid (drafts)

/** The file in the client's account. */
export const DECISION_TITLE = 'Decision about your insurance record';
export const DECISION_REASON =
  'The pension office decided about the insurance record (Feststellungsbescheid)';

/** For staff to change and send when the clarification is complete. */
export const decisionDraft = {
  subject: 'The clarification of your insurance record is complete',
  body: [
    'The German pension office has completed the clarification of your insurance record. You can find its decision in your account.',
    'Processing of your refund application continues. We will be in touch when there is news.',
    'You do not need to approve anything. If something in the decision does not look right to you, please tell us in your account.',
  ].join('\n\n'),
};
