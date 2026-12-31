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

/**
 * The date to work to: of the reminder linked last that has one, whether
 * earlier or later than before; else the first one. Reminders oldest first.
 */
export const currentDeadline = (
  officeDeadline: string | null,
  reminders: { deadline: string | null }[]
): string | null =>
  reminders
    .map((r) => r.deadline)
    .filter((d): d is string => !!d)
    .at(-1) ?? officeDeadline;
