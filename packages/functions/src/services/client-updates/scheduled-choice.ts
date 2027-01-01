/**
 * Which scheduled update fits the case today, and whether a draft that is
 * already there still does (handover v1.2 ch. 04, launch tasks 73 and 74).
 * Pure: no clock, no database.
 *
 * Order: money or decision without the other, then the caller's news, then
 * an unanswered call, then other news, then the text of the schedule. From
 * the third update without news the three texts of the rotation take turns.
 * The turn follows from what was SENT, so opening, saving, discarding or a
 * failed send never moves it on.
 */

import type {
  ClientUpdateTemplate,
  NextOfficeAction,
} from '../../drizzle/schema/client-updates';
import {
  draftProblem,
  supportedScheduled,
  templateProblem,
  WAITING,
  type TemplateFacts,
} from './applicable-templates';
import {
  DECISION_TEXTS,
  FUNDS_TEXTS,
  INTERIM_TEXTS,
  ROTATION,
  UPDATE_TEXTS,
} from './emails/update-texts';
import type { Interim } from './interim';
import { promisedDates } from './promise';
import { datesIn } from './promise-text';
import {
  addDays,
  formatLongDate,
  FORTNIGHTLY_INTERVAL_DAYS,
  isBerlinWorkingDay,
  isDraftDue,
  isFortnightlyPhase,
  type IsoDate,
} from './schedule';
import { saysWaiting } from './send-checks';
import { selectScheduledTemplate } from './templates';

/** While one item is missing, the client hears from us within a week. */
export const INTERIM_INTERVAL_DAYS = 7;
/** Working days before an update is due to plan the action it has to name. */
export const PLAN_ACTION_WORKING_DAYS = 5;

/**
 * Days until the next update, if fewer than usual; null: the usual interval.
 * A week while one item is missing. After the text about a complaint (M6A)
 * two weeks, also before six months: it tells the client "from now on … at
 * least every two weeks".
 */
export function intervalLimit(
  f: Pick<TemplateFacts, 'interim' | 'sent'>
): number | null {
  const told = f.sent.some((t) =>
    INTERIM_TEXTS.includes(t as ClientUpdateTemplate)
  );
  return f.interim === 'funds' ||
    f.interim === 'decision' ||
    (f.interim === 'unclear' && told)
    ? INTERIM_INTERVAL_DAYS
    : f.sent.includes('M6A')
      ? FORTNIGHTLY_INTERVAL_DAYS
      : null;
}

export function nextInRotation(f: TemplateFacts): ClientUpdateTemplate {
  const last = ROTATION.indexOf(
    f.sent.find((t) =>
      ROTATION.includes(t as ClientUpdateTemplate)
    ) as ClientUpdateTemplate
  );
  const order = [1, 2, 3].map((n) => ROTATION[(last + n) % ROTATION.length]);
  return (
    order.find((t) => !templateProblem(t, { ...f, decisionWaiting: false })) ??
    order[0]
  );
}

/** The text for the next scheduled update; null: none of them is true. */
export function chooseScheduled(
  f: TemplateFacts,
  i: { scheduledSent: number; said: boolean }
): ClientUpdateTemplate | null {
  if (f.interim === 'funds' || f.interim === 'decision') {
    const [first, further] =
      f.interim === 'funds' ? FUNDS_TEXTS : DECISION_TEXTS;
    return (f.told ? f.told.includes(f.interim) : f.sent.includes(first))
      ? further
      : first;
  }
  if (f.interim === 'unclear' || f.decisionOnFile) return null;
  if (!i.said && f.missedCall) return 'CALL_MISSED';
  const usual = selectScheduledTemplate({
    submissionDate: f.submissionDate!,
    today: f.today,
    scheduledUpdatesSent: i.scheduledSent,
  });
  if (usual === 'M1' || usual === 'M2') return supportedScheduled(usual, f);
  return i.said || f.news ? usual : nextInRotation(f);
}

const AHEAD_LABEL: Partial<Record<NextOfficeAction['type'], string>> = {
  // "Senior review of the case …" does not follow "We'll".
  senior_review: 'review your application and the follow-up so far',
};

