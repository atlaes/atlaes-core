import apiClient from './api';

/**
 * Client e-mails on the claim page: the client-update engine's drafts
 * (/api/admin/client-updates, "Rules for Karl" 16 Sep 2026) and free-text
 * messages ops write themselves.
 */

export interface ClientMessageContext {
  to: string | null;
  replyTo: string;
  brand: 'gpr' | 'companypension';
  fromName: string;
  /** Sign-off the compose box starts with. */
  signature: string;
  /** The only person who may write now; null: anyone who may. */
  personalContact?: { userId: string | null; name: string } | null;
  /** The next update the client was promised; null: another service. */
  nextUpdate?: { current: string | null; ended: boolean } | null;
}

/** What the sender says about the dates in an e-mail (lib/promise-rules). */
export interface PromiseAnswer {
  promisedUpdateDate?: string | null;
  otherDates?: string[];
  /** The tick box about good news; the server asks when it needs it. */
  tellsNews?: NewsAnswer | null;
}

export interface NewsAnswer {
  news: 'funds' | 'decision';
  told: boolean;
}
/** The server asks; `suggested` is what the words of the text look like. */
export interface NewsQuestion {
  news: 'funds' | 'decision';
  suggested: boolean;
}

/** A senior person has the client contact themselves. */
export interface Takeover {
  active: {
    userId: string | null;
    name: string;
    role: string;
    hasPhoto: boolean;
    since: string;
    reason: string;
  } | null;
  /** What the signed-in person would sign with. */
  you: { name: string | null; role: string };
}

export type SendOutcome =
  | { sent: true; to?: string; recordedAt?: string }
  /** Nothing new went out; `recordedAt` is when the first one did. */
  | { sent: false; repeated: true; problems: []; to?: string; recordedAt?: string }
  | {
      sent: false;
      repeated?: undefined;
      problems: string[];
      question?: NewsQuestion;
      /** The follow-up in the text is not the planned one; a manager may override this difference. */
      followUp?: { key: string; reason: string };
    };

export interface ClientUpdateTask {
  id: string;
  claimId: string;
  kind: 'client_update_draft' | 'senior_review';
  templateKey: string | null;
  trigger: string;
  assignedTo: string;
  dueDate: string;
  draftSubject: string | null;
  draftBody: string | null;
  unresolvedPlaceholders: string[] | null;
  variables: Record<string, string | null> | null;
  status: 'open' | 'sent' | 'superseded' | 'cancelled' | 'done' | string;
  sentAt: string | null;
  sentSubject: string | null;
  sentBody: string | null;
  promisedUpdateDate: string | null;
  createdAt: string | null;
  /** Staff changed the text; another template would replace it. */
  edited?: boolean;
  /**
   * From six months: what the update has to name; null: not needed. `planned`
   * is the day of the next open step with the office, which it has to match.
   */
  nextStep?: { what: string | null; date: string | null; planned?: string | null } | null;
  /** Names the text above: a save, a confirmation and a send carry it. */
  version?: string;
  /** The texts the platform replaced by itself, the latest first. */
  history?: { at: string; because: string; templateKey: string | null; subject: string | null; body: string | null }[];
}

/** How the client e-mails name the person who reviewed the case. */
export const REVIEWER_ROLES = ['head of customer service', 'managing director'] as const;

export interface ReviewerChoice {
  reviewerId: string;
  reviewerRole: string;
  /** Only used when the staff account has no name. */
  reviewerName?: string | null;
}

export interface ClientUpdateTemplateInfo {
  key: string;
  title: string;
  note?: string | null;
  subject: string;
  variables: string[];
}

export interface LatestCall {
  contactId: string;
  date: string;
  caller: string | null;
  reached: boolean;
  uncertain: boolean;
  note: string;
  sentence: string | null;
  clientUpdate: 'now' | 'next' | 'none' | null;
  told: boolean;
  nextDue: string | null;
}

export interface ClientUpdateCase {
  case: {
    claimId: string;
    claimant: string;
    stage: string | null;
    communicationOwner: string;
    reviewerName: string | null;
    reviewerRole: string | null;
    nextClientUpdateDue: string | null;
    /** Closed case: the client was still promised news by this date. */
    openPromise: string | null;
    lastClientUpdateSent: string | null;
    submissionDate: string | null;
    decisionReceivedAt: string | null;
    fundsReceivedAt: string | null;
    nextOfficeAction: {
      label: string;
      dueDate: string;
      owner: string;
      status: 'open' | 'done' | 'rescheduled';
    } | null;
    sequenceStoppedAt: string | null;
    /** Not posted and stopped at the law firm: no date until it resumes. */
    heldAtFirm?: boolean;
    /** The client withdrew from the contract, not decided yet. */
    withdrawalHeld?: boolean;
    /** News from the office that waits for that decision. */
    newsWaiting?: { date: string; outcome: string }[];
    sequenceStopReason: string | null;
  };
  warnings: { kind: string; since: string; detail: string }[];
  /** The contact with the office that was logged last. */
  newestContact?: string | null;
  tasks: ClientUpdateTask[];
  templates: ClientUpdateTemplateInfo[];
  /** Templates what is on file supports. */
  applicableTemplates: string[];
  /** The last call to the office; its note is for the team only. */
  latestCall?: LatestCall | null;
  /** The date to propose when an update goes out today; null: no schedule. */
  nextUpdate?: { suggested: string; latest: string; days: number } | null;
  /** Why some are not offered now; null: nothing is held back. */
  templatesHeldReason?: string | null;
}

const BASE = '/admin/client-updates';

