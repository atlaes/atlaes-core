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
  /** Sorts by when the letter came in. */
  received: string;
}

const inOrder = (a: LetterDeadline, b: LetterDeadline): number => {
  const by = (x: LetterDeadline) => [
    x.letterDate ?? '',
    // The first letter is never newer than its reminder.
    x.role === 'original' ? '0' : '1',
    x.received,
  ];
  const [m, n] = [by(a), by(b)];
  const i = m.findIndex((v, k) => v !== n[k]);
  return i < 0 ? 0 : m[i] < n[i] ? -1 : 1;
};

/**
 * The letter whose deadline counts: the one with the newest letter date, of
 * two with the same date the one received later; whatever order they were
 * recorded in. A letter without a known date could be the newest, so its
 * deadline counts while it is the earlier one: never later than the real one.
 */
export function countingDeadline(
  letters: LetterDeadline[]
): LetterDeadline | null {
  const given = letters.filter((l) => l.deadline).sort(inOrder);
  const newest = given.filter((l) => l.letterDate).at(-1);
  const undated = given.filter((l) => !l.letterDate && l.role !== 'original');
  const candidates = [...(newest ? [newest] : []), ...undated];
  return (
    candidates.sort((a, b) => (a.deadline! < b.deadline! ? -1 : 1))[0] ??
    given.at(-1) ??
    null
  );
}
