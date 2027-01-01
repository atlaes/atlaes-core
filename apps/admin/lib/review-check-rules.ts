import type {
  PersonReleaseResult,
  ReviewCheck,
  ReviewState,
} from './review-api';

/**
 * Texts and rules of the GPR checklist and the release button, without
 * React. Tested from packages/functions (utils/review-check-rules.test.ts);
 * this app has no test runner. The server decides again on every call.
 */

/** Why “Approve” is off; null = every point is in order. */
export function checksOpen(
  checks: Pick<ReviewCheck, 'answer'>[]
): string | null {
  const wrong = checks.filter((c) => c.answer === 'not_ok').length;
  const open = checks.filter((c) => c.answer === null).length;
  if (wrong)
    return `${wrong} ${wrong === 1 ? 'point is' : 'points are'} not in order: ask the client for a correction`;
  if (open)
    return `${open} ${open === 1 ? 'point is' : 'points are'} not checked yet`;
  return null;
}

/** GPR: “Approve” is off while a correction is with the client. */
export function correctionStop(
  s: Pick<ReviewState, 'releasedByPerson'> & {
    corrections: Pick<ReviewState['corrections'][number], 'receivedAt'>[];
  }
): string | null {
  return s.releasedByPerson && s.corrections.some((c) => !c.receivedAt)
    ? 'A correction is still with the client. Wait for the answer, or close the request first'
    : null;
}

/** Said after a correction was asked of a case the firm could see. */
export function takenBackText(
  review: Pick<ReviewState, 'releasedByPerson' | 'release'>
): string {
  return review.releasedByPerson && review.release.stoppedAt
    ? 'The case stays in the firm’s portal as “Versand gesperrt” and keeps its release date. Nobody has written to the firm.'
    : 'The case was taken out of the firm’s portal. Nobody has written to the firm.';
}

/** What is said beside a point besides its answer. */
export function checkHint(c: ReviewCheck): string | null {
  if (c.noDocument) return 'No certified A1002 yet';
  if (c.outdated && !c.answer)
    return 'The file was replaced: check the new version';
  if (c.fromEarlierApproval) return 'Ticked in an earlier approval';
  return null;
}

type A1002 = NonNullable<ReviewState['a1002']>;

/** How long the form can be filed; `warn` = it is, or will be, too old. */
export function a1002AgeText(
  a: A1002,
  day: (iso: string | null) => string
): { text: string; warn: boolean } {
  if (!a.version) return { text: 'No certified A1002 yet.', warn: false };
  if (!a.basis)
    return {
      text: 'Enter the certification date: the case cannot be released without it.',
      warn: true,
    };
  const from =
    a.basis === 'form'
      ? `Certified ${day(a.date)}`
      : `No date entered, counted from the upload on ${day(a.date)}`;
  if (a.tooOld)
    return {
      text: `${from}: too old since ${day(a.validUntil)} (${a.months} months). A new certified form is needed.`,
      warn: true,
    };
  if (a.tooOldWhenFiled)
    return {
      text: `${from}: valid until ${day(a.validUntil)}, which is before the earliest filing date. A new certified form will be needed.`,
      warn: true,
    };
  return {
    text: `${from}: can be filed until ${day(a.validUntil)}.`,
    warn: false,
  };
}

export interface ReleaseButton {
  label: string;
  /** Why it is off; null = it can be pressed. */
  stop: string | null;
  /** What pressing it does, when that is not the release. */
  warning: string | null;
  /** It asks the client for a new A1002 and releases nothing. */
  askClient: boolean;
}

const plain = (message: string | null) =>
  (message ?? 'Not possible now').replace(/^Invalid (release|request): /, '');

/**
 * The first release of an approved GPR claim; null = no button. A stopped or
 * held case goes back with “Resume submission” (CorrectionHoldCard) only.
 */
export function releaseButton(
  s: Pick<ReviewState, 'releasedByPerson' | 'status' | 'packByHand' | 'release'>
): ReleaseButton | null {
  const { release } = s;
  if (
    !s.releasedByPerson ||
    s.packByHand ||
    s.status !== 'approved' ||
    release.firmSubmittedAt ||
    release.released ||
    release.stoppedAt
  )
    return null;
  if (release.block === 'a1002_too_old')
    return {
      label: 'Ask the client for a new A1002',
      stop: null,
      warning: `Cannot be released: ${plain(release.blockMessage)}. The button sends the client a request for a new form; the case goes back to “changes requested”.`,
      askClient: true,
    };
  // The server sends it back to the check when the button is pressed.
  if (release.block === 'files_changed')
    return {
      label: 'Send back to the check',
      stop: null,
      warning: `Cannot be released: ${plain(release.blockMessage)}.`,
      askClient: false,
    };
  return {
    label: 'Release to the law firm',
    stop: release.block ? plain(release.blockMessage) : null,
    warning: null,
    askClient: false,
  };
}

/** After pressing it. */
export function releaseResultText(
  r: PersonReleaseResult,
  day: (iso: string) => string
): string {
  if (r.alreadyReleased)
    return 'The firm already had this case. Nothing was changed.';
  if (r.released) return 'Released to the law firm.';
  if (r.asked?.before)
    return `The client was already asked for a new A1002 on ${day(r.asked.before.at)}${r.asked.before.by ? ` by ${r.asked.before.by}` : ''}. Nothing was sent now.`;
  if (r.asked)
    return r.asked.emailed
      ? 'Not released: the A1002 is too old. The client was asked for a new one.'
      : 'Not released: the A1002 is too old. The request is in the client’s account, but no e-mail went out: contact them another way.';
  return `Not released: ${plain(r.message)}.`;
}
