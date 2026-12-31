/**
 * What staff read in the contact history of a client. Tested in
 * packages/functions/src/services/contact-history/screen-rules.test.ts, so
 * import types only.
 */
import type {
  ContactEntryView,
  ContactHistoryView,
  OptionalEmailView,
} from './contact-history-api';

type FormatDate = (iso: string, time?: boolean) => string;

const OPTIONAL_KINDS: Record<string, string> = {
  company_pension: 'Company pension',
  income_tax: 'Income tax refund',
  referral: 'Referral',
};
export const optionalKind = (kind: string) => OPTIONAL_KINDS[kind] ?? kind;

const CODES: Record<string, string> = {
  // Reminders and identity step
  application_first: 'First reminder: unfinished application',
  application_second: 'Second reminder: unfinished application',
  identity_invitation_sent: 'Invitation to the identity step',
  identity_invitation_sent_again: 'Invitation to the identity step, sent again',
  identity_link_resent: 'Link to the identity step',
  review_file_from_confirm_sent: 'Filing date confirmed',
  // What we asked for, and the end of a claim
  request_opened: 'Request to the client',
  request_reopened: 'Request to the client, asked again',
  correction_request_emailed: 'E-mail with the correction request',
  confirm_stop: 'Stopped the application before sending it',
  claim_stopped_emailed: 'E-mail that the application was stopped',
  contract_withdrawal: 'Withdrew from the contract',
  withdrawal_confirmation_emailed: 'E-mail that confirms the withdrawal',
  // The client in the account
  uploaded: 'Uploaded a file for a request',
  answered: 'Answered a request',
  help_asked: 'Asked for help with a request',
  more_time: 'Asked for more time',
  // The pension office
  status_enquiry: 'Pension office: status enquiry',
  office_reply: 'Pension office: reply',
  unsuccessful_attempt: 'Pension office: not reached',
  written_reminder: 'Pension office: written reminder',
  complaint: 'Pension office: complaint',
  info_request: 'Pension office: asks for information',
  documents_forwarded: 'Pension office: documents forwarded',
  transfer: 'Pension office: case transferred',
  // Other refunds from Germany
  check_files_added: 'Other refunds: client sent documents',
  check_help_asked: 'Other refunds: client asked for help',
  check_next_step_wanted: 'Other refunds: client wants the next step',
  check_finding_published: 'Other refunds: result shown in the account',
  // What the client said about e-mails
  optional_given: 'Allowed optional e-mails',
  optional_opted_out: 'Wants no optional e-mails',
  optional_cleared: 'Opt-out from optional e-mails taken back as a mistake',
  optional_ask_again:
    'Review opt-out taken back by staff: ask again before optional e-mails',
  review_opted_out: 'Wants no review requests',
  reminders_stopped: 'Stopped the application reminders',
};

const KINDS: Record<ContactEntryView['kind'], string> = {
  client_update: 'Client update',
  message: 'E-mail from the team',
  payout: 'Payout e-mail',
  reminder: 'Reminder',
  identity: 'Identity step',
  guide: 'Requested guide or result',
  optional: 'Optional e-mail',
  office_contact: 'Contact with the pension office',
  request: 'Request to the client',
  answer: 'Answer to a request',
  ended: 'Claim ended by the client',
  letter: 'Letter uploaded by the client',
  choice: 'Choice about e-mails',
};

/** `payoutLabels`: the names of the payout e-mails on the claim page. */
export function entryTitle(
  e: Pick<ContactEntryView, 'kind' | 'code'>,
  payoutLabels: Record<string, string> = {}
): string {
  const kind = KINDS[e.kind];
  if (!e.code) return kind;
  if (e.kind === 'payout') return `${kind}: ${payoutLabels[e.code] ?? e.code}`;
  if (e.kind === 'optional') return `${kind}: ${optionalKind(e.code)}`;
  if (e.kind === 'client_update') return `${kind} (${e.code})`;
  return CODES[e.code] ?? kind;
}

/** What nothing on the platform writes down, so the list cannot have it. */
export const NOT_LISTED =
  'Not recorded, so not listed: sign-in links, automatic confirmations of the website, the payout notices “You can continue with your payout” and “Your payout details were updated”, and the link to the identity step after a checked change. The e-mails about a correction, a stopped application or a withdrawal are listed from the day this list was added; before that only the request, the stop or the withdrawal itself.';

const FROM = {
  optional: 'wants no optional e-mails',
  review: 'asked for no review requests, which counts here too',
  reminders: 'stopped the application reminders, which counts here too',
};

export function permissionText(
  p: ContactHistoryView['permission'],
  date: FormatDate
): string {
  if (p.state === 'not_given')
    return 'Not given. The client gets no optional e-mails.';
  const since = p.since ? ` since ${date(p.since)}` : '';
  return p.state === 'given'
    ? `Given${since}`
    : `None${since}: the client ${FROM[p.from ?? 'optional']}.`;
}

const STOPS: Record<NonNullable<ContactHistoryView['stop']>, string> = {
  not_given: 'the client has not allowed optional e-mails',
  opted_out: 'the client wants none',
  no_address: 'there is no confirmed e-mail address',
  privacy: 'there is a privacy request',
  contact_paused: 'contact with the client is paused',
  payment_problem: 'a payout is on hold or a payment problem is open',
};

/** As in the handover: "Scheduled for 22 January", with why it moved. */
export function optionalEmailText(
  o: OptionalEmailView,
  stop: ContactHistoryView['stop'],
  date: FormatDate
): string {
  if (o.status === 'sent') return o.sentAt ? `Sent ${date(o.sentAt)}` : 'Sent';
  if (o.status === 'sending')
    return 'Not certain whether it went out. It is not sent again.';
  if (o.status === 'cancelled')
    return `Not sent${o.cancelReason ? `: ${o.cancelReason}` : ''}`;
  const moved =
    o.movedReason === 'spacing'
      ? ` · Originally due ${date(o.dueOn)} · Moved automatically: seven days between optional e-mails`
      : '';
  return `${stop ? 'Due' : 'Scheduled for'} ${date(o.plannedOn)}${moved}${
    stop ? ` · Waiting: ${STOPS[stop]}` : ''
  }`;
}
