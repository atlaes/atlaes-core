import apiClient from './api';

export type OpsSettingKey =
  | 'postal_agent'
  | 'direct_dispatch_operator'
  | 'payout_timers'
  | 'payout_reviews'
  | 'eligibility_exclusions'
  | 'working_calendar'
  | 'refund_documents'
  | 'payout_signing'
  | 'payout_signer'
  | 'summitfx_stall'
  | 'summitfx_portal'
  | 'payout_completion'
  | 'identity_window'
  | 'application_reminders'
  | 'document_reminders'
  | 'review_invitation'
  | 'refund_confirmation'
  | 'staff_task_owners'
  | 'staff_task_targets'
  | 'staff_overdue_alert'
  | 'law_firm_monitor'
  | 'retention_trial_runs'
  | 'office_call_rules'
  | 'objections'
  | 'client_more_time'
  | 'a1002_validity'
  | 'intake_checks'
  | 'statement_warning'
  | 'statement_import'
  | 'letter_translation'
  | 'paper_originals'
  | 'refiling'
  | 'other_refunds'
  | 'friend_referrals'
  | 'inactive_orders'
  | 'survivor_packs'
  | 'older_payout_mails'
  | 'manual_application';

/** The referral card in the client's account; off by default. */
export interface FriendReferralsSetting {
  enabled: boolean;
}

/** Review of orders without an answer; off without a start date. */
export interface InactiveOrdersSetting {
  months: number;
  startsOn: string | null;
}

/** DRV packs of surviving spouses are built here; off by default. */
export interface SurvivorPacksSetting {
  enabled: boolean;
}

/** Turkish citizens in Türkiye: no pack with the V0901; on by default. */
export interface ManualApplicationSetting {
  enabled: boolean;
}

/** A second application after a rejection; empty and off by default. */
export interface RefilingSetting {
  releaseEnabled: boolean;
  letterText: string;
}

/** Calendar days until the law firm overview warns, each on its own. */
export interface LawFirmMonitorSetting {
  postingDays: number;
  lettersDays: number;
  statementsDays: number;
}

/** Calendar days without a bank statement until staff see a warning. */
/** Bank statements: nothing is booked before a person confirmed the file. */
export interface StatementImportSetting {
  confirm_every_file: boolean;
}

/** English translation of DRV letters; off by default. */
export interface LetterTranslationSetting {
  enabled: boolean;
  /** Staff who may check a German original, besides the managers. */
  german_readers: string[];
}

/** GPR: two forms signed by hand and posted to the law firm; empty = off. */
export interface PaperOriginalsSetting {
  firmAddress: string[];
  startsOn: string | null;
  receiptMailFrom: string | null;
}

export interface StatementWarningSetting {
  days: number;
}

/** Names in GPR client e-mails. */
export interface PayoutSignerSetting {
  senderName: string;
  teamName: string;
  caseTeamName: string;
}

/** Funded SummitFX payouts without a dispatch: Needs attention. */
/** Payment portal of the SummitFX operator (lib/summitfx-portal-api.ts). */
export interface SummitFxPortalSetting {
  enabled: boolean;
  /** How long the operator sees a payment after its dispatch. */
  historyDays: number;
  /** Date of birth and home address with the recipient's details. */
  personalDetails: boolean;
}

export interface SummitFxStallSetting {
  workingDays: number;
}

/** GPR: payouts complete after ten working days, from this dispatch day. */
export interface PayoutCompletionSetting {
  /** Null: off. */
  startsOn: string | null;
}

/** GPR: identity step of orders that wait for their filing date. */
export interface IdentityWindowSetting {
  /** Days before the filing date. */
  windowDays: number;
  /** Null: no invitation e-mail. */
  invitationStartsOn: string | null;
}

/** GPR: reminders for applications without an order. */
export interface ApplicationRemindersSetting {
  firstHours: number;
  secondDays: number;
  /** Null: off. */
  startsOn: string | null;
}

/** One sequence: three e-mails, then a staff task. Calendar days. */
export interface DocumentReminderSequence {
  days: [number, number, number];
  followUpDay: number;
  /** Null: off. */
  startsOn: string | null;
}

/** Requests with a date: two e-mails, then a staff task. */
export interface DueDateRemindersSetting {
  windowDays: number;
  officeWorkingDays: number;
  firstAfterDays: number;
  lastBeforeDays: number;
  minSpacingDays: number;
  shortWindowDays: number;
  followUpAfterDays: number;
  /** Null: off. */
  startsOn: string | null;
}

/** GPR: reminders for documents the client still owes. */
export interface DocumentRemindersSetting {
  a1002: DocumentReminderSequence;
  evidence: DocumentReminderSequence;
  officeRequests: DueDateRemindersSetting;
}

/** GPR: the one review invitation per claim. */
export interface ReviewInvitationSetting {
  /** Null: off. */
  startsOn: string | null;
  destination: 'google' | 'provenexpert';
  googleUrl: string | null;
  provenExpertUrl: string | null;
}

