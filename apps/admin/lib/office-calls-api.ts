import apiClient from './api';
import type { ClaimCaseType } from './admin-api';
import type { TaskPerson } from './staff-tasks-api';

/** What a call means for the client: tell them now, with the next update. */
export type ClientUpdateChoice = 'now' | 'next' | 'none';

/** Pension office calls (backend routes/office-calls-admin.ts). */
export interface CallItem {
  key: string;
  claimId: string;
  clientName: string;
  caseType: ClaimCaseType;
  reference: string | null;
  office: string | null;
  officeId: string | null;
  label: string;
  detail: string | null;
  /** YYYY-MM-DD */
  dueDate: string;
  time: string | null;
  agreed: boolean;
  urgent: boolean;
  overdue: boolean;
  hardDeadline: string | null;
  taskId: string | null;
  owner: { id: string; name: string } | null;
  coverFor: string | null;
  /** The call after a complaint. */
  complaint: boolean;
  mine: boolean;
  postedOn: string | null;
  elapsedPercent: number | null;
  promisedUpdate: string | null;
  lastResult: {
    date: string;
    reached: boolean;
    outcome: string;
    uncertain: boolean;
  } | null;
}

export interface CallHistoryEntry {
  id: string;
  date: string;
  type: string;
  channel: string;
  reached: boolean;
  personReached: string | null;
  outcome: string;
  clientNote: string | null;
  clientUpdate: ClientUpdateChoice | null;
  /** A client update went out after it. */
  told: boolean;
  uncertain: boolean;
  newOffice: string | null;
  loggedBy: string | null;
  loggedAt: string | null;
  nextDue: string | null;
  correctsId: string | null;
  correctedById: string | null;
  current: boolean;
}

export interface Elapsed {
  postedOn: string;
  sixMonthsOn: string;
  months: number;
  percent: number;
}

export interface CaseDate {
  kind: 'office_call' | 'client_update' | 'client_reply' | 'formal_deadline';
  label: string;
  dueDate: string;
  time: string | null;
  owner: string | null;
  evidence: string;
  endsWhen: string;
  overdue: boolean;
  level: 'normal' | 'amber' | 'red';
  note: string | null;
}

export interface CaseWarning {
  kind: 'rejection';
  label: string;
  date: string;
  endsWhen: string;
  note: string | null;
}

export interface CaseDates {
  elapsed: Elapsed | null;
  warnings: CaseWarning[];
  dates: CaseDate[];
  latestResult: CallHistoryEntry | null;
}

export interface PensionOffice {
  id: string;
  name: string;
  hotline: string | null;
  phoneHours: string | null;
  notes: string | null;
  active: boolean;
  verifiedAt: string | null;
  verifiedBy: TaskPerson | null;
}

export interface ContactFields {
  name: string | null;
  directLine: string | null;
  extension: string | null;
}

export interface CaseContact extends ContactFields {
  id: string;
  office: string | null;
  source: 'call' | 'letter' | 'manual';
  eventDate: string;
  confirmedBy: string | null;
  createdAt: string;
}

export interface CaseContacts {
  current: CaseContact | null;
  otherOffice: boolean;
  history: CaseContact[];
  suggestions: (ContactFields & { letterId: string; letterDate: string })[];
}

export interface CallCase extends CaseDates {
  claimId: string;
  clientName: string;
  reference: string | null;
  vsnr: string | null;
  dateOfBirth: string | null;
  office: string | null;
  directory: PensionOffice | null;
  communicationOwner: string;
  promisedUpdate: string | null;
  clientUpdates: boolean;
  calls: CallItem[];
  history: CallHistoryEntry[];
  contacts: CaseContacts;
  correspondence: {
    id: string;
    date: string;
    direction: 'received' | 'sent';
    title: string;
  }[];
}

export interface CallSuggestion {
  kind: string;
  dueDate: string | null;
  reason: string;
}

export interface LogCallInput {
  requestId: string;
  itemKey: string | null;
  contactDate: string;
  channel: 'phone' | 'email' | 'written';
  reached: boolean;
  personReached: string | null;
  outcome: string;
  clientNote: string | null;
  uncertain: boolean;
  newOffice: string | null;
  correctsContactId: string | null;
  caseContact: ContactFields | null;
  next: {
    dueDate: string;
    time: string | null;
    agreed: boolean;
    reason: string | null;
  } | null;
  /** After a complaint: the office named no next step. */
  noNextStep: boolean;
  clientUpdate: ClientUpdateChoice | null;
  askForLetter: boolean;
  clientTask: {
    reason: string;
    dueDate: string;
    priority: 'normal' | 'urgent';
  } | null;
}

export const CALL_QUEUE_KEY = ['office-calls', 'queue'];
export const callCaseKey = (claimId: string) => [
  'office-calls',
  'case',
  claimId,
];
export const caseDatesKey = (claimId: string) => [
  'office-calls',
  'dates',
  claimId,
];
export const PENSION_OFFICES_KEY = ['pension-offices'];

const BASE = '/admin/office-calls';

export async function getCallQueue(): Promise<{
  today: string;
  items: CallItem[];
}> {
  const { data } = await apiClient.get(`${BASE}/queue`);
  return data;
}

export async function getCallCase(claimId: string): Promise<CallCase> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}`);
  return data.case;
}

export async function getCaseDates(claimId: string): Promise<CaseDates> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}/dates`);
  return data;
}

export async function getCallSuggestion(
  claimId: string,
  input: { itemKey: string | null; reached: boolean; contactDate: string }
): Promise<CallSuggestion> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}/suggestion`, {
    params: { ...input, itemKey: input.itemKey ?? undefined },
  });
  return data.suggestion;
}

export async function logCall(
  claimId: string,
  input: LogCallInput
): Promise<{ contactId: string; repeated: boolean }> {
  const { data } = await apiClient.post(
    `${BASE}/claims/${claimId}/calls`,
    input
  );
  return data.call;
}

export async function addCaseContact(
  claimId: string,
  input: ContactFields & { eventDate?: string; letterId?: string }
): Promise<CaseContacts> {
  const { data } = await apiClient.post(
    `${BASE}/claims/${claimId}/contacts`,
    input
  );
  return data.contacts;
}

export async function getPensionOffices(
  inactive = false
): Promise<PensionOffice[]> {
  const { data } = await apiClient.get('/admin/pension-offices', {
    params: inactive ? { inactive: 'true' } : {},
  });
  return data.offices;
}

export interface OfficeInput {
  name?: string;
  active?: boolean;
  hotline?: string;
  phoneHours?: string;
  notes?: string;
  verified?: boolean;
}

export async function savePensionOffice(
  id: string,
  input: OfficeInput
): Promise<PensionOffice> {
  const { data } = await apiClient.patch(`/admin/pension-offices/${id}`, input);
  return data.office;
}

export async function addPensionOffice(name: string): Promise<PensionOffice> {
  const { data } = await apiClient.post('/admin/pension-offices', { name });
  return data.office;
}
