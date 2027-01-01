/**
 * Staff roles and what each may do (handover v1.2 ch. 02). Pure.
 *
 * `users.role = 'admin'` still decides who gets into the admin at all;
 * the staff role narrows what an admin may do there. To restrict a new
 * action: add a capability here, give it to the roles that have it, and
 * put `requireCapability('…')` (middleware/roles.ts) on its route.
 */

export const STAFF_ROLES = ['manager', 'case_manager', 'caller'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  manager: 'Manager',
  case_manager: 'Case manager',
  caller: 'Caller',
};

/** Capability → what it allows, worded to follow "Only a manager can". */
export const CAPABILITIES = {
  /** The admin in general. Without it only the caller routes are open. */
  'cases.work': 'work on claims, letters and payments',
  /** Pension office calls: list, contact history, result, next action. */
  'calls.work': 'work on pension office calls',
  /** Hotline, telephone hours and notes; adding an office is `settings.edit`. */
  'offices.edit': 'change the details of a pension office',
  /** Read-only, one claim, 15 minutes, logged (services/customer-view.ts). */
  'customer.view_as': 'open the read-only view of a client account',
  'customer.contact': 'write to clients or set a task in their account',
  /** The text names another day than the plan, and that is right. */
  'updates.override_follow_up':
    'send an update whose follow-up date differs from the planned one',
  /** Personal sender, photo and signature (client-updates/takeover.ts). */
  'customer.takeover': 'take over the contact with a client personally',
  'tasks.manage': 'change tasks that belong to someone else',
  /** Home: Team Overview and Management. */
  'team.view': 'see the work of the whole team',
  /** The authorised reviewers (ch. 02 "Internal advice"). */
  'internal_reviews.answer': 'answer an internal review',
  /** The page "Privacy requests": requests, retention rules, trial runs. */
  'privacy.manage': 'manage privacy requests and the retention rules',
  'staff.manage': 'manage staff roles and reset authenticators',
  /** Portal members, their rights and the firm's IP allowlist. */
  'law_firm_members.manage': 'manage law firm members and their rights',
  'settings.edit': 'open or change the settings',
  'payout_accounts.edit': 'open or change the payout accounts',
  'integrations.edit': 'open or change the integrations',
  /** The employer directory and its scheme evidence (ch. 10). */
  'employers.edit': 'change the employer directory',
  'partners.manage': 'manage partners and introductions',
  /** "Show bank details" of a signed payout; every look is logged. */
  'payout.bank_details': 'see the full bank details of a payout',
  'payout_hold.release': 'lift a payout hold',
  'money.reassign': 'reassign money that was already booked',
  'money.approve_difference':
    'approve an amount difference or a further payment',
  /** Full access to closed claims, and giving it to case managers per claim. */
  'closed_cases.manage': 'open restricted files of a closed case or change it',
  /** GPR: the release is always a person's (services/firm-release.ts). */
  'claims.release': 'release a case to the law firm',
  /** GPR: another form than the V0901 (services/manual-application). */
  'applications.by_hand': 'record that an application was prepared by hand',
  /** GPR: eligibility after the order (services/eligibility-decisions.ts). */
  'claims.decide':
    'decide whether a claim is eligible, close it or open it again',
  /** GPR, after the client submitted (services/identity-corrections.ts). */
  'client_identity.correct':
    'correct the name, birth date or passport details of a client',
  /** GPR: hold and resume after the release (services/correction-holds.ts). */
  'correction_holds.manage':
    'hold a released case for a correction or resume it',
  'correction_holds.settle': 'decide on a held case that was already posted',
  /** GPR: rejections, objection deadlines (services/drv-rejections). */
  'rejections.decide':
    'record a rejection by the pension office or decide on its objection deadline',
  /** GPR: complaints about the delay (services/complaints). */
  'complaints.decide': 'decide on a complaint to the pension office',
  /** Rewards, corrections, bank details (services/friend-referrals). */
  'friend_rewards.decide': 'decide on friend referrals and their rewards',
  /** GPR: orders without an answer for 24 months (services/inactive-orders). */
  'inactive_orders.decide': 'decide on an order the client left unanswered',
  /** A rejection by its wording, published as a refund decision after all. */
  'decision.override_type': 'overrule the type of a letter',
  /** Creates the invoice although Lexware may already hold one. */
  'invoices.confirm_absent': 'confirm that a document is not in Lexware',
  'finance.view': 'see financial totals and settlement exports',
  'statements.download': 'download original bank statements',
} as const;
export type Capability = keyof typeof CAPABILITIES;

const CASE_MANAGER: readonly Capability[] = [
  'cases.work',
  'calls.work',
  'customer.contact',
  'customer.view_as',
  'claims.release',
  'client_identity.correct',
  'correction_holds.manage',
  'employers.edit',
  'payout.bank_details',
];

export const ROLE_CAPABILITIES: Record<StaffRole, readonly Capability[]> = {
  manager: Object.keys(CAPABILITIES) as Capability[],
  case_manager: CASE_MANAGER,
  caller: ['calls.work', 'offices.edit'],
};

export function isStaffRole(value: unknown): value is StaffRole {
  return (STAFF_ROLES as readonly unknown[]).includes(value);
}

export function can(role: StaffRole, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role].includes(capability);
}

/**
 * Admins nobody assigned a role: full access, as before roles existed. A
 * manager sets the other roles under Settings.
 */
export const DEFAULT_STAFF_ROLE: StaffRole = 'manager';

export function forbiddenMessage(capability: Capability): string {
  const who =
    ROLE_CAPABILITIES.case_manager.includes(capability) &&
    !ROLE_CAPABILITIES.caller.includes(capability)
      ? 'a manager or case manager'
      : ROLE_CAPABILITIES.caller.includes(capability)
        ? 'a manager or caller'
        : 'a manager';
  return `Only ${who} can ${CAPABILITIES[capability]}. Please ask a manager.`;
}
