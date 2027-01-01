/**
 * The Settings page in the eight groups of the handover (v1.2 ch. 12): which
 * section is in which group, and for each one the service it counts for,
 * what sets it off and who gets or sees the result. Tested in
 * packages/functions/src/utils/settings-groups.test.ts.
 *
 * A new section, also one that only shows or links something: one entry here
 * and its own component, imported from '@/components/…', in
 * components/settings/SettingsSections.tsx. Nothing else, and never a card
 * on the page itself. The id is the #… of its link. `keys` only for saved
 * settings it edits.
 */

export const SETTINGS_GROUPS = [
  { key: 'team', label: 'Team & permissions' },
  { key: 'tasks', label: 'Tasks & deadlines' },
  { key: 'applications', label: 'Applications & reminders' },
  { key: 'communication', label: 'Customer communication' },
  { key: 'payments', label: 'Payments & invoicing' },
  { key: 'eligibility', label: 'Eligibility & directories' },
  { key: 'privacy', label: 'Privacy & retention' },
  { key: 'integrations', label: 'Integrations' },
] as const;

export type SettingsGroup = (typeof SETTINGS_GROUPS)[number]['key'];

/** "other": does not count for a German pension refund of today. */
export type SettingsService = 'gpr' | 'all' | 'other';

export interface SettingsSection {
  id: string;
  group: SettingsGroup;
  service: SettingsService;
  /** Named instead of the service, where that is not exact enough. */
  appliesTo?: string;
  /** What sets it off. */
  trigger: string;
  /** Who gets, sees or does something because of it. */
  recipient: string;
  /** The saved settings it edits; none for links and lists. */
  keys?: readonly string[];
}

export const SERVICE_LABEL: Record<SettingsService, string> = {
  gpr: 'German pension refund',
  all: 'All services',
  other: 'CompanyPension',
};

