/**
 * When an unfinished application gets a reminder (handover v1.2 ch. 03,
 * 03-9). Pure. At most two per application: some hours, and some days, after
 * the client's last own step. A new step moves what is still to come; it
 * gives no third e-mail.
 */
import { berlinDay } from './identity-window-rules';

const HOUR = 3_600_000;

export const REMINDER_KINDS = [
  'application_first',
  'application_second',
] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

export interface ReminderTimes {
  firstHours: number;
  secondDays: number;
  /** YYYY-MM-DD; null: no reminder is sent. */
  startsOn: string | null;
}

export interface ReminderFacts extends ReminderTimes {
  /** Null: created, but the client has not begun. No reminder. */
  activityAt: Date | null;
  sent: Partial<Record<ReminderKind, Date>>;
  /** By the client's stop link, on any of their applications. */
  stoppedAt: Date | null;
  pausedAt: Date | null;
  resumedAt: Date | null;
}

/**
 * A reminder that could not go out at its time (job down, contact paused) is
 * out of date after a day and is dropped.
 */
export const REMINDER_LATE_HOURS = 24;

/** The reminder that is due or comes next; null: none any more. */
export function nextReminder(
  f: ReminderFacts,
  now: Date
): { kind: ReminderKind; dueAt: Date } | null {
  if (!f.startsOn || !f.activityAt || f.stoppedAt || f.pausedAt) return null;
  // Never the first one after the second.
  if (f.sent.application_second) return null;
  const from = f.activityAt.getTime();
  const all: [ReminderKind, number][] = [
    ['application_first', from + f.firstHours * HOUR],
    ['application_second', from + f.secondDays * 24 * HOUR],
  ];
  for (const [kind, time] of all) {
    const dueAt = new Date(time);
    if (
      f.sent[kind] ||
      berlinDay(dueAt) < f.startsOn ||
      time < now.getTime() - REMINDER_LATE_HOURS * HOUR ||
      (f.resumedAt && dueAt < f.resumedAt)
    )
      continue;
    return { kind, dueAt };
  }
  return null;
}

/** Null: nothing to send now. */
export function reminderDue(f: ReminderFacts, now: Date): ReminderKind | null {
  const next = nextReminder(f, now);
  return next && next.dueAt <= now ? next.kind : null;
}

/**
 * What followed the e-mails of one application. The client came back after
 * the first if the second was counted from a later step.
 */
export function reminderOutcome(x: {
  first: { sentAt: Date } | null;
  second: { sentAt: Date; activityAt: Date | null } | null;
  lastActivityAt: Date | null;
  orderedAt: Date | null;
}): Record<
  ReminderKind,
  { sent: boolean; returned: boolean; ordered: boolean }
> {
  const after = (a: Date | null | undefined, b: Date | undefined) =>
    !!a && !!b && a > b;
  const last = x.second ?? x.first;
  const firstEnd = x.second ? x.second.activityAt : x.lastActivityAt;
  return {
    application_first: {
      sent: !!x.first,
      returned: after(firstEnd, x.first?.sentAt),
      ordered: last === x.first && after(x.orderedAt, x.first?.sentAt),
    },
    application_second: {
      sent: !!x.second,
      returned: after(x.lastActivityAt, x.second?.sentAt),
      ordered: after(x.orderedAt, x.second?.sentAt),
    },
  };
}