/** GPR: the confirmation document, for payouts completed from this day. */
export interface RefundConfirmationSetting {
  /** Null: off. */
  startsOn: string | null;
  /** The firm's approval of one version of the text; null: not recorded. */
  approval: {
    textVersion: string;
    approvedOn: string;
    note: string;
    recordedAt?: string;
  } | null;
}

/** New automatic staff tasks: a staff user id per type, null = nobody. */
export interface StaffTaskOwnersSetting {
  application_review: string | null;
  correction_review: string | null;
  upload_check: string | null;
  /** The client reported a change before their certificate. */
  identity_change_review: string | null;
  eligibility_review: string | null;
  drv_letter: string | null;
  /** A German reader. */
  letter_original: string | null;
  letter_action: string | null;
  /** Managers. */
  rejection_review: string | null;
  objection_deadline: string | null;
  outside_payment: string | null;
  payout_alert: string | null;
  /** A manager. */
  possible_duplicate: string | null;
  /** A manager; preselected when someone asks for an internal review. */
  internal_review: string | null;
  /** A manager. */
  inactive_order: string | null;
  /** Managers. */
  privacy_request: string | null;
  retention_review: string | null;
  /** A manager; reviews cases six months without a decision. */
  senior_review: string | null;
  /** Calls to a pension office. */
  pension_office_call: string | null;
  /** "I need help" and "I need more time" in the client's account. */
  client_request: string | null;
  /** Documents still missing after the reminders. */
  document_follow_up: string | null;
  /** Approved GPR claims whose filing date has come. */
  firm_release: string | null;
  additional_service_check: string | null;
}

/** GPR application: warn the client, or refuse to go on. */
export type IntakeChecksSetting = Record<
  'national_id' | 'expired_passport' | 'po_box' | 'paying_abroad',
  'warn' | 'refuse'
>;

/** How long a certified A1002 can be filed. */
export interface A1002ValiditySetting {
  months: number;
  /** No date entered: count from the upload, or staff enter it first. */
  withoutDate: 'upload' | 'staff';
}

/** Dates the call screen suggests (Berlin working days). */
export interface OfficeCallRulesSetting {
  retryWorkingDays: number;
  daysBeforeClientUpdate: number;
  failedCallsBeforeLetter: number;
  /** Calendar days from a complaint to the call after it. */
  complaintCallDays: number;
}

/** "Other refunds from Germany"; off by default. */
export interface OtherRefundsSetting {
  showCard: boolean;
  /** Counts only while `textVersion` is the text of today. */
  emailApproval: { textVersion: string; note: string } | null;
}

/** Objections: client updates in days, one review in calendar months. */
export interface ObjectionsSetting {
  updateDays: number;
  reviewMonths: number;
}

/** Berlin working days until a new automatic task is due. */
export type StaffTaskTargetsSetting = Record<
  Exclude<
    keyof StaffTaskOwnersSetting,
    | 'privacy_request'
    | 'retention_review'
    | 'pension_office_call'
    | 'rejection_review'
    | 'objection_deadline'
  >,
  number
>;

/** When an overdue staff task is shown to a manager, and to which. */
export interface StaffOverdueAlertSetting {
  afterWorkingDays: number;
  /** Null: every manager sees the alerts. */
  managerId: string | null;
  /** For tasks the first manager has. */
  otherManagerId: string | null;
}

/** "I need more time": days in all per request the client can add. */
export interface ClientMoreTimeSetting {
  maxDays: number;
}

/** Paused: no client can sign a payment instruction. */
export interface PayoutSigningSetting {
  paused: boolean;
}

/** Closed days: payout day counts and the transfer plan skip them. */
export interface WorkingCalendarSetting {
  closures: { date: string; label: string }[];
}

/** GPR: when a missing Bescheid or payment is chased (working days). */
export interface RefundDocumentsSetting {
  missingDecision: { alertDay: number; escalateDay: number };
  missingPayment: { alertDay: number; escalateDay: number };
  teamLead: { name: string; email: string } | null;
  /** Staff user ids: who takes the task over on the escalation day. */
  escalateTo: { first: string | null; second: string | null };
}

/** Escrow payout e-mail timers per product (days unless noted). */
export interface PayoutTimers {
  missingFundsDays: number;
  missingDecisionDays: number;
  lateReviewDays: number;
  reminderDays: number[];
  reviewReminderDaysBefore: number;
  followUpDays: number;
  arrivalCheckWorkingDays: number;
  directArrivalWorkingDays: number | null;
}

export interface PayoutTimersSetting {
  gpr: PayoutTimers;
  bav: PayoutTimers;
}

/** One service at a time; what is not sent keeps its saved value. */
export type PayoutTimersEdit = {
  [P in keyof PayoutTimersSetting]?: Partial<PayoutTimers>;
};