/** The next step with the office that is still ahead; an overdue one is not. */
export function actionAhead(
  action: NextOfficeAction | null,
  today: IsoDate
): { date: IsoDate; what: string } | null {
  const [next] = [action, action?.plannedCall]
    .flatMap((a) => (a && a.status !== 'done' && a.dueDate >= today ? [a] : []))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  if (!next) return null;
  const label = next.label.trim().replace(/\.$/, '');
  return {
    date: next.dueDate,
    what:
      AHEAD_LABEL[next.type] ?? label.charAt(0).toLowerCase() + label.slice(1),
  };
}

export interface Outdated {
  /** What changed: one confirmation covers one change. */
  key: string;
  reason: string;
}

const NO_CORRESPONDENCE = /haven't received any further correspondence/i;
export const saysNoLetters = (body: string): boolean =>
  NO_CORRESPONDENCE.test(body.replace(/[’‘]/g, "'"));

/** The texts that name the next step with the office and its date. */
const NAMES_STEP: ClientUpdateTemplate[] = [
  ...UPDATE_TEXTS.filter((t) => !INTERIM_TEXTS.includes(t)),
  'M3_ONWARD',
  'M6_ONWARD',
];

/** The days on which the text says that we follow up with the office. */
export function statedFollowUps(body: string, today: IsoDate): IsoDate[] {
  const out = new Set<IsoDate>();
  for (const sentence of body
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|\n+/)) {
    const step =
      (/\bfollow[- ]?ups?\b/i.test(sentence) &&
        !/\b(?:with|to) you\b/i.test(sentence)) ||
      // "We'll call the office again by …", not "We'll write again by …".
      (/\bwe(?:'ll| will)\b/i.test(sentence) &&
        /\b(?:office|DRV|call|phone|chase|remind)\b/i.test(sentence) &&
        !/\byou\b/i.test(sentence));
    if (!step) continue;
    const ahead = /\b(?:next|will|again|is|have|scheduled|planned)\b|'ll\b/i;
    const promised = promisedDates(sentence);
    for (const d of datesIn(sentence, today)) {
      const [iso] = d.isos;
      if (!iso || d.loose || d.isos.some((x) => promised.includes(x))) continue;
      // "Our last follow-up was on 3 May" is history.
      if (iso < today && !ahead.test(sentence)) continue;
      out.add(iso);
    }
  }
  return [...out];
}

/**
 * The text names another follow-up than the one that is planned. Every such
 * day is in the key and the reason: who confirms them has seen them all, and
 * one more needs a new confirmation.
 */
export function followUpReason(
  draft: { templateKey: string | null; body: string; statedAction?: string },
  f: Pick<TemplateFacts, 'today'>,
  action: { date: IsoDate } | null
): Outdated | null {
  if (!NAMES_STEP.includes(draft.templateKey as ClientUpdateTemplate))
    return null;
  const now = action ? formatLongDate(action.date) : null;
  const { statedAction } = draft;
  const days = [
    ...(statedAction && draft.body.includes(statedAction)
      ? [statedAction]
      : []),
    ...statedFollowUps(draft.body, f.today).map(formatLongDate),
  ].filter((d) => d !== now);
  if (!days.length) return null;
  const wrong = [...new Set(days)].sort(
    (a, b) => Date.parse(`${a} UTC`) - Date.parse(`${b} UTC`)
  );
  const named = wrong.join(' and ');
  return {
    key: `action:${wrong.join(',')}:${now ?? 'none'}`,
    reason: now
      ? `The next step with the pension office is planned for ${now}, not ${named}.`
      : wrong.length > 1
        ? `The steps named for ${named} have passed, were removed or are not planned.`
        : `The step named for ${named} has passed, was removed or is not planned.`,
  };
}

/** Words that do not say what is done: "We'll … by 3 May". */
const NO_STEP =
  /^(?:we|i|ll|will|shall|by|on|the|our|your|next|step|is|for|and|or|at|latest|to|do|this|it|a|an|in)$/;

export const NEXT_STEP_MISSING =
  'After six months every update has to name our next step with the pension office and its date, and this text does not: write what we will do and by which date, then send it';

/**
 * Decision 311: from six months a recurring update names the next step and
 * its date. A day ahead that is not our next update, in a sentence that says
 * what happens then. Whether it is the planned day: `followUpReason`.
 */
