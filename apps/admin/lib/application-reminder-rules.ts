/** Reminders for GPR applications without an order: admin screens. */

export type ReminderKind = 'application_first' | 'application_second';

export interface ReminderStatus {
  sent: { kind: ReminderKind; sentAt: string }[];
  /** By the client, with the link in the e-mail. */
  stoppedAt: string | null;
  /** By staff. */
  pausedAt: string | null;
  next: { kind: ReminderKind; dueAt: string } | null;
}

const NAME: Record<ReminderKind, string> = {
  application_first: 'first',
  application_second: 'second',
};

/** One line on the sign-up row. `open`: no order yet, and not ended. */
export function reminderText(
  s: ReminderStatus,
  open: boolean,
  date: (iso: string) => string
): string {
  const parts = s.sent.map((x) => `${NAME[x.kind]} sent ${date(x.sentAt)}`);
  if (s.stoppedAt) parts.push(`stopped by the client ${date(s.stoppedAt)}`);
  else if (open && s.pausedAt) parts.push(`paused ${date(s.pausedAt)}`);
  else if (open && s.next)
    parts.push(`${NAME[s.next.kind]} due ${date(s.next.dueAt)}`);
  return parts.length ? `Reminders: ${parts.join(' · ')}` : 'Reminders: none';
}

/** Null: nothing to pause or resume. */
export function pauseAction(
  s: ReminderStatus,
  open: boolean
): 'pause' | 'resume' | null {
  if (!open || s.stoppedAt) return null;
  if (s.pausedAt) return 'resume';
  return s.sent.some((x) => x.kind === 'application_second') ? null : 'pause';
}

/** Null while the input cannot be saved. */
export function remindersBody(
  hours: string,
  days: string,
  startsOn: string
): { firstHours: number; secondDays: number; startsOn: string | null } | null {
  const h = Number(hours);
  const d = Number(days);
  const whole = (text: string, n: number, min: number, max: number) =>
    !!text.trim() && Number.isInteger(n) && n >= min && n <= max;
  if (!whole(hours, h, 1, 168) || !whole(days, d, 2, 60) || d * 24 < h + 24)
    return null;
  return { firstHours: h, secondDays: d, startsOn: startsOn || null };
}