export async function getTakeover(claimId: string): Promise<Takeover> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}/takeover`);
  return data;
}

/** The signed-in person takes over; nobody can be put in for another. */
export async function takeOverContact(claimId: string, input: { role: string; reason: string }): Promise<void> {
  await apiClient.post(`${BASE}/claims/${claimId}/takeover`, input);
}

export async function endTakeover(claimId: string, reason: string): Promise<void> {
  await apiClient.post(`${BASE}/claims/${claimId}/takeover/end`, { reason });
}

/** 409 answers carry `problems`; return them instead of throwing. */
async function withProblems(call: () => Promise<{ data: any }>): Promise<SendOutcome> {
  try {
    const { data } = await call();
    if (data.repeated) return { sent: false, repeated: true, problems: [], to: data.to, recordedAt: data.recordedAt };
    return { sent: true, to: data.to, recordedAt: data.recordedAt };
  } catch (error) {
    const response = (error as { response?: { status?: number; data?: any } }).response;
    if (response?.status === 409 && Array.isArray(response.data?.problems)) {
      const { problems, question, followUp } = response.data;
      return { sent: false, problems, question, followUp };
    }
    throw error;
  }
}

export async function getMessageContext(claimId: string): Promise<ClientMessageContext> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}/message-context`);
  return data;
}

export function sendClientMessage(
  claimId: string,
  input: { subject: string; body: string } & PromiseAnswer
): Promise<SendOutcome> {
  return withProblems(() => apiClient.post(`${BASE}/claims/${claimId}/messages`, input));
}

export async function getClientUpdateCase(claimId: string): Promise<ClientUpdateCase> {
  const { data } = await apiClient.get(`${BASE}/claims/${claimId}`);
  return data;
}

export async function updateTaskDraft(
  taskId: string,
  patch: {
    draftSubject?: string;
    draftBody?: string;
    /** E2A / originals: the client's deadline; rewrites the draft. */
    customerActionDue?: string;
    variables?: Record<string, string | null>;
    templateKey?: string;
    /** What happens next and by when; also put in the text. */
    nextStep?: { what: string; date: string };
    /** The changed text may be replaced. */
    replaceEdits?: boolean;
    /** The text was checked against what was logged after it. */
    evidenceChecked?: boolean;
    /** The draft on screen; an older one is refused. */
    seenVersion?: string;
    /** The reason on screen why the draft is outdated (outdatedKey). */
    seenOutdated?: string | null;
    /** The newest contact on screen (`newestContact`). */
    seenContact?: string | null;
  }
): Promise<ClientUpdateTask> {
  const { data } = await apiClient.patch(`${BASE}/tasks/${taskId}`, patch);
  return data.task;
}

/** Set when the posting date changed after the draft was edited. */
export function postingDateChange(task: ClientUpdateTask): string | null {
  return task.variables?.__postingDateChanged ?? null;
}

/** Reopened after a send that was cut off: it may have been delivered. */
export function sendInterrupted(task: ClientUpdateTask): boolean {
  return task.variables?.__sendInterrupted === 'true';
}

export async function confirmDraftDates(taskId: string): Promise<void> {
  await apiClient.post(`${BASE}/tasks/${taskId}/confirm-dates`);
}

export function sendTask(
  taskId: string,
  input: PromiseAnswer & {
    expectedTo?: string | null;
    seenVersion?: string;
    followUpOverride?: { key: string; reason: string } | null;
  }
): Promise<SendOutcome> {
  return withProblems(() => apiClient.post(`${BASE}/tasks/${taskId}/send`, input));
}

/** Closed case: the client got the promised news another way. */
export async function settlePromise(claimId: string, note: string): Promise<void> {
  await apiClient.post(`${BASE}/claims/${claimId}/promise-settled`, { note });
}

const DEADLINE_TEMPLATES = ['E2A', 'OB_ORIGINALS'];

/** The template names the date the client has to act by. */
export function hasClientDeadline(task: ClientUpdateTask): boolean {
  return DEADLINE_TEMPLATES.includes(task.templateKey ?? '');
}

/** Written before the deadline fix: has to be saved again before sending. */
export function isOldDeadlineDraft(task: ClientUpdateTask): boolean {
  return hasClientDeadline(task) && task.variables?.__deadlineChecked !== 'true';
}

export async function completeReviewTask(
  taskId: string,
  input: ReviewerChoice & { complaintFiled: boolean; reason: string; clientText?: string | null }
): Promise<void> {
  await apiClient.post(`${BASE}/tasks/${taskId}/complete`, input);
}

/** The reviewer the client reads about in M5 and M6B. */
export async function setReviewer(claimId: string, reviewer: ReviewerChoice): Promise<void> {
  await apiClient.patch(`${BASE}/claims/${claimId}`, { reviewer });
}

export async function discardDraft(taskId: string, reason: string): Promise<void> {
  await apiClient.post(`${BASE}/tasks/${taskId}/discard`, { reason });
}

export async function getClientUpdateTask(taskId: string): Promise<ClientUpdateTask> {
  const { data } = await apiClient.get(`${BASE}/tasks/${taskId}`);
  return data.task;
}

/** Placeholders the backend refuses on send: {{token}} and [bracketed] slots. */
export function draftPlaceholders(text: string): string[] {
  const found: string[] = [];
  const add = (p: string) => {
    if (found.indexOf(p) === -1) found.push(p);
  };
  const token = /\{\{\s*([^}]*?)\s*\}\}/g;
  const bracket = /\[[^\]\n]{1,400}\]/g;
  let m: RegExpExecArray | null;
  while ((m = token.exec(text))) add(`{{${m[1]}}}`);
  while ((m = bracket.exec(text))) add(m[0]);
  return found;
}
