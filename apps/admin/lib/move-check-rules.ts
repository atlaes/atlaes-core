/**
 * The texts and order of the page "After the update", apart from React.
 * Tested in packages/functions/src/utils/move-check-rules.test.ts, so import
 * types only.
 */
import type { MoveCheck, MoveKind, MoveLine } from './move-check-api';

export const MOVE_KINDS: Record<MoveKind, string> = {
  updates: 'Client updates',
  requests: 'Requests to clients and uploads',
  intake: 'Unfinished applications',
  law_firm: 'Law firm',
  payouts: 'Payouts',
  settings: 'Saved settings',
  tasks: 'Staff tasks',
};

interface LineText {
  label: string;
  /** What to do, or what happens by itself. */
  hint: string;
}

export const MOVE_LINES: Record<string, LineText> = {
  update_drafts: {
    label: 'Drafts waiting to be sent',
    hint: 'They keep the text they had, also changes by staff. A draft whose facts have changed since is written anew or asks for a check before it can be sent. Send or dismiss them on the claim.',
  },
  update_drafts_incomplete: {
    label: 'Drafts that cannot be sent as they are',
    hint: 'Open the claim and complete or dismiss the draft.',
  },
  requests_open: {
    label: 'Requests the client has not answered',
    hint: 'The link in the old e-mail still works. Nothing to do.',
  },
  requests_unreadable: {
    label: 'Requests taken over only in part',
    hint: 'Something in the old request could not be read. Check its text and date on the claim.',
  },
  requests_lost: {
    label: 'Requests not taken over',
    hint: 'The client still has an old request that the platform does not show any more. Ask again on the claim.',
  },
  uploads_waiting: {
    label: 'Uploads waiting for a check',
    hint: 'Check them on the claim.',
  },
  checks_waiting: {
    label: 'Claims waiting for the ATLAES check',
    hint: 'Check them on the claim.',
  },
  intake_unfinished: {
    label: 'Applications the client has not finished',
    hint: 'They go on in the old order of steps, with everything saved. Nothing to do.',
  },
  with_firm: {
    label: 'With the law firm and not posted',
    hint: 'The firm can download and post them as before, unless a line below names the claim.',
  },
  a1002_date_missing: {
    label: 'No certification date for the A1002',
    hint: 'Read the date on the form and enter it in the ATLAES check. A claim cannot be released without it.',
  },
  application_by_hand: {
    label: 'Turkish citizens in Türkiye: application by hand',
    hint: 'They apply on another form than the V0901. Until it is recorded, the firm cannot download a new pack.',
  },
  firm_payout_staff: {
    label: 'ATLAES staff with the payout right of a law firm',
    hint: 'Only a person of the firm may have it. Take it away under Law firms, then give it to the right person.',
  },
  payouts_invited: {
    label: 'Clients invited to sign',
    hint: 'The reminders keep their old dates. Those for older payouts are on hold until you let the payout e-mails go out.',
  },
  payouts_signed: {
    label: 'Signed, not paid by the law firm yet',
    hint: 'The signed instruction stays valid. Compare the account on the payout with the payout accounts in the settings.',
  },
  payouts_without_invoice: {
    label: 'Matched, but without an invoice',
    hint: 'No invoice number is recorded, and the platform does not create these invoices by itself. Create the invoice on the claim when the client may be invited: the invitation goes out right after it, unless signing is paused.',
  },
  payout_mails_held: {
    label: 'Clients who get a payout e-mail once you let it go out',
    hint: 'Due at the next daily run, but on hold since the update. CompanyPension payouts are included. Look at each payout, then decide below the list.',
  },
  payout_mails_waiting: {
    label: 'Clients who get a payout e-mail as soon as something else is done',
    hint: 'Signing is paused, or an account or file number is missing. Once that is done, the next daily run writes to them, if older payouts are not on hold.',
  },
  payout_mails_due: {
    label: 'Clients who get a payout e-mail at the next daily run',
    hint: 'To stop one, place the payout on hold on the claim. To stop invitations and reminders to sign, pause signing in the settings.',
  },
  payouts_ended: {
    label: 'Payouts on a rejected or withdrawn claim',
    hint: 'The client is not invited. The staff mailbox gets an e-mail about each of them every day until someone decides on the claim or closes the alert.',
  },
  payouts_held: {
    label: 'Funds held because of a difference',
    hint: 'A manager decides on the claim whether they belong to the decision.',
  },
  decisions_unpublished: {
    label: 'Decisions entered but not published',
    hint: 'Check the objection deadline first, then publish the decision on the claim.',
  },
  money_unassigned: {
    label: 'Money received without a claim',
    hint: 'Assign it under Funds received. Check first whether it was recorded by hand.',
  },
  payout_accounts: {
    label: 'Payout accounts to enter or confirm',
    hint: 'Under Settings → Payout accounts. Without a confirmed account no transfer to it is prepared.',
  },
  settings_unused: {
    label: 'Saved settings that are not used',
    hint: 'Open the setting and save it again.',
  },
  tasks_missing: {
    label: 'Open work without a staff task',
    hint: 'The button at the top opens the tasks.',
  },
};

