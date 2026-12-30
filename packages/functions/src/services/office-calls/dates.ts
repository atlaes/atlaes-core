/**
 * All dates of a case next to each other (handover v1.2 ch. 04): each with
 * who it belongs to, where it comes from and what ends it, and how much of
 * the six months has passed. Pure.
 */

import {
  addCalendarMonths,
  diffDays,
  type IsoDate,
} from '../client-updates/schedule';

export const SIX_MONTHS = 6;

export interface Elapsed {
  postedOn: IsoDate;
  sixMonthsOn: IsoDate;
  /** Whole calendar months since the posting. */
  months: number;
  /** Of the six months, goes on above 100. */
  percent: number;
}

/**
 * Calendar months, a missing day counts as the month's last one: posted on
 * 31 August, the six months end on 28 February. Month 1 is 17 %, month 7
 * is 117 %.
 */
export function elapsedOf(
  postedOn: IsoDate | null,
  today: IsoDate
): Elapsed | null {
  if (!postedOn) return null;
  let months = 0;
  while (addCalendarMonths(postedOn, months + 1) <= today) months += 1;
  const from = addCalendarMonths(postedOn, months);
  const to = addCalendarMonths(postedOn, months + 1);
  const part = Math.max(0, diffDays(from, today) / diffDays(from, to));
  return {
    postedOn,
    sixMonthsOn: addCalendarMonths(postedOn, SIX_MONTHS),
    months,
    percent: Math.round(((months + part) / SIX_MONTHS) * 100),
  };
}

export type CaseDateKind =
  | 'office_call'
  | 'client_update'
  | 'client_reply'
  | 'formal_deadline';
export type CaseDateLevel = 'normal' | 'amber' | 'red';

export interface CaseDate {
  kind: CaseDateKind;
  label: string;
  dueDate: IsoDate;
  time: string | null;
  owner: string | null;
  /** Where the date comes from. */
  evidence: string;
  /** What ends it; nothing else does. */
  endsWhen: string;
  overdue: boolean;
  level: CaseDateLevel;
  note: string | null;
}

export interface CaseDatesInput {
  today: IsoDate;
  calls: {
    label: string;
    dueDate: IsoDate;
    time: string | null;
    agreed: boolean;
    owner: string | null;
    reason: string | null;
  }[];
  promise: {
    dueDate: IsoDate;
    owner: string | null;
    lastSent: IsoDate | null;
  } | null;
  clientTask: { text: string; dueDate: IsoDate } | null;
  deadlines: {
    label: string;
    dueDate: IsoDate;
    owner: string | null;
    evidence: string;
    endsWhen?: string;
  }[];
}

/** An urgent risk that is not a date (handover: "reserve red for…"). */
export interface CaseWarning {
  kind: 'rejection';
  label: string;
  /** Of the letter, else when it came in. */
  date: IsoDate;
  endsWhen: string;
  note: string | null;
}

/**
 * A rejection on file is red until the case is closed, the letter turns out
 * to grant the refund, or a refund decision comes after it. Marking the
 * letter as handled does not end it: the refund is still refused.
 */
export function rejectionWarning(i: {
  rejections: { date: IsoDate; receivedAt: Date; granted: boolean }[];
  /** The latest refund decision recorded on the case. */
  decisionAt: Date | null;
  closed: boolean;
  /** A verified objection deadline is among the dates. */
  hasDeadline: boolean;
}): CaseWarning[] {
  const [last] = i.rejections
    .filter((r) => !r.granted)
    .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
  if (!last || i.closed || (i.decisionAt && i.decisionAt > last.receivedAt))
    return [];
  return [
    {
      kind: 'rejection',
      label: 'The pension office rejected the application',
      date: last.date,
      endsWhen: 'A refund decision is recorded or the case is closed',
      note: i.hasDeadline
        ? null
        : 'No verified objection deadline is on file. Ask the law firm for it.',
    },
  ];
}

/** Soonest first. */
export function caseDates(i: CaseDatesInput): CaseDate[] {
  const firstCall = i.calls.map((c) => c.dueDate).sort()[0] ?? null;
  const out: CaseDate[] = [
    ...i.calls.map((c) => ({
      kind: 'office_call' as const,
      label: c.label,
      dueDate: c.dueDate,
      time: c.time,
      owner: c.owner,
      evidence: c.agreed
        ? 'Agreed with the pension office'
        : (c.reason ?? 'Planned call'),
      endsWhen: 'The call is logged',
      level: 'normal' as const,
      note: null,
    })),
    ...(i.promise
      ? [
          {
            kind: 'client_update' as const,
            label: 'News promised to the client',
            dueDate: i.promise.dueDate,
            time: null,
            owner: i.promise.owner,
            evidence: i.promise.lastSent
              ? `Last update sent ${i.promise.lastSent}`
              : 'First update after the posting',
            endsWhen: 'The client update is sent',
            level: 'normal' as const,
            note: null,
          },
        ]
      : []),
    ...(i.clientTask
      ? [
          {
            kind: 'client_reply' as const,
            label: `Expected from the client: ${i.clientTask.text}`,
            dueDate: i.clientTask.dueDate,
            time: null,
            owner: 'Client',
            evidence: 'Open task in the client’s account',
            endsWhen: 'The client uploads the documents',
            // A routine delay, not a danger to the claim.
            ...(firstCall && i.clientTask.dueDate > firstCall
              ? {
                  level: 'amber' as const,
                  note: 'The client’s answer is expected after the date with the pension office. Tell the office, or agree a later date.',
                }
              : { level: 'normal' as const, note: null }),
          },
        ]
      : []),
    ...i.deadlines.map((d) => ({
      kind: 'formal_deadline' as const,
      label: d.label,
      dueDate: d.dueDate,
      time: null,
      owner: d.owner,
      evidence: d.evidence,
      endsWhen:
        d.endsWhen ??
        'The answer is with the office, or the deadline is lifted',
      level: 'red' as const,
      note:
        d.dueDate < i.today
          ? 'This formal deadline was missed or has passed. Check at once whether the answer was sent in time.'
          : 'Formal deadline: never moves with the other dates.',
    })),
  ].map((d) => ({ ...d, overdue: d.dueDate < i.today }));
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}
