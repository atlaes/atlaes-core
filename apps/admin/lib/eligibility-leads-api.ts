import apiClient from './api';
import type { ReminderStatus } from './application-reminder-rules';

// Client for /api/admin/eligibility-leads — records from the GPR
// eligibility check (/check/3-step): free-review requests, filing-date
// reminders and the answers a visitor confirmed at sign-up.

export type EligibilityLeadKind = 'review' | 'reminder' | 'signup';
export type EligibilityLeadStatus = 'open' | 'replied' | 'closed';

export interface EligibilityAnswers {
  citizenship?: string;
  secondCitizenship?: string | null;
  residence?: string;
  lastContributionMonth?: string;
  localPension?: string | null;
  localPensionEndMonth?: string | null;
  effectiveLastMonth?: string;
  germanMonths?: string | null;
  [key: string]: unknown;
}

export interface EligibilityLead {
  id: string;
  type: string;
  createdAt: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  message: string | null;
  ruleSet: string | null;
  result: string | null;
  blockReason: string | null;
  answers: EligibilityAnswers | null;
  fileFrom: string | null;
  reminderDueOn: string | null;
  reminderSentAt: string | null;
  /** The person ordered first; the reminder is not sent. */
  reminderStoppedAt: string | null;
  attestedAt: string | null;
  status: string | null;
  repliedAt: string | null;
  teamNoticeSentAt: string | null;
  referrer: string | null;
  landingPage: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmTerm: string | null;
  utmContent: string | null;
  gclid: string | null;
  fbclid: string | null;
  via: string | null;
  partner: string | null;
  placement: string | null;
}

export type SignupStatus =
  | 'registered'
  | 'in_progress'
  | 'dormant'
  | 'order_placed';

/** `no_account` and `ended` are outside the four statuses of the filter. */
export type SignupState = SignupStatus | 'no_account' | 'ended';

export interface EligibilityLeadListItem extends EligibilityLead {
  source: { key: string; label: string };
  /** Sign-ups only. */
  signup: {
    state: SignupState;
    lastActivityAt: string | null;
    lastStep: { key: string; label: string } | null;
    claimId: string | null;
    claimRef: string | null;
    claimName: string | null;
    /** The account's address today, when it differs from the sign-up's. */
    accountEmail: string | null;
    /** The two reminders for an application without an order. */
    reminders: ReminderStatus | null;
  } | null;
  /** Free reviews only: the staff task and who replied. */
  followUp: {
    task: {
      id: string;
      status: string;
      dueDate: string;
      owner: string | null;
    } | null;
    repliedBy: string | null;
  } | null;
}

export interface EligibilityLeadQuery {
  type: EligibilityLeadKind;
  /** One record: the link from a staff task. */
  id?: string;
  search: string;
  /** YYYY-MM-DD, Berlin days, inclusive. */
  from: string;
  to: string;
  source: string;
  status: string;
  page: number;
}

export interface EligibilityLeadList {
  leads: EligibilityLeadListItem[];
  total: number;
  page: number;
  limit: number;
  /** Matches per tab for the same search, dates and source. */
  tabCounts: Record<EligibilityLeadKind, number>;
  /** Records per status in this tab; for order_placed: orders (claims). */
  statusCounts: Record<string, number>;
}

export interface EligibilityLeadSource {
  key: string;
  label: string;
  count: number;
}

export const SIGNUP_STATE_LABELS: Record<SignupState, string> = {
  registered: 'Registered',
  in_progress: 'In progress',
  dormant: 'Dormant',
  order_placed: 'Order placed',
  no_account: 'No account yet',
  ended: 'Stopped before an order',
};

/** Status filter per tab, in display order. */
export const LEAD_STATUS_OPTIONS: Record<
  EligibilityLeadKind,
  { value: string; label: string }[]
> = {
  review: [
    { value: 'open', label: 'Open' },
    { value: 'replied', label: 'Replied' },
    { value: 'closed', label: 'Closed' },
  ],
  reminder: [
    { value: 'waiting', label: 'Not sent yet' },
    { value: 'sent', label: 'Sent' },
    { value: 'stopped', label: 'Stopped: ordered' },
  ],
  signup: (
    ['registered', 'in_progress', 'dormant', 'order_placed'] as const
  ).map((value) => ({ value, label: SIGNUP_STATE_LABELS[value] })),
};

export const BLOCK_REASON_LABELS: Record<string, string> = {
  citizenship: 'Citizenship',
  'residence-eu-uk': 'Residence in the EU or the UK',
  'residence-india': 'Residence in India',
  'residence-israel': 'Residence in Israel',
  'residence-exyu': 'Residence in a former Yugoslav state',
  'local-insurance': 'Local pension insurance',
  'sixty-months': '60+ German contribution months',
  'service-excluded': 'Country we do not serve',
  'no-refundable-months': 'East Germany up to June 1990 only',
};

export const RESULT_LABELS: Record<string, string> = {
  PROCEED: 'Can file now',
  PROCEED_FROM_DATE: 'Can file from a date',
  NOT_NOW: 'Not now',
};

export const ANSWER_LABELS: Record<string, string> = {
  citizenship: 'Citizenship',
  secondCitizenship: 'Second citizenship',
  residence: 'Residence',
  lastContributionMonth: 'Last German contribution',
  localPension: 'Local pension insurance',
  localPensionEndMonth: 'Local insurance ended',
  effectiveLastMonth: 'Effective last month',
  germanMonths: 'German contribution months',
  contributionMonths: 'Months given in the partner widget',
};

export const ANSWER_VALUE_LABELS: Record<string, Record<string, string>> = {
  localPension: {
    no: 'No',
    'yes-currently': 'Yes, currently',
    'not-any-more': 'Not any more',
  },
  germanMonths: { lt60: 'Fewer than 60', '60plus': '60 or more' },
};

export async function getEligibilityLeads(
  query: EligibilityLeadQuery
): Promise<EligibilityLeadList> {
  // Empty filters are "no filter" for the server.
  const { data } = await apiClient.get('/admin/eligibility-leads', {
    params: query,
  });
  return data;
}

export async function getEligibilityLeadSources(
  type: EligibilityLeadKind
): Promise<EligibilityLeadSource[]> {
  const { data } = await apiClient.get('/admin/eligibility-leads/sources', {
    params: { type },
  });
  return data.sources;
}

export async function setEligibilityLeadStatus(
  id: string,
  status: EligibilityLeadStatus
): Promise<EligibilityLead> {
  const { data } = await apiClient.post(
    `/admin/eligibility-leads/${id}/status`,
    { status }
  );
  return data.lead;
}

/** Excluded checks per exclusion rule (anonymous counts). */
export interface ExclusionStat {
  citizenship: string;
  residence: string;
  total: number;
  last30Days: number;
  lastAt: string | null;
}

export async function getExclusionStats(): Promise<ExclusionStat[]> {
  const { data } = await apiClient.get('/admin/eligibility-exclusions/stats');
  return data.stats;
}
