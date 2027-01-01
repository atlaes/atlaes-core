import type {
  ActionCounts,
  ActionKind,
  LetterAction,
  NewAction,
} from './letter-actions-api';
import type { FactView, RequestItem } from './letter-review-api';

/** What the screen offers for the actions of a DRV letter. Pure. */

/** Where a kind is filled in: here, or in a form of its own. */
export type ActionForm = 'here' | 'request' | 'office';

interface Choice {
  kind: ActionKind;
  label: string;
  form: ActionForm;
  hint?: string;
}

/** Every kind is offered for every letter, whatever was read in it. */
export const ACTION_GROUPS: { label: string; choices: Choice[] }[] = [
  {
    label: 'Record or share',
    choices: [
      {
        kind: 'no_action',
        label: 'No action required',
        form: 'here',
        hint: 'Kept with the reason. It is settled at once.',
      },
      {
        kind: 'share_with_client',
        label: 'Make available to customer',
        form: 'here',
        hint: 'A task for you: nothing is shown or sent to the client by itself.',
      },
      {
        kind: 'confirm_with_client',
        label: 'Request customer confirmation',
        form: 'request',
      },
    ],
  },
  {
    label: 'Collect evidence',
    choices: [
      {
        kind: 'request_documents',
        label: 'Request additional documents',
        form: 'request',
      },
      {
        kind: 'request_information',
        label: 'Request additional information',
        form: 'request',
      },
    ],
  },
  {
    label: 'Start a process',
    choices: [
      {
        kind: 'start_clarification',
        label: 'Initiate Kontenklärung',
        form: 'here',
        hint: 'Opens a task. The action then leads to the section “Kontenklärung” on the claim, where you start it and ask the client.',
      },
      {
        kind: 'start_child_periods',
        label: 'Initiate Kindererziehungszeiten questionnaire',
        form: 'here',
        hint: 'Opens a task. The action then leads to the questions for the client on the claim (V0800 and V0805).',
      },
      {
        kind: 'start_deregistration',
        label: 'Initiate deregistration process',
        form: 'here',
        hint: 'Opens a task. No fee is added: agree it with the client first, then add it on the claim. The action leads there.',
      },
    ],
  },
  {
    label: 'Staff work',
    choices: [
      { kind: 'internal', label: 'Handle internally', form: 'here' },
      { kind: 'follow_up', label: 'Set follow-up date', form: 'here' },
      {
        kind: 'forward_documents',
        label: 'Forward documents to the office',
        form: 'here',
      },
      {
        kind: 'change_office',
        label: 'Change of pension office',
        form: 'office',
      },
    ],
  },
];

export const choiceOf = (kind: ActionKind): Choice | undefined =>
  ACTION_GROUPS.flatMap((g) => g.choices).find((c) => c.kind === kind);

export interface ActionDraft {
  kind: ActionKind;
  title: string;
  required: boolean;
  person: string;
  period: string;
  instructions: string;
  officeDeadline: string;
  dueDate: string;
  ownerId: string;
  outcome: string;
}

export const emptyDraft = (
  kind: ActionKind,
  over: Partial<ActionDraft> = {}
): ActionDraft => ({
  kind,
  title: '',
  required: true,
  person: '',
  period: '',
  instructions: '',
  officeDeadline: '',
  dueDate: '',
  ownerId: '',
  outcome: '',
  ...over,
});

/** Null: something is missing. */
export function newAction(d: ActionDraft, id: string): NewAction | null {
  const or = (v: string) => v.trim() || null;
  if (choiceOf(d.kind)?.form !== 'here') return null;
  if (d.kind === 'no_action' && !d.outcome.trim()) return null;
  if (d.kind === 'follow_up' && !d.dueDate) return null;
  return {
    id,
    kind: d.kind,
    title: or(d.title),
    required: d.required,
    person: or(d.person),
    period: or(d.period),
    instructions: or(d.instructions),
    officeDeadline: or(d.officeDeadline),
    dueDate: or(d.dueDate),
    ownerId: or(d.ownerId),
    outcome: d.kind === 'no_action' ? or(d.outcome) : null,
  };
}

const n = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** On the letter's card; null: the letter has no open actions to show. */
export const waitingText = (counts: ActionCounts | null): string | null =>
  !counts?.required
    ? null
    : counts.reviewed
      ? `Reviewed · waiting for ${n(counts.required, 'action', 'actions')}`
      : `Filed · ${n(counts.required, 'required action', 'required actions')} open`;

/** Why "Mark handled" is not possible; the server refuses it as well. */
export const handledBlock = (counts: ActionCounts | null): string | null =>
  counts?.required
    ? `${n(counts.required, 'required action is', 'required actions are')} still open. Finish the review under “Actions”: the letter closes with the last one.`
    : null;

/** What the button to finish the review does, before it is pressed. */
export const reviewHint = (counts: ActionCounts | null): string =>
  (counts?.required
    ? `The letter stays open for ${n(counts.required, 'required action', 'required actions')} and closes with the last one. Their dates do not change.`
    : 'No required action is open, so this closes the letter.') +
  (counts?.optional
    ? ` ${n(counts.optional, 'optional action does', 'optional actions do')} not hold it up and will be recorded as not needed when it closes.`
    : '');