export function nextStepProblem(
  draft: { templateKey: string | null; body: string },
  f: Pick<TemplateFacts, 'today' | 'submissionDate' | 'interim'>
): string | null {
  if (
    !NAMES_STEP.includes(draft.templateKey as ClientUpdateTemplate) ||
    f.interim ||
    !f.submissionDate ||
    !isFortnightlyPhase(f.submissionDate, f.today)
  )
    return null;
  const named = draft.body
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|\n+/)
    .some((sentence) => {
      const promised = promisedDates(sentence);
      const days = datesIn(sentence, f.today).filter(
        (d) =>
          !d.loose &&
          d.isos.some((iso) => iso >= f.today && !promised.includes(iso))
      );
      if (!days.length) return false;
      const rest = days.reduce((s, d) => s.replace(d.written, ' '), sentence);
      return (rest.toLowerCase().match(/\p{L}+/gu) ?? []).some(
        (w) => !NO_STEP.test(w)
      );
    });
  return named ? null : NEXT_STEP_MISSING;
}

/** Why an open draft no longer matches what is on file; null: it does. */
export function outdatedReason(
  draft: { templateKey: string | null; body: string; statedAction?: string },
  f: TemplateFacts,
  action: { date: IsoDate } | null
): Outdated | null {
  const t = draft.templateKey as ClientUpdateTemplate;
  const waiting = WAITING.includes(t) || saysWaiting(draft.body);
  const interim = INTERIM_TEXTS.includes(t);
  if (
    (f.interim === 'funds' && t === 'F1_FUNDS') ||
    (f.interim === 'decision' && t === 'F2_DECISION')
  )
    if (f.told?.includes(f.interim))
      return {
        key: `told:${f.interim}`,
        reason:
          'The client has read this news in another message already. Each piece of good news is announced once.',
      };
  switch (f.interim) {
    case 'funds':
      if (!FUNDS_TEXTS.includes(t) && (waiting || interim))
        return {
          key: 'funds',
          reason:
            'The refund has arrived at the law firm. Only the decision letter is still missing.',
        };
      break;
    case 'decision':
      if (!DECISION_TEXTS.includes(t) && (waiting || interim))
        return {
          key: 'decision',
          reason:
            'The decision has been checked and published. Only the money is still missing.',
        };
      break;
    case 'unclear':
      if (waiting || interim)
        return {
          key: 'unclear',
          reason:
            'A decision or a payment is on file, but it is not settled what the client can be told. Check "Funds received" first.',
        };
      break;
    default:
      if (interim)
        return {
          key: 'gone',
          reason:
            'The decision or payment this text tells about is no longer open on this case.',
        };
  }
  if (t === 'CALL_MISSED' && !f.missedCall && !f.interim)
    return {
      key: 'call',
      reason: 'The unanswered call is no longer the latest news.',
    };
  if (f.heard && saysNoLetters(draft.body))
    return {
      key: 'heard',
      reason:
        'A letter or a reply came since our last update, and this text says that none did.',
    };
  return followUpReason(draft, f, action);
}

/** An untouched scheduled draft the engine writes again. */
export const mustRewrite = (
  draft: Parameters<typeof outdatedReason>[0],
  f: TemplateFacts,
  action: { date: IsoDate } | null
): boolean => {
  const t = draft.templateKey as ClientUpdateTemplate;
  return (
    !!outdatedReason(draft, f, action) ||
    !!draftProblem(t, f) ||
    // News takes the place of a text that says there is none.
    (!!f.news && (ROTATION.includes(t) || t === 'CALL_MISSED'))
  );
};

/** From when staff have to act so that the next update can be written. */
export function updatePrompts(i: {
  submissionDate: IsoDate | null;
  due: IsoDate | null;
  interim: Interim;
  action: { date: IsoDate } | null;
  today: IsoDate;
}): { planAction: IsoDate | null; noText: IsoDate | null } {
  const none = { planAction: null, noText: null };
  if (!i.submissionDate || !i.due) return none;
  if (i.interim === 'unclear')
    return isDraftDue(i.due, i.today) ? { ...none, noText: i.due } : none;
  if (
    i.interim ||
    i.action ||
    !isFortnightlyPhase(i.submissionDate, i.due > i.today ? i.due : i.today)
  )
    return none;
  let from = i.due;
  for (let n = 0; n < PLAN_ACTION_WORKING_DAYS; ) {
    from = addDays(from, -1);
    if (isBerlinWorkingDay(from)) n += 1;
  }
  return i.today >= from ? { ...none, planAction: from } : none;
}
