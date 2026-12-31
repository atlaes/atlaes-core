import type { claimsTable } from '../../drizzle/schema/claims';
import type { ReminderPlan } from '../../utils/client-reminder-rules';
import type { GprMail } from '../client-mails/gpr-mail';
import type { IsoDate } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';
import type { TaskChange } from './follow-up';

export type ClaimRow = typeof claimsTable.$inferSelect;

/** One thing the client owes now, as its sequence finds it. */
export interface OwedItem {
  claimId: string;
  /** Stable while it is the same request; a new round gets a new one. */
  subjectKey: string;
  requestId: string | null;
  /** The day the client could first act on it. */
  dayZero: IsoDate;
  /** For the list in the e-mail and for staff. */
  label: string;
  /** What to do, in words the client may read. */
  guidance: string | null;
  /** False: nothing to upload; only the staff task follows. */
  mailable: boolean;
  /** Where the date of "I need more time" is kept elsewhere; else leave out. */
  expectedDate?: IsoDate | null;
  /** Staff have an open task for the client's call for help already. */
  helpTaskOpen?: boolean;
  /** Dates of this item, for plans that count back from them. */
  dueDate?: IsoDate | null;
  /** Fewer e-mails than MAX_MESSAGES may name it; its own steps go first. */
  maxMessages?: number;
  /** A pause up to this day may end earlier than asked for. */
  pauseEnds?: (day: IsoDate) => IsoDate;
  /** The same for "again on", chosen by staff on the second day. */
  againEnds?: (day: IsoDate, chosenOn: IsoDate) => IsoDate;
  /** Staff cannot pause up to this day or later. */
  hardDeadline?: IsoDate | null;
}

export interface MailContext {
  claim: ClaimRow;
  /** The step this e-mail is for. */
  stepKey: string;
  /** Never empty: everything of this sequence still owed and not paused. */
  items: OwedItem[];
}

/** The switch and the days, read once per run. */
export interface ReminderConfig {
  /** Null: off. Nothing that fell due before this day is ever sent. */
  startsOn: IsoDate | null;
  plan: (item: OwedItem) => ReminderPlan;
}

/** One sequence. To add one: an object like this in ./kinds.ts. */
export interface ReminderKind {
  /** Stored; at most 40 characters. */
  key: string;
  /** For staff. */
  label: string;
  taskTitle: string;
  copyVersion: string;
  /** An e-mail also uses up steps of the items it names this many days ahead. */
  coversDays: number;
  /** The client gets no other reminder on the day of one of these. */
  onlyMailOfDay?: boolean;
  config: () => Promise<ReminderConfig>;
  /**
   * What is owed now: of one claim, or of all. With `skip` a claim that
   * cannot be read is reported there and left out; without it, it throws.
   */
  collect: (
    now: Date,
    claimId?: string,
    skip?: (claimId: string, error: unknown) => void
  ) => Promise<OwedItem[]>;
  /**
   * Subject keys still owed, read through the caller's transaction, to close
   * the staff task at once. May name more than `collect`, never less. Not
   * asked for claims that ended (./stops.ts).
   */
  owed: (exec: Executor, claimId: string, now?: Date) => Promise<string[]>;
  /** Instead of one task per claim: opens and closes its own tasks. */
  syncTasks?: (tx: Executor, claimId: string, by: TaskChange) => Promise<void>;
  mail: (ctx: MailContext) => Promise<{ variant: string; mail: GprMail }>;
}