export const lineText = (line: MoveLine): LineText =>
  MOVE_LINES[line.key] ?? { label: line.key, hint: '' };

/** Needs a person, and there is one. */
export const needsPerson = (line: MoveLine): boolean =>
  line.action && line.count > 0;

/** The lines by kind, in the order of the page; kinds without lines left out. */
export const byKind = (
  lines: MoveLine[]
): { kind: MoveKind; label: string; lines: MoveLine[] }[] =>
  (Object.keys(MOVE_KINDS) as MoveKind[])
    .map((kind) => ({
      kind,
      label: MOVE_KINDS[kind],
      lines: lines.filter((l) => l.kind === kind),
    }))
    .filter((k) => k.lines.length > 0);

export const moveSummary = (lines: MoveLine[]): string => {
  const n = lines.filter(needsPerson).length;
  return n === 0
    ? 'Nothing needs a person.'
    : n === 1
      ? 'One line below needs a person.'
      : `${n} lines below need a person.`;
};

/** A task is opened for each of these. */
const WITH_TASKS = [
  'tasks_missing',
  'a1002_date_missing',
  'application_by_hand',
];
/** Work that gets a task; some of it may have one already. */
const tasksFor = (lines: MoveLine[]): number =>
  lines
    .filter((l) => WITH_TASKS.includes(l.key))
    .reduce((n, l) => n + l.count, 0);
export const confirmTasks = (lines: MoveLine[]): string => {
  const n = tasksFor(lines);
  return `Open staff tasks for all work from before the update? Up to ${n} new ${n === 1 ? 'task' : 'tasks'}. Your team sees them at once under My Work. No client and no law firm gets an e-mail.`;
};
export const canOpenTasks = (lines: MoveLine[]): boolean => tasksFor(lines) > 0;

export const tasksResult = (r: {
  opened: number;
  stillMissing: number;
}): string =>
  [
    r.opened === 0
      ? 'No new tasks: all of them are open already.'
      : r.opened === 1
        ? 'One task was opened.'
        : `${r.opened} tasks were opened.`,
    r.stillMissing > 0 &&
      `${r.stillMissing} could not be opened. Tell the developers.`,
  ]
    .filter(Boolean)
    .join(' ');

const countOf = (check: Pick<MoveCheck, 'lines'>, key: string): number =>
  check.lines.find((l) => l.key === key)?.count ?? 0;
const emails = (n: number): string => `${n} ${n === 1 ? 'e-mail' : 'e-mails'}`;

/** The state of the payout e-mails about payouts from before the update. */
export const mailsState = (
  check: Pick<MoveCheck, 'updatedAt' | 'mails'>
): string =>
  check.mails.sending
    ? 'The daily run also writes to clients about payouts from before the update.'
    : check.updatedAt
      ? 'Payout e-mails about payouts from before the update are on hold: the daily run does not send them. This ends for a payout as soon as staff, the client or the law firm do something on it, for example when it is paid. Its e-mails then go out as usual.'
      : 'The daily run sends no payout e-mails to clients at all.';

/** Without it nobody can tell older payouts from new ones. */
export const momentMissing = (
  check: Pick<MoveCheck, 'updatedAt'>
): string | null =>
  check.updatedAt
    ? null
    : 'The moment of the update is not recorded. Every payout therefore counts as older, and no invoice is created automatically. Tell the developers before you let any e-mails go out.';

/** What a long hold does to the e-mails (payout-emails/planner.ts). */
export const MAILS_KEPT =
  'These stay due however long the hold lasts: invitations, requests for the decision or its check, one reminder to sign, notices of a payment and the question whether the money arrived.';
export const MAILS_DROPPED =
  'These are not sent later, because they would no longer be right: a reminder to check the decision after its date (staff get a task), an update on a delay after the day it promised (staff get a task), and “Signature received” and the thank-you after 7 days.';

export const confirmMails = (
  check: Pick<MoveCheck, 'lines' | 'mails'>,
  /** The next run, as shown on the page. */
  nextRun: string
): string =>
  `Let the payout e-mails about older payouts go out? ${emails(countOf(check, 'payout_mails_held'))} at the next daily run (${nextRun}), ${emails(countOf(check, 'payout_mails_waiting'))} as soon as what they wait for is done, and later reminders. Check the names in the list first.`;
