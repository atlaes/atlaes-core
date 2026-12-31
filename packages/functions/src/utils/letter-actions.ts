/**
 * The actions that can follow from a DRV letter (handover v1.2 ch. 05). The
 * kind of letter never limits the choice. Pure.
 */

export type LetterActionStatus = 'open' | 'done' | 'not_needed';
export type LetterLinkRole = 'reminder' | 'original';

interface Kind {
  label: string;
  /**
   * How it comes about and ends:
   *  - `staff`: added by staff, settled with a result or a reason;
   *  - `record`: settled when it is added;
   *  - `request`: opened and settled with a request to the client
   *    (services/client-requests);
   *  - `own`: through its own form (change of office, next step).
   */
  way: 'staff' | 'record' | 'request' | 'own';
}

export const LETTER_ACTION_KINDS = {
  // Record or share
  no_action: { label: 'No action required', way: 'record' },
  share_with_client: { label: 'Make available to customer', way: 'staff' },
  confirm_with_client: {
    label: 'Request customer confirmation',
    way: 'request',
  },
  // Collect evidence
  request_documents: { label: 'Request additional documents', way: 'request' },
  request_information: {
    label: 'Request additional information',
    way: 'request',
  },
  // Specific workflows: entry points, followed by hand until those
  // workflows exist.
  start_clarification: { label: 'Initiate Kontenklärung', way: 'staff' },
  start_child_periods: {
    label: 'Initiate Kindererziehungszeiten questionnaire',
    way: 'staff',
  },
  start_deregistration: {
    label: 'Initiate deregistration process',
    way: 'staff',
  },
  // Staff work
  internal: { label: 'Handle internally', way: 'staff' },
  follow_up: { label: 'Set follow-up date', way: 'staff' },
  forward_documents: { label: 'Forward documents to the office', way: 'staff' },
  change_office: { label: 'Change of pension office', way: 'own' },
  // The next step of the letter, taken while other actions stay open.
  record_decision: { label: 'Decision recorded', way: 'own' },
  notify_client: { label: 'Client request prepared', way: 'own' },
} as const satisfies Record<string, Kind>;

export type LetterActionKind = keyof typeof LETTER_ACTION_KINDS;

const kindsOf = (...ways: Kind['way'][]) =>
  (Object.keys(LETTER_ACTION_KINDS) as LetterActionKind[]).filter((k) =>
    ways.includes(LETTER_ACTION_KINDS[k].way)
  );
/** Added directly; the others have their own way in. */
export const ADDABLE_KINDS = kindsOf('staff', 'record');
export const REQUEST_KINDS = kindsOf('request');

export const isLetterActionKind = (v: string): v is LetterActionKind =>
  v in LETTER_ACTION_KINDS;

/** Of a request to the client, unless staff chose another one. */
export const kindOfRequest = (accepts: string): LetterActionKind =>
  accepts === 'text' ? 'request_information' : 'request_documents';

/** What a request to the client in this state means for its action. */
export const statusOfRequest = (state: string): LetterActionStatus =>
  state === 'accepted' ? 'done' : state === 'closed' ? 'not_needed' : 'open';

/**
 * Calendar days until staff look at a request to the client that has no
 * date of its own. Not in the handover.
 */
export const REQUEST_FOLLOW_UP_DAYS = 7;

/** The answer-by date one letter gives, and what orders the letters. */
export interface LetterDeadline {
  letterId: string;
  /** `own`: the letter the action was added on. */
  role: 'own' | LetterLinkRole;
  deadline: string | null;
  /** On the paper; null: not known. */
  letterDate: string | null;
  /** The day it was linked, or the action added. */
  recordedOn: string;
}

export interface DeadlineOutcome {
  counts: LetterDeadline | null;
  /** Why the earlier of several deadlines counts: the order is not known. */
  unsure: 'undated' | 'same_date' | null;
  /**
   * Its deadline had passed already when it was recorded, and it may be the
   * one that counts. A person decides; until then the other one is worked to.
   */
  passed: LetterDeadline | null;
}

const earliest = (letters: LetterDeadline[]): LetterDeadline | null =>
  letters.reduce<LetterDeadline | null>(
    (a, b) => (a && a.deadline! <= b.deadline! ? a : b),
    null
  );

/**
 * Of the newest letter date. Where the order is not known (the same date, or
 * no date) the earlier deadline: never later than the real one.
 */
function pick(given: LetterDeadline[]): LetterDeadline | null {
  const newest = given
    .map((l) => l.letterDate ?? '')
    .sort()
    .at(-1);
  return earliest(
    given.filter((l) => !l.letterDate || l.letterDate === newest)
  );
}

/** Which deadline counts, whatever order the letters were recorded in. */
export function deadlineOutcome(letters: LetterDeadline[]): DeadlineOutcome {
  const given = letters.filter((l) => l.deadline);
  // The first letter is never newer than its reminder.
  const later = given.filter((l) => l.role !== 'original');
  const all = later.length ? later : given;
  // Fixed on the day it was recorded: a deadline that passes later on stays.
  const hadPassed = (l: LetterDeadline) => l.deadline! < l.recordedOn;
  const ahead = all.filter((l) => !hadPassed(l));
  const first = pick(all);
  const counts = pick(ahead) ?? first;
  const among = ahead.length ? ahead : all;
  const passed =
    first && first !== counts && hadPassed(first)
      ? first
      : counts && later.length && !counts.letterDate
        ? (given.find((l) => l.role === 'original' && hadPassed(l)) ?? null)
        : null;
  return {
    counts,
    unsure: !among.some((l) => l.deadline !== counts?.deadline)
      ? null
      : among.some((l) => !l.letterDate)
        ? 'undated'
        : among.some(
              (l) =>
                l.letterDate === counts?.letterDate &&
                l.deadline !== counts?.deadline
            )
          ? 'same_date'
          : null,
    passed,
  };
}

export const countingDeadline = (
  letters: LetterDeadline[]
): LetterDeadline | null => deadlineOutcome(letters).counts;
