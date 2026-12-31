/**
 * Optional e-mails (launch handover ch. 10, "Optional invitations and
 * scheduling"). Pure: whether the client allows them, and on which day each
 * one goes. Sign-in, requests, decisions, payout, review and reminder
 * e-mails are not optional e-mails and never come through here.
 */
import { addDaysIso, type IsoDate } from '../payout-flow/deadlines';

/** In the order that decides a tie. The referral gives way to both. */
export const OPTIONAL_EMAIL_KINDS = [
  'company_pension',
  'income_tax',
  'referral',
] as const;
export type OptionalEmailKind = (typeof OPTIONAL_EMAIL_KINDS)[number];

/** Days between two optional e-mails to one client. */
export const OPTIONAL_EMAIL_SPACING_DAYS = 7;

/** `cleared`: a wrong entry was taken back; as if never asked. */
export type ContactChoice = 'given' | 'opted_out' | 'cleared';

export interface ChoiceEntry {
  id: string;
  choice: ContactChoice;
  /** Staff wrote it down; otherwise the client did it themselves. */
  byStaff: boolean;
  at: Date;
}
export interface PermissionFacts {
  /** What was recorded about optional e-mails, newest first. */
  choices: ChoiceEntry[];
  /** "Don't ask me for a review", by link or through staff. */
  reviewOptOutAt: Date | null;
  /** "Stop application reminders". */
  remindersStoppedAt: Date | null;
}

export type OptOutFrom = 'optional' | 'review' | 'reminders';
export type Permission =
  | { state: 'given'; id: string; since: Date }
  | {
      state: 'opted_out';
      from: OptOutFrom;
      since: Date;
      /** An entry of staff, which staff may take back. */
      byStaff: boolean;
    }
  | { state: 'not_given' };

/**
 * The newest word of the client counts. An opt-out from review requests or
 * reminders counts too, unless the client allowed optional e-mails after it.
 */
export function permissionOf(f: PermissionFacts): Permission {
  const [last] = f.choices;
  if (last?.choice === 'opted_out')
    return {
      state: 'opted_out',
      from: 'optional',
      since: last.at,
      byStaff: last.byStaff,
    };
  const given = last?.choice === 'given' ? last : null;
  const others = [
    { from: 'review' as const, since: f.reviewOptOutAt },
    { from: 'reminders' as const, since: f.remindersStoppedAt },
  ]
    .flatMap((o) => (o.since ? [{ from: o.from, since: o.since }] : []))
    .filter((o) => !given || o.since >= given.at)
    .sort((a, b) => b.since.getTime() - a.since.getTime());
  if (others.length)
    return { state: 'opted_out', ...others[0], byStaff: false };
  return given
    ? { state: 'given', id: given.id, since: given.at }
    : { state: 'not_given' };
}

export interface PlannedItem {
  id: string;
  kind: OptionalEmailKind;
  dueOn: IsoDate;
}
export interface PlannedDay {
  plannedOn: IsoDate;
  movedReason: 'spacing' | null;
}

/** The earlier due date first, then the order of the kinds. */
export const compareOptional = (a: PlannedItem, b: PlannedItem): number =>
  a.dueOn.localeCompare(b.dueOn) ||
  OPTIONAL_EMAIL_KINDS.indexOf(a.kind) - OPTIONAL_EMAIL_KINDS.indexOf(b.kind) ||
  a.id.localeCompare(b.id);

const later = (a: IsoDate, b: IsoDate | null) => (b && b > a ? b : a);

/**
 * The later of the due date and seven days after the last optional e-mail.
 * Between two services the earlier due date goes first, then the order
 * above; a referral takes the first day that moves no service.
 * Only a real sending counts for good. A planned e-mail keeps its place in
 * line until its own day; if it did not go out then, it moves nobody.
 */
export function scheduleOptional(
  items: PlannedItem[],
  lastSentOn: IsoDate | null,
  today: IsoDate
): Map<string, PlannedDay> {
  const gap = OPTIONAL_EMAIL_SPACING_DAYS;
  const ordered = [...items].sort(compareOptional);
  const result = new Map<string, PlannedDay>();
  const put = (item: PlannedItem, plannedOn: IsoDate) =>
    result.set(item.id, {
      plannedOn,
      movedReason: plannedOn > item.dueOn ? 'spacing' : null,
    });

  /** Days taken by the last sending and by plans from today on. */
  const taken: IsoDate[] = lastSentOn ? [lastSentOn] : [];
  let free = lastSentOn && addDaysIso(lastSentOn, gap);
  for (const item of ordered.filter((i) => i.kind !== 'referral')) {
    const on = later(item.dueOn, free);
    put(item, on);
    if (on < today) continue;
    taken.push(on);
    free = addDaysIso(on, gap);
  }
  for (const item of ordered.filter((i) => i.kind === 'referral')) {
    let on = item.dueOn;
    for (const day of [...taken].sort()) {
      const real = later(on, today);
      if (real > addDaysIso(day, -gap) && real < addDaysIso(day, gap))
        on = addDaysIso(day, gap);
    }
    put(item, on);
    if (on >= today) taken.push(on);
  }
  return result;
}

/** Why an optional e-mail does not go out now. */
export type OptionalBlock =
  | 'unknown'
  | 'already_sent'
  | 'cancelled'
  | 'not_given'
  | 'opted_out'
  | 'no_address'
  | 'privacy'
  | 'contact_paused'
  | 'payment_problem'
  | 'not_due'
  /** The caller's own check right before sending said no. */
  | 'not_relevant'
  | 'failed';