export interface ProductReviews {
  links: { label: string; url: string }[];
  trustpilotBcc: string | null;
}

export interface PayoutReviewsSetting {
  gpr: ProductReviews;
  bav: ProductReviews;
}

/** One service at a time, as above. */
export type PayoutReviewsEdit = Partial<PayoutReviewsSetting>;

/** GPR eligibility check: citizenship + residence pairs we do not serve. */
export interface EligibilityExclusion {
  citizenship: string;
  residence: string;
  note: string | null;
}

export interface EligibilityExclusionsSetting {
  rules: EligibilityExclusion[];
}

export interface PostalAgent {
  /** Printed before the name in the direct DRV cover letter; '' for none. */
  salutation: 'Frau' | 'Herr' | '';
  name: string;
  coLine?: string | null;
  street: string;
  postalCode: string;
  city: string;
}

export interface DispatchOperator {
  name: string;
}

export interface OpsSetting {
  key: OpsSettingKey;
  label: string;
  value: unknown;
  /** 'default' = built-in fallback, nothing saved yet. */
  source: 'admin' | 'default';
  updatedAt: string | null;
  updatedByEmail: string | null;
  /** refund_confirmation: the text an approval is recorded for. */
  textVersion?: string;
  /** other_refunds: the German e-mail an approval is recorded for. */
  emailText?: { subject: string; body: string };
}

export async function getOpsSettings(): Promise<OpsSetting[]> {
  const { data } = await apiClient.get('/admin/integrations/ops-settings');
  return data.settings;
}

/** 400 → { error, issues: [{ path, message }] } (shown via ErrorText). */
export async function saveOpsSetting(
  key: 'postal_agent',
  value: PostalAgent
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'direct_dispatch_operator',
  value: DispatchOperator
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'payout_timers',
  value: PayoutTimersEdit
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'payout_reviews',
  value: PayoutReviewsEdit
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'eligibility_exclusions',
  value: EligibilityExclusionsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'working_calendar',
  value: WorkingCalendarSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'refund_documents',
  value: RefundDocumentsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'payout_signing',
  value: PayoutSigningSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'payout_signer',
  value: PayoutSignerSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'summitfx_stall',
  value: SummitFxStallSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'summitfx_portal',
  value: SummitFxPortalSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'payout_completion',
  value: PayoutCompletionSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'paper_originals',
  value: PaperOriginalsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'identity_window',
  value: IdentityWindowSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'application_reminders',
  value: ApplicationRemindersSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'document_reminders',
  value: DocumentRemindersSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'inactive_orders',
  value: InactiveOrdersSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'review_invitation',
  value: ReviewInvitationSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'refund_confirmation',
  value: RefundConfirmationSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'staff_task_owners',
  value: StaffTaskOwnersSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'staff_task_targets',
  value: StaffTaskTargetsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'staff_overdue_alert',
  value: StaffOverdueAlertSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'law_firm_monitor',
  value: LawFirmMonitorSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'office_call_rules',
  value: OfficeCallRulesSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'objections',
  value: ObjectionsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'client_more_time',
  value: ClientMoreTimeSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'a1002_validity',
  value: A1002ValiditySetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'manual_application',
  value: ManualApplicationSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'intake_checks',
  value: IntakeChecksSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'statement_import',
  value: StatementImportSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'letter_translation',
  value: LetterTranslationSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'friend_referrals',
  value: FriendReferralsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'refiling',
  value: RefilingSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'survivor_packs',
  value: SurvivorPacksSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'statement_warning',
  value: StatementWarningSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: 'other_refunds',
  value: OtherRefundsSetting
): Promise<OpsSetting>;
export async function saveOpsSetting(
  key: OpsSettingKey,
  value:
    | PostalAgent
    | DispatchOperator
    | PayoutTimersEdit
    | PayoutReviewsEdit
    | EligibilityExclusionsSetting
    | PayoutCompletionSetting
    | IdentityWindowSetting
    | ApplicationRemindersSetting
    | DocumentRemindersSetting
    | WorkingCalendarSetting
    | RefundDocumentsSetting
    | PayoutSigningSetting
    | PayoutSignerSetting
    | SummitFxStallSetting
    | SummitFxPortalSetting
    | StaffTaskOwnersSetting
    | FriendReferralsSetting
    | StaffTaskTargetsSetting
    | StaffOverdueAlertSetting
    | LawFirmMonitorSetting
    | OfficeCallRulesSetting
    | ObjectionsSetting
    | ClientMoreTimeSetting
    | A1002ValiditySetting
    | IntakeChecksSetting
    | StatementWarningSetting
    | StatementImportSetting
    | LetterTranslationSetting
    | PaperOriginalsSetting
    | RefilingSetting
    | OtherRefundsSetting
    | SurvivorPacksSetting
    | ManualApplicationSetting
): Promise<OpsSetting> {
  const { data } = await apiClient.put(
    `/admin/integrations/ops-settings/${key}`,
    value
  );
  return data.setting;
}
