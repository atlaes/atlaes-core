/**
 * Decision 311: from six months on every recurring update says what happens
 * next and by which date. Both are fields of the draft
 * (`specificNextAction`, `actionDate`), filled in from the planned step or by
 * staff, and the text has to carry them. Words found in the text are no
 * proof: "Nothing is needed from you before 6 January" has a day too. Pure.
 */

import type { ClientUpdateTemplate } from '../../drizzle/schema/client-updates';
import type { TemplateFacts } from './applicable-templates';
import { isIsoDate } from '../payout-flow/deadlines';
import { INTERIM_TEXTS, UPDATE_TEXTS } from './emails/update-texts';
import { promisedDates } from './promise';
import {
  formatLongDate,
  isFortnightlyPhase,
  toIsoDate,
  type IsoDate,
} from './schedule';
import type { TemplateVariables } from './templates';

/** The texts that name the next step with the office and its date. */
export const NAMES_STEP: ClientUpdateTemplate[] = [
  ...UPDATE_TEXTS.filter((t) => !INTERIM_TEXTS.includes(t)),
  'M3_ONWARD',
  'M6_ONWARD',
];

export interface NextStep {
  what: string;
  date: IsoDate;
}

const isoOf = (long: string | null | undefined): IsoDate | null => {
  const at = Date.parse(`${long ?? ''} UTC`);
  return Number.isNaN(at) ? null : toIsoDate(new Date(at));
};
const plain = (s: string) => s.replace(/[’‘]/g, "'").replace(/\s+/g, ' ');

/** The stored fields, for the form of staff. */
export const storedStep = (
  variables: TemplateVariables | null
): { what: string | null; date: IsoDate | null } => ({
  what: variables?.specificNextAction?.trim() || null,
  date: isoOf(variables?.actionDate),
});

/** Whether this text has to name the next step today. */
export const needsNextStep = (
  templateKey: string | null,
  f: Pick<TemplateFacts, 'today' | 'submissionDate' | 'interim'>
): boolean =>
  NAMES_STEP.includes(templateKey as ClientUpdateTemplate) &&
  !f.interim &&
  !!f.submissionDate &&
  isFortnightlyPhase(f.submissionDate, f.today);

const HOW =
  'Fill in "What happens next" and "By" below the text and press "Put the step in the text", then send it';

export const PLAN_FIRST =
  'Plan the step with the pension office first: log a call under "DRV calls" and enter the day as "Next follow-up".';

/** Why the draft may not go out yet; null: both are there and in the text. */
export function nextStepProblem(
  draft: {
    templateKey: string | null;
    body: string;
    variables: TemplateVariables | null;
  },
  f: Pick<TemplateFacts, 'today' | 'submissionDate' | 'interim'>,
  /** The next open step with the office: the text has to name its day. */
  planned?: { date: IsoDate } | null
): string | null {
  if (!needsNextStep(draft.templateKey, f)) return null;
  const how =
    planned === undefined
      ? `${HOW}.`
      : planned
        ? `${HOW}. "By" has to be the day of the planned step with the pension office: ${formatLongDate(planned.date)}.`
        : `No open step with the pension office is planned. ${PLAN_FIRST} ${HOW}.`;
  const { what, date } = storedStep(draft.variables);
  const missing = [
    what ? null : 'what happens next',
    date ? null : 'the date of that step',
  ].filter(Boolean);
  const rule =
    'After six months every update has to say what happens next and by which date.';
  if (missing.length)
    return `${rule} Missing: ${missing.join(' and ')}. ${how}`;
  if (date! < f.today)
    return `${rule} The date of the step (${formatLongDate(date!)}) has passed. ${how}`;
  const body = plain(draft.body);
  return body.includes(plain(what!)) && body.includes(formatLongDate(date!))
    ? null
    : `${rule} The text does not say the step that is filled in ("${what}" by ${formatLongDate(date!)}). ${how}`;
}

const sentence = (v: TemplateVariables | null) =>
  v?.specificNextAction && v.actionDate
    ? `We'll ${v.specificNextAction} by ${v.actionDate}.`
    : null;
/** As the template leaves it when one of the two is not known. */
const UNFILLED = /We'll [^.\n]*\[[^\]\n]+\][^.\n]*\./;

/**
 * Staff fill in the step: the two fields, and the sentence in the text. The
 * old sentence is replaced; without one it stands before the sentence about
 * our next update. Nothing else in the text changes.
 */
export function putNextStep(
  draft: { body: string; variables: TemplateVariables | null },
  step: { what: string; date: string },
  today: IsoDate
): { body: string; variables: TemplateVariables } {
  const what = step.what.trim().replace(/\.$/, '');
  if (what.length < 3 || /[[\]{}\n]/.test(what))
    throw new Error('Invalid next step: say what happens next, in one line');
  if (!isIsoDate(step.date) || step.date < today)
    throw new Error(
      'Invalid next step: enter the date of the step, today or later'
    );
  const fields = {
    specificNextAction: what,
    actionDate: formatLongDate(step.date),
  };
  const now = sentence(fields)!;
  const old = sentence(draft.variables);
  const { body } = draft;
  const put = () => {
    if (body.includes(now)) return body;
    if (old && body.includes(old)) return body.replace(old, () => now);
    if (UNFILLED.test(body)) return body.replace(UNFILLED, () => now);
    const paragraphs = body.split(/\n\n/);
    const at = paragraphs.findIndex((p) => promisedDates(p).length > 0);
    paragraphs.splice(at < 0 ? Math.min(1, paragraphs.length) : at, 0, now);
    return paragraphs.join('\n\n');
  };
  return { body: put(), variables: { ...draft.variables, ...fields } };
}