const SECTIONS = [
  // Team & permissions
  {
    id: 'staff-roles',
    group: 'team',
    service: 'all',
    trigger: 'A change of a role counts from the next step that person takes',
    recipient: 'ATLAES staff',
  },
  {
    id: 'law-firms',
    group: 'team',
    service: 'all',
    trigger: 'Invitations and rights are set on the page Law firms',
    recipient: 'Members of the law firms',
  },
  {
    id: 'absence-cover',
    group: 'team',
    service: 'gpr',
    trigger: 'From the first to the last day of an absence',
    recipient: 'The substitute; without one, the managers',
  },
  {
    id: 'customer-views',
    group: 'team',
    service: 'gpr',
    trigger: 'Staff open a client’s account read-only',
    recipient: 'Managers see the list; the client is not told',
  },
  // Tasks & deadlines
  {
    id: 'task-owners',
    group: 'tasks',
    service: 'gpr',
    trigger: 'The platform opens a task',
    recipient: 'The person chosen here',
    keys: ['staff_task_owners'],
  },
  {
    id: 'task-targets',
    group: 'tasks',
    service: 'gpr',
    trigger:
      'The platform opens a task, a task is overdue, or a client asks for more time',
    recipient: 'The owner of the task, and a manager when it is overdue',
    keys: ['staff_task_targets', 'staff_overdue_alert', 'client_more_time'],
  },
  {
    id: 'working-calendar',
    group: 'tasks',
    service: 'all',
    trigger:
      'Working days are counted: for payouts, refund documents and the transfer plan, for due dates and overdue alerts of staff tasks, and for suggested office calls',
    recipient:
      'Staff, whose dates and alerts move; a closed day sends nothing by itself',
    keys: ['working_calendar'],
  },
  {
    id: 'office-calls',
    group: 'tasks',
    service: 'gpr',
    trigger:
      'A failed call, a promised client update, or a complaint that was sent',
    recipient: 'Staff who call the pension offices',
    keys: ['office_call_rules'],
  },
  {
    id: 'objections',
    group: 'tasks',
    service: 'gpr',
    trigger: 'An objection is pending',
    recipient: 'The client gets the updates, staff the review',
    keys: ['objections'],
  },
  {
    id: 'law-firm-monitor',
    group: 'tasks',
    service: 'gpr',
    trigger: 'Days without a posting, a DRV letter or an account statement',
    recipient: 'Managers, on Home; the law firm is not contacted',
    keys: ['law_firm_monitor'],
  },
  {
    id: 'scheduled-runs',
    group: 'tasks',
    service: 'all',
    trigger: 'Every day or every hour',
    recipient: 'Managers check here whether each run worked',
  },
  {
    id: 'after-update',
    group: 'tasks',
    service: 'all',
    trigger: 'The platform was updated while claims and payouts were under way',
    recipient:
      'Managers see what needs a person and allow the e-mails about older payouts',
    keys: ['older_payout_mails'],
  },
  // Applications & reminders
  {
    id: 'application-reminders',
    group: 'applications',
    service: 'gpr',
    trigger: 'The client’s last step in an application without an order',
    recipient: 'The client, by e-mail',
    keys: ['application_reminders'],
  },
  {
    id: 'identity-window',
    group: 'applications',
    service: 'gpr',
    trigger: 'The earliest filing date comes near',
    recipient: 'The client, by one e-mail',
    keys: ['identity_window'],
  },
  {
    id: 'document-reminders',
    group: 'applications',
    service: 'gpr',
    trigger: 'A requested document has not arrived',
    recipient: 'The client by e-mail, then staff by a task',
    keys: ['document_reminders'],
  },
  {
    id: 'due-date-reminders',
    group: 'applications',
    service: 'gpr',
    trigger: 'A request with a date is not answered',
    recipient: 'The client by e-mail, then staff by a task',
    keys: ['document_reminders'],
  },
  {
    id: 'inactive-orders',
    group: 'applications',
    service: 'gpr',
    trigger: 'An order has had no answer for months',
    recipient: 'A manager, by a task; the client is not written to',
    keys: ['inactive_orders'],
  },
  {
    id: 'intake-checks',
    group: 'applications',
    service: 'gpr',
    trigger: 'The client fills in the application',
    recipient: 'The client, on the screen, and the ATLAES check',
    keys: ['intake_checks'],
  },
  {
    id: 'a1002-validity',
    group: 'applications',
    service: 'gpr',
    trigger: 'A case is released to the law firm',
    recipient: 'Staff, and the client when a new form is needed',
    keys: ['a1002_validity'],
  },
  {
    id: 'paper-originals',
    group: 'applications',
    service: 'gpr',
    trigger: 'An order on or after the start day',
    recipient: 'The client, who posts the originals to the law firm',
    keys: ['paper_originals'],
  },
  {
    id: 'survivor-packs',
    group: 'applications',
    service: 'gpr',
    trigger: 'The pack of a surviving spouse is built or released',
    recipient: 'Staff and the law firm',
    keys: ['survivor_packs'],
  },
  {
    id: 'manual-application',
    group: 'applications',
    service: 'gpr',
    trigger: 'A pack is built or a case is released',
    recipient: 'Staff',
    keys: ['manual_application'],
  },
  {
    id: 'second-application',
    group: 'applications',
    service: 'gpr',
    trigger: 'Staff prepare a second application after a rejection',
    recipient: 'Staff and the law firm',
    keys: ['refiling'],
  },
  {
    id: 'direct-filing',
    group: 'applications',
    service: 'other',
    appliesTo:
      'CompanyPension, KVBW, VddB, VddKO, and German refunds that were already filed without the law firm',
    trigger: 'Papers are made or posted without the law firm',
    recipient: 'Printed on the papers, or filled in as the sender',
    keys: ['postal_agent', 'direct_dispatch_operator'],
  },
  // Customer communication
  {
    id: 'client-names',
    group: 'communication',
    service: 'gpr',
    trigger: 'An e-mail to a client is written',
    recipient: 'The client, as sender and signature',
    keys: ['payout_signer'],
  },
  {
    id: 'letter-translation',
    group: 'communication',
    service: 'gpr',
    trigger: 'A DRV letter comes in',
    recipient: 'Staff who read the letters',
    keys: ['letter_translation'],
  },
  {
    id: 'refund-confirmation',
    group: 'communication',
    service: 'gpr',
    trigger: 'A payout completes',
    recipient: 'The client, as a document in the account',
    keys: ['refund_confirmation'],
  },
  {
    id: 'reviews',
    group: 'communication',
    service: 'gpr',
    trigger: 'The money arrived, or the payout completed without an answer',
    recipient: 'The client, by e-mail, once per case',
    keys: ['payout_reviews', 'review_invitation'],
  },
  {
    id: 'other-refunds',
    group: 'communication',
    service: 'gpr',
    trigger: 'The client opens the account while this is on',
    recipient: 'The client, in the account',
    keys: ['other_refunds'],
  },
  {
    id: 'friend-referrals',
    group: 'communication',
    service: 'gpr',
    trigger: 'A refund is complete while this is on',
    recipient: 'The client, in the account, and friends on the public forms',
    keys: ['friend_referrals'],
  },
  {
    id: 'reviews-companypension',
    group: 'communication',
    service: 'other',
    trigger: 'The expected arrival of the money has passed',
    recipient: 'The client, by e-mail, once',
    keys: ['payout_reviews'],
  },
  // Payments & invoicing
  {
    id: 'payout-signing',
    group: 'payments',
    service: 'all',
    trigger: 'A payment instruction is ready to sign',
    recipient: 'Clients',
    keys: ['payout_signing'],
  },
  {
    id: 'payout-accounts',
    group: 'payments',
    service: 'all',
    trigger: 'The payout queue plans a transfer',
    recipient:
      'The law firm sends the money there; operations hears of changes',
  },
  {
    id: 'payout-reminders',
    group: 'payments',
    service: 'gpr',
    trigger: 'The invitation to sign, a transfer, or a decision to review',
    recipient: 'The client by e-mail, then staff by a task',
    keys: ['payout_timers'],
  },
  {
    id: 'refund-documents',
    group: 'payments',
    service: 'gpr',
    trigger: 'Only the payment or only the Bescheid has arrived',
    recipient: 'The case owner, then the person chosen here',
    keys: ['refund_documents'],
  },
  {
    id: 'summitfx-stall',
    group: 'payments',
    service: 'gpr',
    trigger: 'The law firm has funded a SummitFX payout',
    recipient: 'Staff, on Payouts',
    keys: ['summitfx_stall'],
  },
  {
    id: 'summitfx-portal',
    group: 'payments',
    service: 'gpr',
    trigger: 'A payout goes through SummitFX while the portal is on',
    recipient: 'The operators of SummitFX',
    keys: ['summitfx_portal'],
  },
  {
    id: 'payout-completion',
    group: 'payments',
    service: 'gpr',
    trigger: 'No answer after the last transfer',
    recipient: 'Nobody is written to; the payout is completed',
    keys: ['payout_completion'],
  },
  {
    id: 'statement-warning',
    group: 'payments',
    service: 'all',
    trigger: 'No account statement has been uploaded for days',
    recipient: 'Staff, on Home and in Funds received',
    keys: ['statement_warning'],
  },
  {
    id: 'statement-booking',
    group: 'payments',
    service: 'all',
    trigger: 'An account statement is uploaded',
    recipient: 'Staff who confirm it',
    keys: ['statement_import'],
  },
  {
    id: 'payout-reminders-companypension',
    group: 'payments',
    service: 'other',
    trigger:
      'A decision, funds, the invitation to sign, or a transfer is recorded',
    recipient: 'The client by e-mail, and staff by a task',
    keys: ['payout_timers'],
  },
  // Eligibility & directories
  {
    id: 'eligibility-rules',
    group: 'eligibility',
    service: 'gpr',
    trigger: 'A visitor does the eligibility check',
    recipient: 'The visitor, on the result page',
    keys: ['eligibility_exclusions'],
  },
  {
    id: 'pension-offices',
    group: 'eligibility',
    service: 'gpr',
    trigger: 'An office is chosen for a case or a call',
    recipient: 'Staff who work with the offices',
  },
  {
    id: 'directories',
    group: 'eligibility',
    service: 'all',
    trigger: 'A client types the name of an employer',
    recipient: 'The client, as a suggestion in the form',
  },
  // Privacy & retention
  {
    id: 'retention',
    group: 'privacy',
    service: 'gpr',
    trigger: 'A retention period ends, or a person makes a request',
    recipient: 'Managers approve each step',
    keys: ['retention_trial_runs'],
  },
  // Integrations
  {
    id: 'lexware',
    group: 'integrations',
    service: 'all',
    trigger:
      'Refund: the decision is matched to the funds. CompanyPension: the funds are recorded',
    recipient: 'Lexware Office creates the ATLAES invoice',
  },
] as const satisfies readonly SettingsSection[];

export type SettingsSectionId = (typeof SECTIONS)[number]['id'];

export const SETTINGS_SECTIONS: readonly (SettingsSection & {
  id: SettingsSectionId;
})[] = SECTIONS;

/** The sections of a group; those of other services at the end, apart. */
export function sectionsOf(group: SettingsGroup) {
  const all = SETTINGS_SECTIONS.filter((s) => s.group === group);
  return {
    main: all.filter((s) => s.service !== 'other'),
    other: all.filter((s) => s.service === 'other'),
  };
}

export const appliesTo = (s: SettingsSection): string =>
  s.appliesTo ?? SERVICE_LABEL[s.service];

/**
 * The open group. A section (#…, without the #) decides before ?group=, so
 * that a link made before the groups still lands on its section.
 */
export function settingsGroupOf(
  hash: string,
  group: string | null
): SettingsGroup {
  return (
    SETTINGS_SECTIONS.find((s) => s.id === hash)?.group ??
    SETTINGS_GROUPS.find((g) => g.key === group)?.key ??
    SETTINGS_GROUPS[0].key
  );
}

/** The link to a section, for other pages. */
export const settingsHref = (id: SettingsSectionId): string =>
  `/settings?group=${settingsGroupOf(id, null)}#${id}`;