/** The form of the claim page that records what was forwarded, and how. */
export const forwardLink = (claimId: string, letterId: string): string =>
  `/claims/${claimId}?forwardLetter=${letterId}#forwarded`;

/** Where the client's request behind an action is accepted or closed. */
export const requestLink = (kind: ActionKind, claimId: string): string =>
  `/claims/${claimId}#${
    kind === 'start_child_periods'
      ? 'child-raising'
      : kind === 'start_clarification'
        ? 'kontenklaerung'
        : 'client-requests'
  }`;

/** The section of the claim an open action is worked on; null: none. */
export const processLink = (
  a: Pick<LetterAction, 'kind' | 'status'>,
  claimId: string
): { href: string; text: string } | null =>
  a.status !== 'open'
    ? null
    : a.kind === 'start_clarification'
      ? {
          href: `/claims/${claimId}#kontenklaerung`,
          text: 'Work on the Kontenklärung on the claim',
        }
      : a.kind === 'start_deregistration'
        ? {
            href: `/claims/${claimId}#deregistration-surcharge`,
            text: 'Go to the deregistration surcharge on the claim',
          }
        : null;

/**
 * Under "Notify client": the office's date that goes along with the request,
 * and whether a person confirmed it.
 */
export function officeDateNote(
  reading: { deadline: string | null; deadlineConfirmed: boolean } | null,
  formatDate: (v: string | null) => string
): { text: string; unconfirmed: boolean } {
  if (!reading?.deadline)
    return {
      text: reading?.deadlineConfirmed
        ? 'Staff confirmed that the letter has no date to answer by.'
        : 'No date to answer by was read in this letter. Check the letter for one.',
      unconfirmed: !reading?.deadlineConfirmed,
    };
  const date = formatDate(reading.deadline);
  return reading.deadlineConfirmed
    ? {
        text: `The office asks for the answer by ${date} (confirmed). This date is kept with the request.`,
        unconfirmed: false,
      }
    : {
        text: `The office asks for the answer by ${date} (read, not confirmed). This date is kept with the request. Check it in the letter first, and confirm or correct it in the full-screen review.`,
        unconfirmed: true,
      };
}

/** An own button to settle it; else it is settled elsewhere. */
export const settledElsewhere = (a: LetterAction): boolean =>
  !!a.request && !['accepted', 'closed'].includes(a.request.state);
export const mayReopen = (a: LetterAction): boolean =>
  a.status !== 'open' &&
  !a.request &&
  !['change_office', 'record_decision', 'notify_client'].includes(a.kind);

/** Which letter the office's date is of, where several are about it. */
export function deadlineHint(
  letters: LetterAction['deadlines'],
  letterId: string
): string {
  const chosen = letters.find((l) => l.letterId === letterId);
  if (letters.length < 2) return 'The old date stays in the history.';
  return chosen?.counts
    ? 'This letter’s date counts now. The old date stays in the history.'
    : 'Another letter’s date counts now.';
}

/** What staff have to know about the deadline that counts. */
export function deadlineNotices(
  a: Pick<
    LetterAction,
    'status' | 'currentDeadline' | 'deadlineUnsure' | 'passedDeadline'
  >,
  formatDate: (v: string | null) => string
): string[] {
  if (a.status !== 'open') return [];
  return [
    a.passedDeadline &&
      `One of the letters gives a deadline that has already passed (${formatDate(a.passedDeadline)}). Until it is clear which one counts, ${formatDate(a.currentDeadline)} is used. Check the letters: confirm their dates in the review, or correct the deadline under “Change”.`,
    a.deadlineUnsure === 'undated' &&
      'The date on one of the letters is not known, so the earlier deadline counts. Confirm the letter’s date in its review.',
    a.deadlineUnsure === 'same_date' &&
      'Two letters have the same date, so the earlier deadline counts. If that is wrong, correct the dates.',
  ].filter((v): v is string => !!v);
}

const valueOf = (facts: FactView[], field: string): unknown => {
  const f = facts.find((x) => x.field === field);
  return f?.decided ? f.decided.value : f?.suggested;
};

/**
 * Drafts from what was read in the letter, one for each thing the office
 * asks for. A person adds them; nothing is created by reading.
 */
export function suggestedActions(
  facts: FactView[],
  personLabel: (p: string) => string,
  existing: Pick<LetterAction, 'title'>[]
): ActionDraft[] {
  const deadline = valueOf(facts, 'deadline');
  const requests = (valueOf(facts, 'requests') ?? []) as RequestItem[];
  const officeDeadline = typeof deadline === 'string' ? deadline : '';
  return requests
    .map((r) =>
      emptyDraft('internal', {
        title:
          r.person === 'unknown'
            ? r.item
            : `${r.item} (${personLabel(r.person)})`,
        required: r.mandatory,
        person: r.person,
        instructions: r.needs.join(', '),
        officeDeadline,
      })
    )
    .filter((d) => !existing.some((a) => a.title === d.title));
}
