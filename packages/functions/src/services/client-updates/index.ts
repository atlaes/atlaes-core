/**
 * Client-update engine ("Rules for Karl", 16 Sep 2026).
 *
 * One clock: submissionDate, set from the law firm's "submitted" event
 * (`onSubmitted`). The engine keeps the promised client date, drafts the
 * matching e-mail as a task for the communication owner ≥ 1 working day
 * before it is due, records contacts with the office, raises the admin
 * warnings, and stops when a decision or funds event arrives
 * (`onDecision` / `onFundsReceived`, after which the A1–A3 payout mails
 * in `services/gpr-payout` take over).
 *
 * Hooks the coordinator wires from other streams' files:
 *   - `ClientUpdatesService.onSubmitted(claimId, date)` from
 *     `LawFirmService.recordCaseEvent` when event === 'submitted';
 *   - `ClientUpdatesService.onHandedToLawFirm(claimId)` from
 *     `LawFirmService.releaseToFirm` / `assignClaimToDefaultFirm` (T1);
 *   - `onDecision` / `onFundsReceived` from wherever ops record those.
 */

import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db } from '../../utils/db';
import { onlyViewedClaim } from '../../utils/customer-view-context';
import { logger, toErrorMeta } from '../../utils/logger';
import { env } from '../../utils/env';
import { uploadFile, getPresignedUrl } from '../../utils/s3';
import {
  auditLogs,
  documents,
  signatures,
  users,
} from '../../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { documentDispatches } from '../../drizzle/schema/document-dispatches';
import { officeCallLog } from '../../drizzle/schema/office-calls';
import {
  payoutDecisions,
  payoutReleases,
  UPLOAD_REJECTED,
} from '../../drizzle/schema/payout';
import { isDirectDrvRefund } from '../drv-pack/route';
import { readinessGated } from '../payout-flow/readiness';
import {
  clientContactLog,
  clientLetters,
  clientTaskDocumentColumns,
  clientTaskDocuments,
  clientUpdateTasks,
  type ClientUpdateTemplate,
  type ContactChannel,
  type ContactType,
  type InfoRequestSource,
  type M4StatusParagraph,
  type NextOfficeAction,
  type OfficeActionType,
  type ClientUpdateTaskKind,
} from '../../drizzle/schema/client-updates';
import { clientRequests } from '../../drizzle/schema/client-requests';
import {
  claimCase,
  CLIENT_SUBMISSION_MARK,
  DEFAULT_COMMUNICATION_OWNER,
  isClientUpdateCase,
  isClosedCase,
  OFFICE_REJECTION_STOP,
  shownOfficeAction,
  openPromiseOf,
  SEND_RESPONSE_LABEL,
  stoppedByClosing,
  caseWithWithdrawal,
  heldAtFirm,
  heldByWithdrawal,
  noNextUpdate,
  updatesOff,
  WITHDRAWAL_HELD,
  type ClaimCaseRow,
} from './case-columns';
import {
  hasRecordedRejection,
  rejectionIsInternal,
} from '../drv-rejections/lookup';
import { publishedRejections, sentInError } from '../drv-rejections/published';
import type { ClientStatus } from '../drv-rejections/texts';
import { claimEndings, type ClaimEnding } from './ended-by';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  filingsOf,
  keepFirstFiling,
  laterFiling,
  sinceFiling,
  sinceRecorded,
} from '../filings';
import { REVIEW_NOTE, waitingLead, waitingNote } from '../identity-window/copy';
import {
  hasIdentityWindow,
  identityStepView,
  type IdentityStepView,
  type IdentityWaiting,
} from '../identity-window/state';
import { missingPapersOf } from '../orders';
import { OpsSettingsService } from '../ops-settings';
import {
  callsToTell,
  clientWasTold,
  latestCall,
  sentenceForClient,
} from '../office-calls/client-proposal';
import { nextUpdateSettled } from '../next-update-task';
import { letterNotNeeded } from '../office-calls/failed-calls';
import { CALL_ACTION_TYPES, syncCallTasks } from '../office-calls/link';
import { payoutCasesOf, uninvitedCases } from '../payout-flow/client-cases';
import { StaffTaskSources } from '../staff-tasks/sources';
import {
  addDays,
  clientDateOnOrBefore,
  computeWarnings,
  dueAfterDiscard,
  formatLongDate,
  maxIso,
  mentionsDate,
  initialNextUpdateDue,
  isDraftDue,
  isFortnightlyPhase,
  isSequenceActive,
  milestones,
  nextScheduledOfficeAction,
  plainFirstUpdateDue,
  latestNextUpdate,
  updateIntervalDays,
  stageFor,
  todayIso,
  toIsoDate,
  transferConfirmReceiptDue,
  type CaseForWarnings,
  type CaseWarning,
  type IsoDate,
} from './schedule';
import {
  reportedOffices,
  settleOfficeReports,
  type ReportedOffice,
} from './office-reports';
import {
  applicableTemplates,
  draftProblem,
  evidenceFor,
  switchVariables,
  templateProblem,
  REJECTED_HELD,
  UNSETTLED_HELD,
  WAITING_HELD,
  type TemplateFacts,
} from './applicable-templates';
import { promisedDates, promiseOfText, promiseVariable } from './promise';
import {
  clientDateProblem,
  latestClientDates,
} from '../client-requests/office-date';
import { shownBeforeRule } from './shown-dates';
import { NO_NEXT_UPDATE, SENT_FROM_FILE } from './emails/forwarded';
import { contactOfDispatch } from '../document-dispatches/lookup';
import {
  keepStaffOffice,
  keepTransfer,
  transferEdited,
} from '../office-times/history';
import {
  complaintProblem,
  complaintVariables,
  refreshComplaint,
  waitLengthOf,
  waitProblem,
  type ComplaintDates,
} from './complaint-draft';
import {
  complaintsOf,
  endComplaintWork,
  openComplaintCall,
} from '../complaints/calls';
import { interimOf, interimStates, updateLimit, type Interim } from './interim';
import {
  actionAhead,
  chooseScheduled,
  followUpReason,
  intervalLimit,
  outdatedReason,
  updatePrompts,
} from './scheduled-choice';
import {
  CHOSEN_BY,
  confirmOutdated,
  dropOutdated,
  OUTDATED,
  OUTDATED_KEY,
  refreshDrafts,
  unchanged,
} from './refresh';
import {
  DRAFT_CHANGED,
  draftVersion,
  HISTORY,
  historyOf,
  withHistory,
} from './draft-version';
import {
  newsQuestion,
  newsTold,
  storedAnswer,
  TELLS_NEWS,
  type NewsAnswer,
  type NewsQuestion,
} from './told';
import { PAST_SIX_MONTHS, UPDATE_TEXTS } from './emails/update-texts';
import {
  needsNextStep,
  nextStepProblem,
  putNextStep,
  storedStep,
} from './next-step';
import {
  askStaffAfterWithdrawal,
  newsToDraft,
  waitingNews,
  whyOutOfDate,
  type WaitingNews,
} from './after-withdrawal';
import { mailClientUpdate, requireNotHeld } from './withdrawal-hold';
import { personalSigner, takeoverProblem } from './takeover';
import {
  EVIDENCE_CHECKED,
  OFFICE_REJECTED,
  dispatchProblems,
} from './send-checks';
import {
  putReviewer,
  resolveReviewer,
  reviewRecord,
  type ReviewerChoice,
  type SeniorReviewOutcome,
} from './senior-review';
import {
  CALL_SENTENCE,
  checkBeforeSend,
  eventReplacesScheduledDraft,
  isRoutineAcknowledgement,
  renderTemplate,
  selectContactTemplate,
  selectSeniorReviewTemplate,
  templateVariables,
  type TemplateVariables,
} from './templates';
import { ACCOUNT_COPY, TEMPLATES } from './emails/templates';
import { sendTaskNoticeEmail } from './emails/send';
import { sendOpsLawFirmActivityEmail } from '../email';
import { can, forbiddenMessage } from '../../utils/staff-roles';
import { StaffRolesService } from '../staff-roles';
import { StaffTasksService } from '../staff-tasks';
import type { Executor } from '../staff-tasks/store';
import { clientReplyTo } from '../mail-brand';
import { accountFileEntry, accountFileTitles } from '../account-files/client';
import { ACCOUNT_FILE_ROLE } from '../account-files/rules';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import {
  acceptRequest,
  activeRequests,
  activeRequestsOf,
  clientHasSomethingToDo,
  ClientRequestError,
  closeRequest,
  openRequest,
} from '../client-requests/store';
import {
  accountRequests,
  uploadForRequest,
  type AccountRequest,
} from '../client-requests/client';
import { companyPayoutOf, gprAccountCases } from '../service-scope';

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/** GPR client account (apps/gpr `/account`). Falls back to FRONTEND_URL. */
export function accountUrl(): string {
  const base = (process.env.GPR_FRONTEND_URL || env.FRONTEND_URL).replace(
    /\/$/,
    ''
  );
  return `${base}/account`;
}

// Drafts are reviewed and sent from the claim page ("Client e-mails").
export function adminCaseUrl(claimId: string): string {
  return `${env.ADMIN_URL.replace(/\/$/, '')}/claims/${claimId}`;
}

function isoFromDate(d: Date | string | null | undefined): IsoDate | null {
  if (!d) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  return toIsoDate(d);
}

function claimantFirstName(row: ClaimCaseRow): string | null {
  return row.firstName?.trim() || null;
}

function claimantName(row: ClaimCaseRow): string {
  return (
    [row.firstName, row.lastName].filter(Boolean).join(' ').trim() ||
    row.id.slice(0, 8)
  );
}

interface DraftInput {
  row: ClaimCaseRow;
  template: ClientUpdateTemplate;
  trigger: 'scheduled' | 'submitted' | 'handoff' | 'contact' | 'milestone';
  dueDate: IsoDate;
  variables: TemplateVariables;
  contactLogId?: string | null;
  statusParagraph?: M4StatusParagraph | null;
  lastContactKind?: 'confirmed' | 'asked' | null;
  includeBlockB?: boolean;
}

type DraftRow = typeof clientUpdateTasks.$inferSelect;

/** Scheduled updates that went out: which one is next. */
const scheduledSent = (tasks: DraftRow[]) =>
  tasks.filter((t) => t.status === 'sent' && t.trigger === 'scheduled').length;

/**
 * Key in a draft's variables: the posting date changed after staff edited
 * the text ("<old> to <new>"). Blocks sending until confirmed.
 */
const DATES_CHANGED = '__postingDateChanged';

const datesChangedProblem = (change: string) =>
  `Posting date changed from ${change} after this draft was edited: check the dates in the text, then confirm them`;

/** Set on a draft whose sending was cut off; staff see a note (admin app). */
const SEND_INTERRUPTED = '__sendInterrupted';

/** In a discarded scheduled draft: when, and which promise it was for. */
const DISCARDED_ON = '__discardedOn';
const DISCARDED_PROMISE = '__discardedPromise';

/** A refund decision is on the case, and nobody has verified it yet. */
async function decisionWaits(row: ClaimCaseRow): Promise<boolean> {
  if (!isClientUpdateCase(row)) return false;
  // Nor may a draft say "we are still waiting" once the office rejected.
  if (await hasRecordedRejection(row.id)) return true;
  return uncheckedDecision(row.id, db);
}

async function uncheckedDecision(claimId: string, exec: any): Promise<boolean> {
  const [waiting] = await exec
    .select({ id: payoutDecisions.id })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, claimId),
        isNull(payoutDecisions.publishedAt),
        ne(payoutDecisions.source, UPLOAD_REJECTED)
      )
    )
    .limit(1);
  return !!waiting;
}

/** Keys starting with "__" are the server's; a request cannot set them. */
function clientVariables(variables: TemplateVariables = {}): TemplateVariables {
  return Object.fromEntries(
    Object.entries(variables).filter(([key]) => !key.startsWith('__'))
  );
}

const KEPT_BY_DISPATCH =
  'this entry belongs to a record of forwarded documents. Take the record back under "Forwarded to the pension office"';

/** A send that takes longer than this was cut off (crash, restart). */
const SEND_INTERRUPTED_MS = 60 * 60_000;

/** The draft as its template gives it from the values stored on it. */
function renderStoredDraft(task: DraftRow, customerTaskOpen: boolean) {
  return renderTemplate({
    template: task.templateKey as ClientUpdateTemplate,
    variables: task.variables ?? {},
    accountUrl: accountUrl(),
    customerTaskOpen,
    statusParagraph:
      (task.variables?.__statusParagraph as M4StatusParagraph | null) ?? null,
    lastContactKind:
      (task.variables?.__lastContactKind as 'confirmed' | 'asked' | null) ??
      null,
    includeBlockB: task.variables?.__includeBlockB === 'true',
  });
}

/** Office actions that are a phone call; a logged enquiry completes them. */
const CALL_ACTIONS: OfficeActionType[] = [...CALL_ACTION_TYPES];

function officeActionOf(row: ClaimCaseRow): NextOfficeAction | null {
  return (row.nextOfficeAction as NextOfficeAction | null) ?? null;
}

/** The office action people see: a routine one ends with the schedule. */
function visibleOfficeAction(row: ClaimCaseRow): NextOfficeAction | null {
  return shownOfficeAction(row, officeActionOf(row));
}

/** When and why the sequence stopped; a mere closing gives way to an event. */
function stopPatch(row: ClaimCaseRow, at: Date, reason: string) {
  return row.clientUpdateStoppedAt &&
    !stoppedByClosing(row) &&
    row.clientUpdateStopReason !== OFFICE_REJECTION_STOP
    ? {}
    : { clientUpdateStoppedAt: at, clientUpdateStopReason: reason };
}

/**
 * E2A and the Oldenburg originals name the client's deadline. Drafts written
 * before 30 Dec 2026 carry the letter's date there and lack this mark.
 */
const DEADLINE_TEMPLATES: ClientUpdateTemplate[] = ['E2A', 'OB_ORIGINALS'];
const DEADLINE_MARK = '__deadlineChecked';

function deadlineUnchecked(task: {
  templateKey: string | null;
  variables: unknown;
}): boolean {
  return (
    DEADLINE_TEMPLATES.includes(task.templateKey as ClientUpdateTemplate) &&
    (task.variables as Record<string, unknown> | null)?.[DEADLINE_MARK] !==
      'true'
  );
}

function warningInput(
  row: ClaimCaseRow,
  reported: ReportedOffice | undefined,
  now: { today: IsoDate; interim: Interim }
): CaseForWarnings {
  const off = updatesOff(row);
  return {
    prompts:
      noNextUpdate(row) || row.clientUpdateStoppedAt
        ? undefined
        : updatePrompts({
            submissionDate: row.submissionDate,
            due: row.nextClientUpdateDue,
            interim: now.interim,
            action: actionAhead(visibleOfficeAction(row), now.today),
            today: now.today,
          }),
    // The posting-date watch covers every law-firm case until it is closed.
    handoffDate: isClosedCase(row)
      ? null
      : isoFromDate(row.lawFirmReleasedAt ?? row.lawFirmAssignedAt),
    submissionDate: row.submissionDate,
    nextClientUpdateDue:
      off || heldAtFirm(row) || heldByWithdrawal(row)
        ? null
        : row.nextClientUpdateDue,
    lastClientUpdateSent: row.lastClientUpdateSent,
    openPromise: openPromiseOf(row),
    nextOfficeAction: visibleOfficeAction(row),
    decisionReceivedAt: isoFromDate(row.decisionReceivedAt),
    fundsReceivedAt: isoFromDate(row.fundsReceivedAt),
    stoppedAt: isoFromDate(row.clientUpdateStoppedAt),
    refundTracked: readinessGated(row),
    // As in the follow-up list: nothing to record on a rejected claim.
    reportedOffice: row.status === 'rejected' ? null : (reported ?? null),
  };
}

/** Handover v1.2 ch. 03, "Active identity step". */
export const IDENTITY_STEP_NOTE =
  'Your online application is complete. Before your claim can be filed, your identity must be confirmed.';

/**
 * The account's "preparing" line from the ATLAES check (claim-review.ts):
 * checking, waiting for a correction, waiting for the filing date, or with
 * the law firm. Null when the claim has no check (direct route).
 */
export function preparingNoteFor(
  row: Pick<
    ClaimCaseRow,
    'reviewStatus' | 'fileFrom' | 'lawFirmReleasedAt' | 'handlingRoute'
  >,
  formatDate: (iso: string) => string,
  today = todayIso(),
  /** Ordered, and the certified A1002 is still to come (order-papers.ts). */
  identityOpen = false,
  identity: {
    waiting?: IdentityWaiting | null;
    /** The client reported a change that staff check. */
    review?: boolean;
    /** Ordered under the waiting rules: no two-month mail follows. */
    noConfirmMail?: boolean;
    /** The account heads the open request "Action required" (Q11). */
    replacement?: boolean;
  } = {}
): string | null {
  if (row.reviewStatus !== 'changes_requested') {
    if (identityOpen) return IDENTITY_STEP_NOTE;
    if (identity.waiting) return waitingLead(identity.waiting.fileFrom);
    if (identity.review) return REVIEW_NOTE;
  }
  switch (row.reviewStatus) {
    case 'pending':
      return "We're checking your documents. Once everything is in order, your application goes to our partner law firm, who files it with the pension office.";
    case 'changes_requested':
      return `We need a correction from you before we can continue. Please see "${identity.replacement ? 'Action required' : 'Anything for you to do'}".`;
    case 'approved':
      // A released claim only has a later date while it is stopped.
      if (row.lawFirmReleasedAt && !(row.fileFrom && row.fileFrom > today))
        return 'Your documents are checked and with our partner law firm, who will send your application to the pension office.';
      if (row.fileFrom && row.fileFrom > today)
        return `Your documents are checked. We'll file your application from ${formatDate(row.fileFrom)}, the first possible date.${identity.noConfirmMail ? '' : " About two months before, we'll ask you to confirm that nothing has changed."}`;
      return 'Your documents are checked. Your application is on its way to our partner law firm.';
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ContactInput {
  contactDate: IsoDate;
  channel: ContactChannel;
  type: ContactType;
  outcome: string;
  summaryEn?: string | null;
  uncertain?: boolean;
  customerAction?: string | null;
  customerActionDue?: IsoDate | null;
  updateWarranted?: boolean;
  statusParagraph?: M4StatusParagraph | null;
  infoRequestSource?: InfoRequestSource | null;
  newOffice?: string | null;
  /**
   * A transfer a letter of the office proves: the planned office action and
   * calls stay as they are, and nobody asks for an acknowledgement.
   */
  keepOfficeAction?: boolean;
  /** Free e-mail variables for the draft (dates as ISO; formatted on render). */
  details?: Record<string, string | null> | null;
  loggedByName?: string | null;
  /**
   * Documents forwarded: which of the returned files (ids of the claim's
   * client files). They count as checked; the others keep their task.
   */
  forwardedFileIds?: string[];
}

export interface Actor {
  id: string;
  email: string;
}

/** Where a claim stands for the client: its stage, or how it ended. */
export type AccountStatus = ReturnType<typeof stageFor> | ClaimEnding;

/** Another case of the same account (payout customers only). */
export interface AccountCaseRef {
  claimId: string;
  name: string;
  status: AccountStatus;
  receivedOn: string | null;
  asked: boolean;
}

export interface AccountPanel {
  claimId: string;
  cases: AccountCaseRef[];
  /**
   * The client's CompanyPension claim with a payout or decision they can
   * open, whatever the state of this case.
   */
  companyPayout: string | null;
  stage: ReturnType<typeof stageFor>;
  /** The client ended it themselves: no work and no updates follow. */
  stopped: boolean;
  /** Closed otherwise: nobody works on it. */
  closed: boolean;
  /** Closed, and on file that it was not the client who ended it. */
  closedByUs: boolean;
  /** Rejected or completed, also while its decision is shown. */
  updatesEnded: boolean;
  /** ATLAES check / filing date / with the firm (preparing stage only). */
  preparingNote: string | null;
  /** The certified A1002 is still to be uploaded, on the claim page. */
  identityStep: boolean;
  /** Where that step stands, also while it waits for its day. */
  identityPhase: IdentityStepView['identityPhase'];
  identityWaiting: IdentityWaiting | null;
  heading: string;
  intro: string | null;
  submissionDate: IsoDate | null;
  pensionOffice: string | null;
  nextUpdate: { heading: string; text: string | null; date: IsoDate | null };
  anythingToDo: {
    heading: string;
    /** The first of `tasks`, for older versions of the account. */
    task: AccountRequest | null;
    /** What the client has to do first, then what is being checked. */
    tasks: AccountRequest[];
    text: string;
  };
  whatWeAreDoingNext: {
    heading: string;
    text: string | null;
    action: { label: string; date: IsoDate } | null;
  };
  latest: {
    heading: string;
    text: string | null;
    date: IsoDate | null;
    summary: string | null;
  };
  howLong: typeof ACCOUNT_COPY.howLong;
  howWeKeepYouUpdated: typeof ACCOUNT_COPY.howWeKeepYouUpdated;
  receivedALetter: typeof ACCOUNT_COPY.receivedALetter;
  questions: typeof ACCOUNT_COPY.questions;
  activity: Array<{
    date: IsoDate;
    kind:
      | 'client_submitted'
      | 'submitted'
      | 'update_sent'
      | 'letter_uploaded'
      | 'documents_uploaded'
      | 'decision'
      | 'funds';
    text: string;
  }>;
  updates: Array<{
    id: string;
    date: IsoDate;
    subject: string;
    body: string;
    template: string | null;
    /** The day we found that this message was wrong. */
    sentInErrorOn: IsoDate | null;
  }>;
  documents: Array<{
    id: string;
    fileName: string;
    fileType: string;
    fileSize: number;
    kind: 'claim' | 'letter' | 'task';
    role: string | null;
    /** A file staff put into the account: the name they gave it. */
    title?: string;
    createdAt: Date | null;
    url: string | null;
  }>;
  /** The pension office rejected it and the client was told so. */
  rejection: {
    status: ClientStatus;
    label: string;
    heading: string;
    paragraphs: string[];
    promisedDate: IsoDate | null;
    documentUrl: string | null;
  } | null;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** The limit of the settings is for GPR; other services keep 7 days. */
const postingLimit = (
  row: Pick<ClaimCaseRow, 'caseType' | 'pensionType' | 'applicationId'>,
  days: number
) => (resolveCaseType(row) === 'drv_refund' ? days : undefined);

export class ClientUpdatesService {
  // ---------------- case access ----------------

  static async getCase(
    claimId: string,
    exec: Executor = db
  ): Promise<ClaimCaseRow | null> {
    const [row] = await exec
      .select(caseWithWithdrawal)
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .limit(1);
    return row ?? null;
  }

  private static async requireCase(
    claimId: string,
    exec: Executor = db
  ): Promise<ClaimCaseRow> {
    const row = await this.getCase(claimId, exec);
    if (!row) throw new Error('Claim not found');
    return row;
  }

  private static async patchCase(
    claimId: string,
    patch: Partial<typeof claimCase.$inferInsert>,
    actorId: string | null = null,
    exec: Executor = db
  ): Promise<void> {
    // A call planned next to the office action outlives a new action.
    const action = patch.nextOfficeAction as NextOfficeAction | undefined;
    if (action && action.plannedCall === undefined) {
      const current = await this.getCase(claimId, exec);
      const call = current && officeActionOf(current)?.plannedCall;
      if (call)
        patch = {
          ...patch,
          nextOfficeAction: { ...action, plannedCall: call },
        };
    }
    await exec
      .update(claimCase)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(claimCase.id, claimId));
    if ('nextOfficeAction' in patch)
      await syncCallTasks(exec, claimId, { actorId });
  }

  private static async claimantEmail(
    row: ClaimCaseRow
  ): Promise<string | null> {
    const [u] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, row.userId))
      .limit(1);
    return u?.email ?? null;
  }

  private static ownerEmail(row: ClaimCaseRow): string | null {
    return row.communicationOwnerEmail || env.OPS_NOTIFICATION_EMAIL || null;
  }

  private static owner(row: ClaimCaseRow): string {
    return row.communicationOwner || DEFAULT_COMMUNICATION_OWNER;
  }

  /**
   * Personal updates are signed by the team (Johannes, 24 Dec 2026), never
   * automatically with the owner's name. A signature set on the case by
   * hand still counts.
   */
  private static async signature(row: ClaimCaseRow): Promise<string> {
    return (
      row.caseManagerSignature ||
      (await OpsSettingsService.payoutSigner()).caseTeamName
    );
  }

  /** What is on file, for the choice of template (applicable-templates). */
  private static async templateFacts(
    row: ClaimCaseRow,
    today: IsoDate = todayIso(),
    /** `interimStates` of several cases, read once. */
    interim?: Interim
  ) {
    const [everyContact, tasks, later] = await Promise.all([
      this.listContacts(row.id),
      db
        .select()
        .from(clientUpdateTasks)
        .where(eq(clientUpdateTasks.claimId, row.id))
        .orderBy(desc(clientUpdateTasks.sentAt)),
      laterFiling(row.id),
    ]);
    // Filed again: calls, updates and the review of the first application
    // say nothing about this one.
    const contacts: typeof everyContact = sinceFiling(everyContact, later);
    const current = sinceRecorded(tasks as DraftRow[], later);
    const review = current.find(
      (t) => t.kind === 'senior_review' && t.status === 'done'
    );
    const last = current.find((t) => t.status === 'sent');
    const since = (last?.sentAt ?? later?.recordedAt)?.getTime() ?? 0;
    const missing = interim === undefined ? await interimOf(row) : interim;
    const facts: TemplateFacts = {
      ...(await this.sinceLastUpdate(row.id, contacts, since)),
      interim: missing,
      told: missing
        ? await newsTold(
            row,
            current.filter((t) => t.status === 'sent'),
            later
          )
        : [],
      officeKnown: !!(row.pensionOffice || row.drvOffice),
      today,
      submissionDate: row.submissionDate,
      // Not while the case is stopped at the firm (firm-stop.ts).
      handedOver:
        !row.lawFirmStoppedAt &&
        !!(row.lawFirmReleasedAt ?? row.lawFirmAssignedAt),
      decisionOnFile: !!row.decisionReceivedAt,
      decisionWaiting: await decisionWaits(row),
      officeRejected: await hasRecordedRejection(row.id),
      contacts,
      // Reviews finished before 30 Dec 2026 did not record the outcome.
      review: review
        ? { complaintFiled: review.variables?.complaintFiled === 'true' }
        : null,
      sent: current.flatMap((t) =>
        t.status === 'sent' && t.templateKey ? [t.templateKey] : []
      ),
    };
    return { facts, contacts, tasks: tasks as DraftRow[], current };
  }

  /** What came in since the client last heard from us. */
  private static async sinceLastUpdate(
    claimId: string,
    contacts: (typeof clientContactLog.$inferSelect)[],
    since: number
  ) {
    const [corrected, letters, own, firm] = await Promise.all([
      db
        .select({ id: officeCallLog.correctsContactId })
        .from(officeCallLog)
        .where(
          and(
            eq(officeCallLog.claimId, claimId),
            isNotNull(officeCallLog.correctsContactId)
          )
        ),
      db
        .select({ at: lawFirmLetters.createdAt })
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.claimId, claimId)),
      db
        .select({ at: clientLetters.createdAt })
        .from(clientLetters)
        .where(eq(clientLetters.claimId, claimId)),
      db
        .select({ at: claimCorrespondence.createdAt })
        .from(claimCorrespondence)
        .where(
          and(
            eq(claimCorrespondence.claimId, claimId),
            eq(claimCorrespondence.direction, 'provider_in')
          )
        ),
    ]);
    const wrong = new Set(corrected.map((c: { id: string | null }) => c.id));
    const isNew = (at: Date | null) => (at?.getTime() ?? 0) > since;
    // Newest first; an entry that a later one corrects says nothing.
    const standing = contacts.filter((c) => !wrong.has(c.id));
    const [newest] = standing;
    const letter = [...letters, ...own, ...firm].some((l) => isNew(l.at));
    return {
      missedCall:
        newest?.type === 'unsuccessful_attempt' &&
        newest.channel === 'phone' &&
        !newest.uncertain &&
        isNew(newest.createdAt) &&
        !letters.some(
          (l: { at: Date }) => l.at > (newest.createdAt ?? new Date(0))
        ),
      news: standing.some(
        (c) =>
          c.type !== 'unsuccessful_attempt' &&
          !c.uncertain &&
          isNew(c.createdAt)
      ),
      heard:
        letter ||
        standing.some(
          (c) =>
            ['office_reply', 'info_request', 'transfer'].includes(c.type) &&
            isNew(c.createdAt)
        ),
    };
  }

  /** The scheduled update for today; null: no approved text fits. */
  private static async scheduledInput(
    row: ClaimCaseRow,
    facts: TemplateFacts,
    scheduledSent: number,
    due: IsoDate
  ): Promise<DraftInput | null> {
    const said = await sentenceForClient(row.id);
    const template = chooseScheduled(facts, { scheduledSent, said: !!said });
    if (!template) return null;
    const latest = await this.latestVerifiedContact(row.id);
    const values = this.scheduleValues(row, facts);
    const own = UPDATE_TEXTS.includes(template);
    return {
      row,
      template,
      trigger: 'scheduled',
      dueDate: due,
      variables: {
        date: values.customerUpdateDate,
        ...values,
        status:
          latest?.type === 'office_reply' ? (latest.summaryEn ?? null) : null,
        question:
          latest?.type === 'status_enquiry' ? (latest.summaryEn ?? null) : null,
        ...(latest && !own && template !== 'M1' && template !== 'M2'
          ? { date: formatLongDate(latest.contactDate) }
          : {}),
        // An interim text has no place for it; staff see it beside the draft.
        [CALL_SENTENCE]: own ? null : (said?.sentence ?? null),
      },
      lastContactKind: latest
        ? latest.type === 'office_reply'
          ? 'confirmed'
          : 'asked'
        : null,
    };
  }

  /** The dates of a scheduled text as they are today. */
  private static scheduleValues(row: ClaimCaseRow, facts: TemplateFacts) {
    // From today: it can go out today, and the client may never wait longer
    // than the interval after the send.
    const promise = formatLongDate(
      latestNextUpdate(row.submissionDate!, facts.today, intervalLimit(facts))
    );
    const ahead = actionAhead(visibleOfficeAction(row), facts.today);
    const day = ahead ? formatLongDate(ahead.date) : null;
    return {
      customerUpdateDate: promise,
      followUpDate: day,
      actionDate: day,
      specificNextAction: ahead?.what ?? null,
      [PAST_SIX_MONTHS]: isFortnightlyPhase(row.submissionDate!, facts.today)
        ? 'true'
        : null,
    };
  }

  /**
   * Opening, sending, a call, a decision or a payment: the open drafts say
   * what is on file (refresh.ts). Never for a case whose updates ended,
   * stopped or are held.
   */
  static async refreshOpenDrafts(
    claimId: string,
    opts: { missedCall?: boolean; now?: Date; interim?: Interim } = {}
  ): Promise<number> {
    const row = await this.requireCase(claimId);
    if (!row.submissionDate || noNextUpdate(row) || row.clientUpdateStoppedAt)
      return 0;
    const [some] = await db
      .select({ id: clientUpdateTasks.id })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          eq(clientUpdateTasks.status, 'open')
        )
      )
      .limit(1);
    if (!some) return 0;
    const today = todayIso(opts.now);
    const { facts, tasks, current } = await this.templateFacts(
      row,
      today,
      opts.interim
    );
    const byHand = await this.changedByHand(claimId);
    return refreshDrafts(
      { ...row, nextOfficeAction: visibleOfficeAction(row) },
      tasks,
      facts,
      {
        edited: (d) => this.draftEdited(d) || byHand(d),
        write: async () => {
          const input = await this.scheduledInput(
            row,
            facts,
            scheduledSent(current),
            today
          );
          if (!input) return null;
          const { templateKey, draftSubject, draftBody, ...rest } =
            await this.renderDraft(input);
          return {
            templateKey,
            draftSubject,
            draftBody,
            unresolvedPlaceholders: rest.unresolvedPlaceholders,
            contactLogId: null,
            variables: rest.variables,
          };
        },
        renew: async (draft) => {
          const old = draft.variables ?? {};
          const now = this.scheduleValues(row, facts);
          const offered = promisedDates(draft.draftBody ?? '')[0];
          // The date this draft proposes stays while it can be promised.
          const keeps =
            offered &&
            offered > today &&
            offered <=
              addDays(
                today,
                updateIntervalDays(
                  row.submissionDate!,
                  today,
                  intervalLimit(facts)
                )
              );
          const values: TemplateVariables = {
            ...now,
            customerUpdateDate: keeps
              ? old.customerUpdateDate
              : now.customerUpdateDate,
          };
          if (
            Object.entries(values).every(
              ([k, v]) => (old[k] ?? null) === (v ?? null)
            )
          )
            return null;
          const variables = dropOutdated({ ...old, ...values }) as Record<
            string,
            string | null
          >;
          const rendered = renderStoredDraft(
            { ...draft, variables },
            await clientHasSomethingToDo(row.id)
          );
          return {
            variables,
            draftSubject: rendered.subject,
            draftBody: rendered.body,
            unresolvedPlaceholders: rendered.unresolved,
          };
        },
      },
      opts
    );
  }

  /**
   * Drafts a person saved, although their text is what the template gives:
   * they filled in a value or picked a paragraph. Also those from before
   * this release, whose own marks do not say so.
   */
  private static async changedByHand(
    claimId: string
  ): Promise<(draft: DraftRow) => boolean> {
    const saves: { details: unknown }[] = await db
      .select({ details: auditLogs.details })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, claimId),
          eq(auditLogs.action, 'client_updates_draft_edited')
        )
      );
    const entries = saves.map(
      (s) => (s.details ?? {}) as Record<string, unknown>
    );
    return (draft) =>
      entries.some(
        (d) =>
          d.taskId === draft.id &&
          !d.textUnchanged &&
          // A template they picked has a mark of its own.
          !(d.template && draft.variables?.[CHOSEN_BY])
      );
  }

  /** For the hooks: a problem is logged and never stops what caused it. */
  private static async refreshQuietly(
    claimId: string,
    opts: Parameters<typeof ClientUpdatesService.refreshOpenDrafts>[1] = {}
  ): Promise<void> {
    await this.refreshOpenDrafts(claimId, opts).catch((e) =>
      logger.error('Client-update drafts not refreshed', {
        claimId,
        ...toErrorMeta(e),
      })
    );
  }

  /** Base variables every template can use, formatted for the client. */
  private static async baseVariables(
    row: ClaimCaseRow
  ): Promise<TemplateVariables> {
    return {
      firstName: claimantFirstName(row),
      pensionOffice: row.pensionOffice || row.drvOffice || null,
      submissionDate: row.submissionDate
        ? formatLongDate(row.submissionDate)
        : null,
      caseManagerSignature: await this.signature(row),
      reviewerName: row.reviewerName || null,
      reviewerRole: row.reviewerRole || null,
    };
  }

  private static async audit(
    actor: Actor | null,
    action: string,
    claimId: string,
    details: Record<string, unknown>,
    exec: Executor = db
  ): Promise<void> {
    await exec.insert(auditLogs).values({
      userId: actor?.id ?? null,
      action,
      resource: 'claim',
      resourceId: claimId,
      details,
    });
  }

  // ---------------- hooks ----------------

  /**
   * T1: the completed case was handed to the law firm. The promised date
   * covers any delay before posting; the posting warning fires at 7 days.
   */
  static async onHandedToLawFirm(
    claimId: string,
    handoffDate: Date | IsoDate = todayIso()
  ): Promise<{ taskId: string } | null> {
    const row = await this.requireCase(claimId);
    if (row.submissionDate) return null; // already posted; nothing to announce
    if (updatesOff(row) || heldByWithdrawal(row)) return null;
    // Released again (e.g. after a correction in the ATLAES check): one T1
    // draft is enough.
    const [earlier] = await db
      .select({ id: clientUpdateTasks.id })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.templateKey, 'T1'),
          inArray(clientUpdateTasks.status, ['open', 'sent'])
        )
      )
      .limit(1);
    if (earlier) return { taskId: earlier.id };
    const handoff =
      typeof handoffDate === 'string' ? handoffDate : todayIso(handoffDate);
    const promised = clientDateOnOrBefore(addDays(handoff, 14));
    await this.patchCase(claimId, {
      nextClientUpdateDue: row.nextClientUpdateDue ?? promised,
      communicationOwner: this.owner(row),
    });
    const task = await this.createDraftTask({
      row: { ...row, nextClientUpdateDue: row.nextClientUpdateDue ?? promised },
      template: 'T1',
      trigger: 'handoff',
      dueDate: handoff,
      variables: { date: formatLongDate(promised) },
    });
    return { taskId: task.id };
  }

  /**
   * The application was posted (LawFirmService.recordCaseEvent 'submitted',
   * direct dispatch, or ops). Sets the one clock, the first promised client
   * date (+ 28 days), the first office action (+ 3 months) and drafts M0 for
   * today. Date and draft are saved together or not at all, so calling it
   * again with the same date only adds an M0 that is missing. Another date
   * moves the schedule and its open drafts; it never adds a second M0.
   *
   * The draft is rendered before the transaction, which uses its own
   * connection only: a request must never hold one while it waits for a
   * second, or parallel saves empty the pool.
   */
  static async onSubmitted(
    claimId: string,
    submissionDate: Date | IsoDate,
    /** A repeat: a date that is already set stays. */
    opts: { keepExisting?: boolean; actor?: Pick<Actor, 'id'> } = {}
  ): Promise<{ submissionDate: IsoDate; nextClientUpdateDue: IsoDate | null }> {
    // Filed again since: the clock runs from there, and only there.
    const later = await laterFiling(claimId);
    if (later)
      return {
        submissionDate: later.filedOn,
        nextClientUpdateDue:
          (await this.requireCase(claimId)).nextClientUpdateDue ?? '',
      };
    const result = await this.startClock(claimId, submissionDate, opts);
    await keepFirstFiling(claimId);
    await this.endSigningAgain(claimId, opts.actor?.id ?? null);
    return result;
  }

  /** Nothing is signed again for a posted application. Never stops that. */
  private static async endSigningAgain(
    claimId: string,
    actorId: string | null
  ): Promise<void> {
    try {
      const { syncSignatureTask } = await import('../identity-signature-task');
      await db.transaction(async (tx: any) => {
        const row = await this.lockCase(tx, claimId);
        if (resolveCaseType(row) === 'drv_refund')
          await syncSignatureTask(tx, claimId, actorId);
      });
    } catch (error) {
      logger.error('Signing again not ended at the posting', {
        claimId,
        ...toErrorMeta(error),
      });
    }
  }

  private static async startClock(
    claimId: string,
    submissionDate: Date | IsoDate,
    opts: { keepExisting?: boolean; actor?: Pick<Actor, 'id'> }
  ): Promise<{ submissionDate: IsoDate; nextClientUpdateDue: IsoDate | null }> {
    const offered = isoFromDate(submissionDate)!;
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await this.requireCase(claimId);
      const existing = row.submissionDate;
      if (existing && existing !== offered && !opts.keepExisting) {
        // Never restart the clock once a client date has been promised on it.
        if (row.lastClientUpdateSent) {
          logger.warn('Submission date already set; keeping the original', {
            claimId,
            existing,
            offered,
          });
          return {
            submissionDate: existing,
            nextClientUpdateDue: row.nextClientUpdateDue ?? '',
          };
        }
        await db.transaction(async (tx: any) => {
          const locked = await this.lockCase(tx, claimId);
          if (locked.submissionDate !== existing || locked.lastClientUpdateSent)
            return;
          await this.moveAndAudit(tx, claimId, offered, null, opts.actor);
        });
        continue; // look again: the date is now the recorded one
      }
      const posted = opts.keepExisting ? (existing ?? offered) : offered;
      const starts = existing !== posted;
      // Another service or a closed case: keep the posting date (it ends the
      // posting-date warning), but start no update schedule.
      if (updatesOff(row)) {
        const result = { submissionDate: posted, nextClientUpdateDue: null };
        if (!starts) return result;
        const saved = await db.transaction(async (tx: any) => {
          const locked = await this.lockCase(tx, claimId);
          if (locked.submissionDate !== existing || !updatesOff(locked))
            return false;
          await tx
            .update(claimCase)
            .set({ submissionDate: posted, updatedAt: new Date() })
            .where(eq(claimCase.id, claimId));
          await tx.insert(auditLogs).values({
            userId: opts.actor?.id ?? null,
            action: 'client_updates_submitted',
            resource: 'claim',
            resourceId: claimId,
            details: result,
            createdAt: new Date(),
          });
          return true;
        });
        if (saved) return result;
        continue;
      }
      // A date the client was already given stands until M0 is sent.
      const nextDue =
        starts && !(await this.promiseWasSent(db, row))
          ? initialNextUpdateDue(posted)
          : row.nextClientUpdateDue;
      const result = {
        submissionDate: posted,
        nextClientUpdateDue: nextDue ?? '',
      };
      // The date counts; the first mail follows if the withdrawal was not
      // effective (`onWithdrawalNotEffective`).
      const held = heldByWithdrawal(row);
      if (!starts && (held || !(await this.missesFirstMail(db, row))))
        return result;

      const today = todayIso();
      const after: ClaimCaseRow = {
        ...row,
        submissionDate: posted,
        nextClientUpdateDue: nextDue,
        pensionOffice: row.pensionOffice || row.drvOffice || null,
        communicationOwner: this.owner(row),
      };
      const draft = held
        ? null
        : await this.renderDraft({
            row: after,
            template: 'M0',
            trigger: 'submitted',
            dueDate: today,
            variables: { date: formatLongDate(initialNextUpdateDue(posted)) },
          });

      const task = await db.transaction(async (tx: any) => {
        const [locked]: ClaimCaseRow[] = await tx
          .select()
          .from(claimCase)
          .where(eq(claimCase.id, claimId))
          .for('update');
        // Another request was faster: look again.
        if (
          !locked ||
          locked.submissionDate !== existing ||
          locked.lastClientUpdateSent !== row.lastClientUpdateSent ||
          updatesOff(locked)
        )
          return 'changed' as const;
        if (!starts && !(await this.missesFirstMail(tx, locked))) return null;

        if (starts) {
          const action = nextScheduledOfficeAction(posted, today);
          const current = officeActionOf(locked);
          await tx
            .update(claimCase)
            .set({
              submissionDate: posted,
              nextClientUpdateDue: nextDue,
              pensionOffice: after.pensionOffice,
              communicationOwner: after.communicationOwner,
              nextOfficeAction:
                current && current.status !== 'done'
                  ? current
                  : action
                    ? {
                        id: randomUUID(),
                        type: action.type,
                        label: action.label,
                        dueDate: action.dueDate,
                        owner: this.owner(row),
                        status: 'open',
                        // A call planned beside the old one stays.
                        plannedCall: current?.plannedCall ?? null,
                      }
                    : null,
              updatedAt: new Date(),
            })
            .where(eq(claimCase.id, claimId));
        }
        // A pending T1 draft is replaced by M0.
        if (!held) await this.supersedeOpenDrafts(claimId, ['T1'], tx);
        if (starts)
          await syncCallTasks(tx, claimId, { actorId: opts.actor?.id });
        if (starts && nextDue && nextDue !== locked.nextClientUpdateDue)
          await nextUpdateSettled(tx, claimId, {
            actorId: opts.actor?.id ?? null,
            reason: 'The posting set the next update date',
          });
        const [inserted] = draft
          ? await tx.insert(clientUpdateTasks).values(draft).returning()
          : [null];
        await tx.insert(auditLogs).values({
          userId: opts.actor?.id ?? null,
          action: 'client_updates_submitted',
          resource: 'claim',
          resourceId: claimId,
          details: { ...result, ...(starts ? {} : { draftOnly: true }) },
          createdAt: new Date(),
        });
        return inserted as typeof clientUpdateTasks.$inferSelect | null;
      });
      if (task === 'changed') continue;
      if (task) await this.sendDraftNotice(after, task);
      return result;
    }
    throw new Error('The case kept changing while the posting was saved');
  }

  /**
   * Ops record the posting date. A date that differs from the recorded one
   * is a correction and follows its rules (LawFirmService.correctPostingDate):
   * with a reason, not in the future, open drafts rebuilt or flagged. A date
   * the firm recorded is corrected there, so that both stay the same.
   */
  static async recordSubmission(
    claimId: string,
    input: { date: IsoDate; reason?: string | null },
    actor: Actor
  ): Promise<{ submissionDate: IsoDate; nextClientUpdateDue: IsoDate | null }> {
    const { date } = input;
    const reason = input.reason?.trim();
    const later = await laterFiling(claimId);
    if (later)
      throw new Error(
        `Invalid submission date: the application was filed again on ${later.filedOn}; correct a date under "Filings" on the claim page`
      );
    await db.transaction(async (tx: any) => {
      const row = await this.lockCase(tx, claimId);
      this.requireFirmDate(row, date);
      if (!row.submissionDate) await this.requirePapers(row, tx);
      if (!row.submissionDate) return;
      if (row.submissionDate === date) {
        // The same day again, after the firm said "not posted": it counts now.
        const { dateOverruled } =
          await import('../document-signing/pack-current');
        if (await dateOverruled(claimId, tx))
          await tx.insert(auditLogs).values({
            userId: actor.id,
            action: 'client_updates_submission_confirmed',
            resource: 'claim',
            resourceId: claimId,
            details: { submissionDate: date, reason: reason || null },
            createdAt: new Date(),
          });
        return;
      }
      if (!reason) {
        throw new Error(
          `Invalid submission date: ${row.submissionDate} is already recorded; give a reason to change it`
        );
      }
      if (!isIsoDate(date) || date > todayBerlin()) {
        throw new Error(
          'Invalid submission date: enter a valid date that is not in the future'
        );
      }
      await this.moveAndAudit(tx, claimId, date, reason, actor);
    });
    const result = await this.onSubmitted(claimId, date, {
      keepExisting: true,
      actor,
    });
    if (result.submissionDate !== date) {
      throw new Error(
        `Invalid submission date: ${result.submissionDate} was recorded at the same moment; reload the case`
      );
    }
    return result;
  }

  /** A refund decision on the claim: nothing may say that we wait for one. */
  static async decisionState(
    claimId: string,
    exec: any = db
  ): Promise<'on_file' | 'unchecked' | null> {
    const [row] = await exec
      .select({ receivedAt: claimCase.decisionReceivedAt })
      .from(claimCase)
      .where(eq(claimCase.id, claimId));
    if (await uncheckedDecision(claimId, exec)) return 'unchecked';
    return row?.receivedAt ? 'on_file' : null;
  }

  /** The M0 draft of an application that was filed again (services/filings). */
  static async refiledDraft(
    row: ClaimCaseRow,
    posted: IsoDate
  ): Promise<typeof clientUpdateTasks.$inferInsert> {
    return this.renderDraft({
      row,
      template: 'M0',
      trigger: 'submitted',
      dueDate: todayIso(),
      variables: { date: formatLongDate(initialNextUpdateDue(posted)) },
    });
  }

  /** The client has this date from an e-mail; else it is only planned. */
  static async promiseWasSent(
    executor: any,
    row: Pick<ClaimCaseRow, 'id' | 'nextClientUpdateDue'>
  ): Promise<boolean> {
    const due = row.nextClientUpdateDue;
    if (!due) return false;
    const [update] = await executor
      .select({ id: clientUpdateTasks.id })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, row.id),
          eq(clientUpdateTasks.status, 'sent'),
          eq(clientUpdateTasks.promisedUpdateDate, due)
        )
      )
      .limit(1);
    if (update) return true;
    const [message] = await executor
      .select({ id: claimWorkflowStates.id })
      .from(claimWorkflowStates)
      .where(
        and(
          eq(claimWorkflowStates.claimId, row.id),
          sql`${claimWorkflowStates.metadata}->>'type' = 'client_message'`,
          sql`${claimWorkflowStates.metadata}->>'promisedUpdateDate' = ${due}`
        )
      )
      .limit(1);
    return !!message;
  }

  /** The schedule may not run from another date than the firm's posting. */
  private static requireFirmDate(row: ClaimCaseRow, date: IsoDate): void {
    const posted = isoFromDate(row.lawFirmSubmittedAt);
    if (posted && posted !== date) {
      throw new Error(
        `Invalid submission date: the law firm recorded ${posted}; use "Correct posting date" on the claim page to change it`
      );
    }
  }

  /** Nothing can have been posted while a paper of the order is missing. */
  private static async requirePapers(
    row: ClaimCaseRow,
    exec: any = db
  ): Promise<void> {
    if ((await missingPapersOf(row, exec)).length) {
      throw new Error(
        'Invalid submission date: the certified A1002 is not on the claim yet, so nothing can have been posted. Add it first ("Replace a document" on the claim page)'
      );
    }
  }

  private static async lockCase(
    tx: any,
    claimId: string
  ): Promise<ClaimCaseRow> {
    const [row] = await tx
      .select(caseWithWithdrawal)
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .for('update');
    if (!row) throw new Error('Claim not found');
    return row;
  }

  private static async moveAndAudit(
    tx: any,
    claimId: string,
    date: IsoDate,
    reason: string | null,
    actor?: Pick<Actor, 'id'>
  ): Promise<void> {
    const moved = await this.moveSubmissionDate(tx, claimId, date, actor);
    await tx.insert(auditLogs).values({
      userId: actor?.id ?? null,
      action: 'client_updates_submission_moved',
      resource: 'claim',
      resourceId: claimId,
      details: { submissionDate: date, reason, ...moved },
      createdAt: new Date(),
    });
  }

  /**
   * Posted, but the "on its way" e-mail was never drafted. Not once the
   * sequence stopped or its routine mails began: M0 would be out of date.
   */
  private static async missesFirstMail(
    executor: any,
    row: ClaimCaseRow
  ): Promise<boolean> {
    if (row.clientUpdateStoppedAt) return false;
    const [task] = await executor
      .select({ id: clientUpdateTasks.id })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, row.id),
          or(
            eq(clientUpdateTasks.templateKey, 'M0'),
            // M0 whose template staff changed, or a routine mail.
            inArray(clientUpdateTasks.trigger, ['submitted', 'scheduled'])
          )
        )
      )
      .limit(1);
    return !task;
  }

  /**
   * The posting date was corrected (LawFirmService.correctPostingDate or
   * recordSubmission, in a transaction that locked the claim). The clock and the milestones derived from it move. A
   * client date already promised in a sent e-mail stays, as does an office
   * action staff rescheduled. Open drafts that print the date are rebuilt;
   * one staff edited keeps its text and cannot be sent until someone checked
   * the dates (confirmDraftDates). Null when the schedule never started.
   */
  static async moveSubmissionDate(
    tx: any,
    claimId: string,
    posted: IsoDate,
    actor?: Pick<Actor, 'id'>
  ): Promise<{
    previousSubmissionDate: IsoDate;
    previousNextClientUpdateDue: IsoDate | null;
    nextClientUpdateDue: IsoDate | null;
    promiseKept: boolean;
    draftsRebuilt: number;
    draftsToCheck: number;
  } | null> {
    const [row]: ClaimCaseRow[] = await tx
      .select()
      .from(claimCase)
      .where(eq(claimCase.id, claimId))
      .limit(1);
    if (!row?.submissionDate) return null;
    const due = row.nextClientUpdateDue;
    const promiseKept = await this.promiseWasSent(tx, row);
    const nextDue = due && !promiseKept ? initialNextUpdateDue(posted) : due;

    const dueOf = (date: IsoDate, type: string) => {
      const m = milestones(date);
      if (type === 'status_enquiry') return m.statusEnquiryDue;
      if (type === 'written_reminder_review') return m.writtenReminderReviewDue;
      if (type === 'senior_review') return m.seniorReviewDue;
      return null;
    };
    const action = officeActionOf(row);
    const moved =
      action?.status === 'open' &&
      action.dueDate === dueOf(row.submissionDate, action.type)
        ? { ...action, dueDate: dueOf(posted, action.type)! }
        : action;

    await tx
      .update(claimCase)
      .set({
        submissionDate: posted,
        nextClientUpdateDue: nextDue,
        nextOfficeAction: moved,
        updatedAt: new Date(),
      })
      .where(eq(claimCase.id, claimId));
    if (moved !== action)
      await syncCallTasks(tx, claimId, { actorId: actor?.id });

    let draftsRebuilt = 0;
    let draftsToCheck = 0;
    for (const { task, edited } of await this.draftsWithPostingDate(tx, row)) {
      const variables: Record<string, string | null> = {
        ...(task.variables ?? {}),
        submissionDate: formatLongDate(posted),
        // M0 promises the first client date, which moved with the posting.
        ...(task.templateKey === 'M0'
          ? { date: formatLongDate(initialNextUpdateDue(posted)) }
          : {}),
      };
      const set: Partial<typeof clientUpdateTasks.$inferInsert> = {
        variables,
        updatedAt: new Date(),
      };
      if (edited) {
        variables[DATES_CHANGED] = `${formatLongDate(
          row.submissionDate
        )} to ${formatLongDate(posted)}`;
        draftsToCheck += 1;
      } else {
        const rendered = renderStoredDraft(
          { ...task, variables },
          await clientHasSomethingToDo(claimId, tx)
        );
        set.draftSubject = rendered.subject;
        set.draftBody = rendered.body;
        set.unresolvedPlaceholders = rendered.unresolved;
        draftsRebuilt += 1;
      }
      await tx
        .update(clientUpdateTasks)
        .set(set)
        .where(eq(clientUpdateTasks.id, task.id));
      await tx.insert(auditLogs).values({
        userId: actor?.id ?? null,
        action: 'client_updates_draft_posting_date_changed',
        resource: 'claim',
        resourceId: claimId,
        details: {
          taskId: task.id,
          edited,
          previousSubmissionDate: row.submissionDate,
          submissionDate: posted,
          previousSubject: task.draftSubject,
          previousBody: task.draftBody,
        },
      });
    }
    return {
      draftsRebuilt,
      draftsToCheck,
      previousSubmissionDate: row.submissionDate,
      previousNextClientUpdateDue: due,
      nextClientUpdateDue: nextDue,
      promiseKept,
    };
  }

  /**
   * The open drafts that print the posting date (also one being sent, which
   * is open again if the delivery fails), and whether staff changed them: a draft that is not exactly what its template gives counts as
   * edited, so in doubt the text is kept.
   */
  private static async draftsWithPostingDate(
    executor: any,
    row: ClaimCaseRow
  ): Promise<{ task: DraftRow; edited: boolean }[]> {
    if (!row.submissionDate) return [];
    const posted = formatLongDate(row.submissionDate);
    // Drafts from before 30 Dec 2026 promise the plain + 28 days.
    const firstDue = [
      initialNextUpdateDue(row.submissionDate),
      plainFirstUpdateDue(row.submissionDate),
    ].map(formatLongDate);
    const open: DraftRow[] = await executor
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, row.id),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          inArray(clientUpdateTasks.status, ['open', 'sending'])
        )
      );
    return open.flatMap((task) => {
      const first = task.templateKey === 'M0';
      const prints =
        first ||
        templateVariables(task.templateKey as ClientUpdateTemplate).includes(
          'submissionDate'
        );
      // Written while the client had something to do, or while not.
      const asRendered = [true, false].some((todo) => {
        const rendered = renderStoredDraft(task, todo);
        return (
          rendered.subject === task.draftSubject &&
          rendered.body === task.draftBody
        );
      });
      const edited =
        !asRendered ||
        (prints && task.variables?.submissionDate !== posted) ||
        (first && !firstDue.includes(task.variables?.date ?? ''));
      const typed =
        edited && `${task.draftSubject}\n${task.draftBody}`.includes(posted);
      return prints || typed ? [{ task, edited }] : [];
    });
  }

  /** How many edited drafts a posting-date correction would flag. */
  static async editedPostingDrafts(claimId: string): Promise<number> {
    const drafts = await this.draftsWithPostingDate(
      db,
      await this.requireCase(claimId)
    );
    return drafts.filter((d) => d.edited).length;
  }

  /** Staff checked the dates of a draft after the posting date changed. */
  static async confirmDraftDates(taskId: string, actor: Actor) {
    const task = await this.getTask(taskId);
    if (!task) throw new Error('Task not found');
    if (task.status !== 'open') throw new Error('Task is not open');
    const { [DATES_CHANGED]: change, ...variables } = task.variables ?? {};
    if (!change) return task;
    const [updated] = await db
      .update(clientUpdateTasks)
      .set({ variables, updatedAt: new Date() })
      .where(eq(clientUpdateTasks.id, taskId))
      .returning();
    await this.audit(
      actor,
      'client_updates_draft_dates_confirmed',
      task.claimId,
      { taskId, change }
    );
    return updated;
  }

  /**
   * A decision arrived: stop the waiting sequence (A2/A3 take over).
   * `keepSequence` (GPR, payout spec v1.5): record the date only; the
   * regular updates continue until the payout invitation (onPayoutInvited).
   */
  static async onDecision(
    claimId: string,
    receivedAt: Date = new Date(),
    actor: Actor | null = null,
    opts: { keepSequence?: boolean } = {}
  ): Promise<void> {
    const row = await this.requireCase(claimId);
    await this.patchCase(claimId, {
      decisionReceivedAt: receivedAt,
      // Funds already in → reconciled now that the decision exists.
      fundsBeforeDecision: false,
      ...(opts.keepSequence ? {} : stopPatch(row, receivedAt, 'decision')),
    });
    await this.cancelOpenTasks(
      claimId,
      'decision received',
      // The review is about a case without a decision.
      opts.keepSequence ? { only: 'senior_review' } : {}
    );
    await endComplaintWork(
      claimId,
      actor?.id ?? null,
      'The refund decision came'
    );
    // The routine question "have you decided?" ends, and so do its texts.
    await syncCallTasks(db, claimId, { actorId: actor?.id });
    await this.refreshQuietly(claimId);
    await this.audit(actor, 'client_updates_decision', claimId, {
      receivedAt: receivedAt.toISOString(),
      keepSequence: !!opts.keepSequence,
    });
  }

  /**
   * Payout spec v1.5: the one payout invitation went out (decision matched
   * to the funds). From here the payout e-mails speak to the client, so the
   * regular waiting updates end.
   */
  static async onPayoutInvited(
    claimId: string,
    invitedAt: Date = new Date()
  ): Promise<void> {
    const row = await this.requireCase(claimId);
    const stop = stopPatch(row, invitedAt, 'payout_invitation');
    if (!Object.keys(stop).length) return;
    await this.patchCase(claimId, stop);
    await this.cancelOpenTasks(claimId, 'payout invitation sent');
    await this.audit(null, 'client_updates_payout_invited', claimId, {
      invitedAt: invitedAt.toISOString(),
    });
  }

  /**
   * The claim was rejected, stopped or completed: the routine updates end
   * and their waiting drafts and reviews step aside. A draft staff prepared
   * for a specific contact stays; so do explicit follow-ups.
   */
  static async onCaseClosed(
    claimId: string,
    reason: 'rejected' | 'completed' | 'client_stopped' | 'withdrawal',
    actor: Actor | null = null
  ): Promise<void> {
    const row = await this.requireCase(claimId);
    if (!isClientUpdateCase(row)) return;
    await syncCallTasks(db, claimId, { actorId: actor?.id });
    const byStatus = reason === 'rejected' || reason === 'completed';
    // The client's own stop or withdrawal outranks every earlier reason.
    if (
      !row.clientUpdateStoppedAt ||
      !byStatus ||
      row.clientUpdateStopReason === OFFICE_REJECTION_STOP
    )
      await this.patchCase(claimId, {
        clientUpdateStoppedAt: row.clientUpdateStoppedAt ?? new Date(),
        clientUpdateStopReason: reason,
      });
    await this.cancelOpenTasks(claimId, `claim ${reason}`, {
      keepContactDrafts: true,
    });
    await endComplaintWork(claimId, actor?.id ?? null, 'The claim ended');
    await this.heldMessagesChanged(claimId, actor);
    await this.audit(actor, 'client_updates_case_closed', claimId, { reason });
  }

  /**
   * A rejection was recorded (services/drv-rejections): the routine updates
   * and calls end while it is worked on. Drafts for a specific contact and
   * a promised date stay.
   */
  static async onOfficeRejection(claimId: string, actor: Actor): Promise<void> {
    const row = await this.requireCase(claimId);
    if (!isClientUpdateCase(row)) return;
    // Only changed on paper: the application was filed again after it.
    if (!(await hasRecordedRejection(claimId))) return;
    if (!row.clientUpdateStoppedAt)
      await this.patchCase(claimId, {
        clientUpdateStoppedAt: new Date(),
        clientUpdateStopReason: OFFICE_REJECTION_STOP,
      });
    await syncCallTasks(db, claimId, { actorId: actor.id });
    await this.cancelOpenTasks(claimId, 'rejected by the pension office', {
      keepContactDrafts: true,
    });
    await this.audit(actor, 'client_updates_office_rejection', claimId, {});
  }

  /** It was no rejection after all: the updates go on. */
  static async onOfficeRejectionUndone(
    claimId: string,
    actor: Actor
  ): Promise<void> {
    const row = await this.requireCase(claimId);
    if (row.clientUpdateStopReason !== OFFICE_REJECTION_STOP) return;
    await this.patchCase(claimId, {
      clientUpdateStoppedAt: null,
      clientUpdateStopReason: null,
      ...(row.submissionDate && !row.nextClientUpdateDue
        ? { nextClientUpdateDue: initialNextUpdateDue(todayIso()) }
        : {}),
      ...((await this.reviewWasCancelled(claimId))
        ? { seniorReviewTaskCreatedAt: null }
        : {}),
    });
    await syncCallTasks(db, claimId, { actorId: actor.id });
    await this.audit(actor, 'client_updates_resumed', claimId, {});
  }

  /**
   * A manager recorded the withdrawal as not effective. The schedule goes on
   * from today: an untouched draft that is out of date makes way for what is
   * due now, one staff changed stays and a staff task names it, and news that
   * came meanwhile gets its draft. One update at most; nothing is sent.
   */
  static async onWithdrawalNotEffective(
    claimId: string,
    actor: Pick<Actor, 'id'>
  ): Promise<void> {
    const row = await this.requireCase(claimId);
    // Stopped at the firm: the case goes on from there (next-update-task.ts).
    if (updatesOff(row) || heldAtFirm(row)) return;
    const today = todayIso();
    if (row.submissionDate && !row.clientUpdateStoppedAt)
      await this.ensureOfficeAction(claimId).catch((e) =>
        logger.error('ensureOfficeAction failed', toErrorMeta(e))
      );
    const now = await this.requireCase(claimId);
    const { facts, tasks } = await this.templateFacts(now, today);
    const byHand = await this.changedByHand(claimId);
    const ahead = actionAhead(visibleOfficeAction(now), today);
    const news = await waitingNews(claimId);
    const { update, receipt } = newsToDraft(news, facts);
    const contacts = await this.listContacts(claimId);

    const kept: string[] = [];
    const again: WaitingNews[] = [];
    for (const d of tasks) {
      if (d.status !== 'open' || d.kind !== 'client_update_draft') continue;
      const why = whyOutOfDate(d, facts, ahead);
      const touched =
        this.draftEdited(d) ||
        byHand(d) ||
        !!d.variables?.[CHOSEN_BY] ||
        !!d.variables?.[CALL_SENTENCE];
      if (touched) {
        if (why) kept.push(`${d.draftSubject ?? 'Update'}: ${why}`);
        continue;
      }
      const replaced =
        update &&
        !isRoutineAcknowledgement(d.templateKey as ClientUpdateTemplate)
          ? 'There is newer news from the pension office.'
          : why;
      // A complaint draft renews itself (refreshComplaintDraft).
      if (!replaced || (!update && d.templateKey === 'M6A')) continue;
      const aside = await db
        .update(clientUpdateTasks)
        .set({
          status: 'superseded',
          variables: { ...(d.variables ?? {}), __supersededBecause: replaced },
          updatedAt: new Date(),
        })
        .where(unchanged(d))
        .returning({ id: clientUpdateTasks.id });
      const contact = contacts.find((c) => c.id === d.contactLogId);
      // Its news is not told yet: written again with the dates of today.
      if (aside.length && contact)
        again.push({
          contact,
          template: d.templateKey as ClientUpdateTemplate,
          call: false,
        });
    }

    const retold = newsToDraft(again, facts);
    const told: string[] = [];
    for (const n of [update ?? retold.update, receipt ?? retold.receipt])
      if (n && (await this.draftWaitingNews(now, n, facts)))
        told.push(n.contact.id);
    await this.draftAfterHold(now, facts, tasks, actor);

    const { ObjectionsService } = await import('../objections');
    kept.push(...(await ObjectionsService.afterWithdrawal(claimId, actor.id)));
    await askStaffAfterWithdrawal(
      now,
      {
        drafts: kept,
        news: [...again, ...news].filter((n) => !told.includes(n.contact.id)),
      },
      actor.id
    );
  }

  /** The draft a contact would have had without the withdrawal. */
  private static async draftWaitingNews(
    row: ClaimCaseRow,
    { contact, template, call }: WaitingNews,
    facts: TemplateFacts
  ): Promise<boolean> {
    if (call) {
      await this.draftAfterCall(row.id, contact.id);
      return !!(await this.getContact(contact.id))?.draftTaskId;
    }
    if (template === 'M6A')
      return !!(await this.draftComplaint(row.id, contact.id, {
        keepOpen: true,
      }));
    const input = contact as unknown as ContactInput;
    const task = await this.createDraftTask({
      row,
      template,
      trigger: 'contact',
      contactLogId: contact.id,
      dueDate: todayIso(),
      variables: this.contactVariables(
        row,
        contact,
        input,
        intervalLimit(facts)
      ),
      statusParagraph: (contact.statusParagraph as M4StatusParagraph) ?? null,
    });
    await db
      .update(clientContactLog)
      .set({
        templateKey: template,
        draftTaskId: task.id,
        updatedAt: new Date(),
      })
      .where(eq(clientContactLog.id, contact.id));
    // A forwarding keeps its e-mail with its own record.
    await db
      .update(documentDispatches)
      .set({ draftTaskId: task.id })
      .where(eq(documentDispatches.contactLogId, contact.id));
    return true;
  }

  /** No news: the first mail that is missing, or the scheduled update. */
  private static async draftAfterHold(
    row: ClaimCaseRow,
    facts: TemplateFacts,
    before: DraftRow[],
    actor: Pick<Actor, 'id'>
  ): Promise<void> {
    if (row.clientUpdateStoppedAt) return;
    const claimId = row.id;
    const open = (await this.listTasks({ claimId, status: 'open' })).some(
      (t) =>
        t.kind === 'client_update_draft' &&
        !isRoutineAcknowledgement(t.templateKey as ClientUpdateTemplate)
    );
    if (open) return;
    const posted = row.submissionDate;
    if (!posted) {
      // Released during the hold, or the draft about it was set aside.
      const had = before.some((t) => t.templateKey === 'T1');
      const [held] = await db
        .select({ since: contractWithdrawals.createdAt })
        .from(contractWithdrawals)
        .where(eq(contractWithdrawals.claimId, claimId));
      const released = row.lawFirmReleasedAt;
      if (
        facts.handedOver &&
        !facts.sent.includes('T1') &&
        (had || (released && held?.since && released >= held.since))
      )
        await this.onHandedToLawFirm(claimId);
      return;
    }
    if (facts.today >= initialNextUpdateDue(posted)) {
      await this.draftScheduled(row, facts.today, facts.interim ?? null);
      return;
    }
    if (!(await laterFiling(claimId))) {
      await this.onSubmitted(claimId, posted, { keepExisting: true, actor });
      return;
    }
    // Filed again during the hold: its first mail (services/filings).
    if (templateProblem('M0', { ...facts, decisionWaiting: false })) return;
    const [task] = await db
      .insert(clientUpdateTasks)
      .values(await this.refiledDraft(row, posted))
      .returning();
    await this.sendDraftNotice(row, task);
  }

  /**
   * Call after every status change of a claim. Closing ends the routine
   * updates; leaving rejected/completed starts them again, unless they had
   * stopped for another reason (payout, the client's own stop, withdrawal).
   */
  static async onStatusChanged(
    claimId: string,
    status: string,
    actor: Actor | null = null
  ): Promise<void> {
    if (status === 'rejected' || status === 'completed')
      return this.onCaseClosed(claimId, status, actor);
    await syncCallTasks(db, claimId, { actorId: actor?.id });
    await this.heldMessagesChanged(claimId, actor);
    const row = await this.requireCase(claimId);
    if (!row.clientUpdateStoppedAt || !stoppedByClosing(row)) return;
    // Opened again with the rejection still on it: nothing routine yet.
    if (await hasRecordedRejection(claimId))
      return this.patchCase(claimId, {
        clientUpdateStopReason: OFFICE_REJECTION_STOP,
      });
    await this.patchCase(claimId, {
      clientUpdateStoppedAt: null,
      clientUpdateStopReason: null,
      // The promise was settled while the case was closed: a new round.
      ...(row.submissionDate && !row.nextClientUpdateDue
        ? { nextClientUpdateDue: initialNextUpdateDue(todayIso()) }
        : {}),
      // A review the closing cancelled is due again; a finished one is not.
      ...((await this.reviewWasCancelled(claimId))
        ? { seniorReviewTaskCreatedAt: null }
        : {}),
    });
    await this.audit(actor, 'client_updates_case_reopened', claimId, {
      status,
      stopReason: row.clientUpdateStopReason,
    });
  }

  /** A closed claim is not held, a reopened one is again. */
  private static async heldMessagesChanged(
    claimId: string,
    actor: Actor | null
  ): Promise<void> {
    // Loaded on use: that file imports this folder.
    const { syncHeldMessages } = await import('../drv-rejections/held-message');
    await syncHeldMessages(claimId, actor?.id ?? null);
  }

  private static async reviewWasCancelled(claimId: string): Promise<boolean> {
    const rows = await db
      .select({ status: clientUpdateTasks.status })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.kind, 'senior_review')
        )
      );
    return rows.length > 0 && rows.every((r) => r.status === 'cancelled');
  }

  /** Staff gave the client the promised news on a closed case another way. */
  static async settlePromise(
    claimId: string,
    note: string,
    actor: Actor
  ): Promise<void> {
    const row = await this.requireCase(claimId);
    const promised = openPromiseOf(row);
    if (!promised)
      throw new Error('Invalid: no promise to the client is open on this case');
    await this.patchCase(claimId, { nextClientUpdateDue: null });
    await this.audit(actor, 'client_updates_promise_settled', claimId, {
      promised,
      note,
    });
  }

  /**
   * Funds arrived: stop the sequence. Without a decision on file this is
   * the "funds before decision" reconciliation flag (no decision-review
   * e-mail without a decision). Ops are not alerted at once: the Bescheid
   * usually follows within days. If the law firm has not uploaded it
   * DECISION_AFTER_FUNDS_GRACE_DAYS after the value date, the daily run's
   * warning and the pension-office follow-up list (services/follow-ups.ts)
   * ask ops to contact the pension office.
   */
  static async onFundsReceived(
    claimId: string,
    receivedAt: Date = new Date(),
    actor: Actor | null = null,
    opts: { keepSequence?: boolean } = {}
  ): Promise<{ fundsBeforeDecision: boolean }> {
    const row = await this.requireCase(claimId);
    const fundsBeforeDecision = !row.decisionReceivedAt;
    await this.patchCase(claimId, {
      fundsReceivedAt: receivedAt,
      fundsBeforeDecision,
      ...(opts.keepSequence ? {} : stopPatch(row, receivedAt, 'funds')),
    });
    if (!opts.keepSequence)
      await this.cancelOpenTasks(claimId, 'funds received');
    await endComplaintWork(claimId, actor?.id ?? null, 'The refund arrived');
    await syncCallTasks(db, claimId, { actorId: actor?.id });
    await this.refreshQuietly(claimId);
    await this.audit(actor, 'client_updates_funds', claimId, {
      receivedAt: receivedAt.toISOString(),
      fundsBeforeDecision,
      keepSequence: !!opts.keepSequence,
    });
    return { fundsBeforeDecision };
  }

  // ---------------- case fields (admin) ----------------

  static async updateCaseFields(
    claimId: string,
    patch: {
      pensionOffice?: string | null;
      communicationOwner?: string | null;
      communicationOwnerEmail?: string | null;
      /** Who reviews the case, named in M5 and M6B: a staff user. */
      reviewer?: ReviewerChoice;
      caseManagerSignature?: string | null;
      /** Ops confirmation of the posting date when the firm did not save one. */
      submissionDate?: IsoDate | null;
    },
    actor: Actor
  ): Promise<ClaimCaseRow> {
    const row = await this.requireCase(claimId);
    const { submissionDate, reviewer: choice, ...rest } = patch;
    const contact = [
      rest.communicationOwner,
      rest.communicationOwnerEmail,
      rest.caseManagerSignature,
    ];
    if (contact.some((v) => v !== undefined)) {
      const person = await personalSigner(claimId);
      if (person)
        throw new Error(
          `Invalid change: ${person.name} has taken over this client contact; end the takeover first`
        );
    }
    if (submissionDate && !row.submissionDate) {
      this.requireFirmDate(row, submissionDate);
      await this.requirePapers(row);
    }
    if (choice) await this.setReviewer(row, choice);
    const clean = Object.fromEntries(
      Object.entries(rest).filter(([, v]) => v !== undefined)
    ) as Partial<typeof claimCase.$inferInsert>;
    if (Object.keys(clean).length) await this.patchCase(claimId, clean);
    if (rest.pensionOffice !== undefined) {
      await settleOfficeReports(claimId);
      await keepStaffOffice(row, rest.pensionOffice, actor.id);
    }
    if (submissionDate && !row.submissionDate) {
      await this.onSubmitted(claimId, submissionDate, {
        keepExisting: true,
        actor,
      });
    }
    await this.audit(actor, 'client_updates_case_updated', claimId, patch);
    return this.requireCase(claimId);
  }

  /** Saves the reviewer and puts them into the open texts that name one. */
  private static async setReviewer(
    row: ClaimCaseRow,
    choice: ReviewerChoice
  ): Promise<void> {
    const reviewer = await resolveReviewer(choice);
    const before = { name: row.reviewerName, role: row.reviewerRole };
    await db.transaction(async (tx: any) => {
      await tx
        .update(claimCase)
        .set({
          reviewerName: reviewer.name,
          reviewerRole: reviewer.role,
          updatedAt: new Date(),
        })
        .where(eq(claimCase.id, row.id));
      const drafts: DraftRow[] = await tx
        .select()
        .from(clientUpdateTasks)
        .where(
          and(
            eq(clientUpdateTasks.claimId, row.id),
            eq(clientUpdateTasks.status, 'open'),
            inArray(clientUpdateTasks.templateKey, ['M5', 'M6B'])
          )
        )
        .for('update');
      for (const d of drafts) {
        const body = putReviewer(d.draftBody ?? '', reviewer, before);
        await tx
          .update(clientUpdateTasks)
          .set({
            draftBody: body,
            variables: {
              ...(d.variables ?? {}),
              reviewerName: reviewer.name,
              reviewerRole: reviewer.role,
            },
            unresolvedPlaceholders: (d.unresolvedPlaceholders ?? []).filter(
              (p) => p !== 'reviewerName' && p !== 'reviewerRole'
            ),
            updatedAt: new Date(),
          })
          .where(eq(clientUpdateTasks.id, d.id));
      }
    });
  }

  /**
   * Set or reschedule the next office action. Rescheduling needs an owner
   * and a reason; completing it is the only thing that clears its warning.
   */
  static async setOfficeAction(
    claimId: string,
    input: {
      type: OfficeActionType;
      label: string;
      dueDate: IsoDate;
      owner: string;
      status?: 'open' | 'done' | 'rescheduled';
      reason?: string | null;
      /**
       * The caller's own call: next to an open written reminder, or planned
       * there before a review took its place. The other action stays.
       */
      besideOther?: boolean;
    },
    actor: Actor
  ): Promise<NextOfficeAction> {
    const row = await this.requireCase(claimId);
    const current = officeActionOf(row);
    const status = input.status ?? 'open';
    if (status === 'rescheduled' && !input.reason?.trim()) {
      throw new Error('Rescheduling an office action needs a reason');
    }
    const beside =
      input.besideOther &&
      !!current &&
      current.status !== 'done' &&
      !CALL_ACTIONS.includes(current.type) &&
      (current.type === 'written_reminder_review' ||
        (!!current.plannedCall && current.plannedCall.status !== 'done'));
    const replaces = beside ? current.plannedCall : current;
    const action: NextOfficeAction = {
      id: replaces?.type === input.type ? replaces.id : randomUUID(),
      type: input.type,
      label: input.label,
      dueDate: input.dueDate,
      owner: input.owner,
      status,
      reason: input.reason ?? null,
      completedAt: status === 'done' ? new Date().toISOString() : null,
    };
    await this.patchCase(
      claimId,
      {
        nextOfficeAction: beside
          ? { ...current, plannedCall: action }
          : CALL_ACTIONS.includes(input.type)
            ? // The new call takes the place of one planned beside a reminder.
              { ...action, plannedCall: null }
            : action,
      },
      actor.id
    );
    await this.audit(actor, 'client_updates_office_action', claimId, {
      ...action,
      ...(beside ? { besideAction: current.id } : {}),
    });
    if (!beside && status === 'done') await this.ensureOfficeAction(claimId);
    await this.refreshQuietly(claimId);
    if (beside) return action;
    return (await this.requireCase(claimId))
      .nextOfficeAction as NextOfficeAction;
  }

  /** Re-derive the schedule-driven office action when none is open. */
  static async ensureOfficeAction(claimId: string): Promise<void> {
    const row = await this.requireCase(claimId);
    if (
      !isSequenceActive({
        submissionDate: row.submissionDate,
        stoppedAt: isoFromDate(row.clientUpdateStoppedAt),
        off: updatesOff(row),
      })
    )
      return;
    // They ask whether the office has decided: not once either item is here.
    if (row.decisionReceivedAt || row.fundsReceivedAt) return;
    const current = officeActionOf(row);
    if (current && current.status !== 'done') return;
    const today = todayIso();
    const m = milestones(row.submissionDate!);
    // Another call held the one place for the next step across the
    // five-month day: that step comes now, before the six-month review.
    if (
      today > m.writtenReminderReviewDue &&
      today < m.seniorReviewDue &&
      !(await this.reminderWasReviewed(row, current))
    ) {
      await this.patchCase(claimId, {
        nextOfficeAction: {
          id: randomUUID(),
          ...nextScheduledOfficeAction(
            row.submissionDate!,
            m.writtenReminderReviewDue
          )!,
          dueDate: today,
          owner: this.owner(row),
          status: 'open',
        },
      });
      return;
    }
    const next = nextScheduledOfficeAction(row.submissionDate!, today);
    if (!next) return;
    if (current && current.type === next.type && current.status === 'done') {
      // Already completed this milestone; look past it.
      const after = nextScheduledOfficeAction(
        row.submissionDate!,
        addDays(next.dueDate, 1)
      );
      if (!after) return;
      await this.patchCase(claimId, {
        nextOfficeAction: {
          id: randomUUID(),
          type: after.type,
          label: after.label,
          dueDate: after.dueDate,
          owner: this.owner(row),
          status: 'open',
        },
      });
      return;
    }
    await this.patchCase(claimId, {
      nextOfficeAction: {
        id: randomUUID(),
        type: next.type,
        label: next.label,
        dueDate: next.dueDate,
        owner: this.owner(row),
        status: 'open',
      },
    });
  }

  /**
   * "Review whether a written reminder should be sent" was finished for this
   * application, or a reminder or a complaint went out without it.
   */
  private static async reminderWasReviewed(
    row: ClaimCaseRow,
    current: NextOfficeAction | null
  ): Promise<boolean> {
    if (current?.type === 'written_reminder_review') return true;
    const later = await laterFiling(row.id);
    const contacts: { type: string; contactDate: IsoDate }[] =
      await this.listContacts(row.id);
    if (
      sinceFiling(contacts, later).some((c) =>
        ['written_reminder', 'complaint'].includes(c.type)
      )
    )
      return true;
    const [done] = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, row.id),
          eq(auditLogs.action, 'client_updates_office_action'),
          sql`${auditLogs.details}->>'type' = 'written_reminder_review'`,
          sql`${auditLogs.details}->>'status' = 'done'`,
          later ? gte(auditLogs.createdAt, later.recordedAt) : undefined
        )
      )
      .limit(1);
    return !!done;
  }

  // ---------------- contact log ----------------

  static async listContacts(claimId: string) {
    return db
      .select()
      .from(clientContactLog)
      .where(eq(clientContactLog.claimId, claimId))
      .orderBy(
        desc(clientContactLog.contactDate),
        desc(clientContactLog.createdAt)
      );
  }

  static async getContact(contactId: string) {
    const [row] = await db
      .select()
      .from(clientContactLog)
      .where(eq(clientContactLog.id, contactId))
      .limit(1);
    return row ?? null;
  }

  /**
   * Record a contact with the office and apply its side effects: office
   * actions completed, customer task opened, transfer recorded, and — when
   * updateWarranted — the matching e-mail drafted as a task.
   *
   * In a caller's transaction only a transfer that plans and drafts nothing
   * (`keepOfficeAction`): the rest uses connections of its own.
   */
  static async logContact(
    claimId: string,
    input: ContactInput,
    actor: Actor,
    exec: Executor = db
  ): Promise<{
    contactId: string;
    template: ClientUpdateTemplate | null;
    taskId: string | null;
  }> {
    if (
      exec !== db &&
      !(
        input.type === 'transfer' &&
        input.keepOfficeAction &&
        !input.updateWarranted
      )
    )
      throw new Error('This contact cannot be part of another transaction');
    const row = await this.requireCase(claimId, exec);
    if (
      input.type === 'office_reply' &&
      input.updateWarranted &&
      !input.statusParagraph
    ) {
      throw new Error('An office reply needs one M4 status paragraph');
    }
    if (input.type === 'transfer' && !input.newOffice?.trim()) {
      throw new Error('A transfer needs the new office');
    }
    if (input.type === 'complaint' && isClientUpdateCase(row)) {
      // Loaded on use: that file imports this one.
      const { ComplaintsService } = await import('../complaints');
      return ComplaintsService.fromContact(claimId, input, {
        id: actor.id,
        email: actor.email,
        role: await StaffRolesService.roleOf(actor),
      });
    }
    const office = input.details?.officeDeadline;
    const dateProblem =
      input.customerAction?.trim() &&
      clientDateProblem(
        input.customerActionDue ?? null,
        office && isIsoDate(office) ? office : null,
        todayBerlin()
      );
    if (dateProblem) throw new Error(`Invalid date: ${dateProblem.message}`);

    // A letter filed late never replaces the office of a newer transfer.
    const outdated =
      input.type === 'transfer' &&
      (await this.hasLaterTransfer(claimId, input, exec));

    const chosen = selectContactTemplate({
      type: input.type,
      channel: input.channel,
      updateWarranted: !!input.updateWarranted,
      infoRequestSource: input.infoRequestSource ?? null,
    });
    const template = outdated || heldByWithdrawal(row) ? null : chosen;

    const [contact] = await exec
      .insert(clientContactLog)
      .values({
        claimId,
        contactDate: input.contactDate,
        loggedBy: actor.id,
        loggedByName: input.loggedByName ?? actor.email,
        channel: input.channel,
        type: input.type,
        outcome: input.outcome,
        summaryEn: input.summaryEn ?? null,
        uncertain: !!input.uncertain,
        customerAction: input.customerAction ?? null,
        customerActionDue: input.customerActionDue ?? null,
        updateWarranted: !!input.updateWarranted,
        statusParagraph: input.statusParagraph ?? null,
        infoRequestSource: input.infoRequestSource ?? null,
        newOffice: input.newOffice ?? null,
        details: input.details ?? null,
        templateKey: template,
      })
      .returning();
    if (input.type === 'transfer')
      await keepTransfer(exec, row, contact, outdated);

    // unsuccessful_attempt: logged; no email; no date change.
    if (input.type === 'unsuccessful_attempt') {
      await this.audit(actor, 'client_updates_contact', claimId, {
        contactId: contact.id,
        type: input.type,
      });
      await this.refreshQuietly(claimId, { missedCall: true });
      return { contactId: contact.id, template: null, taskId: null };
    }

    const patch: Partial<typeof claimCase.$inferInsert> = {};
    const action = officeActionOf(row);

    // Office actions completed by this contact (only the matching one).
    const completes: Partial<Record<ContactType, OfficeActionType[]>> = {
      status_enquiry: CALL_ACTIONS,
      written_reminder: ['written_reminder_review'],
      complaint: ['senior_review'],
      documents_forwarded: ['send_response'],
    };
    if (
      action &&
      action.status !== 'done' &&
      completes[input.type]?.includes(action.type)
    ) {
      patch.nextOfficeAction = {
        ...action,
        status: 'done',
        completedAt: new Date().toISOString(),
        contactLogId: contact.id,
      };
    }
    // The call planned beside a written reminder.
    const call = action?.plannedCall;
    if (action && call && call.status !== 'done') {
      if (completes[input.type]?.includes(call.type))
        patch.nextOfficeAction = {
          ...(patch.nextOfficeAction ?? action),
          plannedCall: {
            ...call,
            status: 'done',
            completedAt: new Date().toISOString(),
            contactLogId: contact.id,
          },
        };
    }

    // Transfer: nothing restarts; add "confirm receipt at new office".
    if (input.type === 'transfer' && !outdated) {
      patch.pensionOffice = input.newOffice!.trim();
      const confirm: NextOfficeAction = {
        id: randomUUID(),
        type: 'confirm_receipt_new_office',
        label: 'Confirm that the new office has received the application',
        dueDate: transferConfirmReceiptDue(input.contactDate),
        owner: this.owner(row),
        status: 'open',
        contactLogId: contact.id,
      };
      // A call agreed with the office stays; the confirmation is a further
      // call beside it.
      if (input.keepOfficeAction) {
        // Nothing to plan.
      } else if (
        action?.agreed &&
        action.status !== 'done' &&
        isClientUpdateCase(row)
      )
        await StaffTasksService.create(
          {
            claimId,
            type: 'pension_office_call',
            title: confirm.label,
            dueDate: maxIso(confirm.dueDate, todayIso()),
          },
          { id: actor.id, role: await StaffRolesService.roleOf(actor) }
        );
      else patch.nextOfficeAction = confirm;
    }

    // E2B: the team answers from the file; the response is our next action.
    if (input.type === 'info_request' && input.infoRequestSource === 'file') {
      const due = input.details?.actionDate ?? addDays(input.contactDate, 7);
      patch.nextOfficeAction = {
        id: randomUUID(),
        type: 'send_response',
        label: SEND_RESPONSE_LABEL,
        dueDate: due,
        owner: this.owner(row),
        status: 'open',
        contactLogId: contact.id,
      };
    }
    if (Object.keys(patch).length)
      await this.patchCase(claimId, patch, actor.id, exec);
    await this.requestsOfContact(claimId, contact.id, input, actor);
    if (
      input.channel === 'written' &&
      ['status_enquiry', 'written_reminder'].includes(input.type)
    )
      await letterNotNeeded(
        db,
        { claimId },
        { actorId: actor.id, reason: 'A written enquiry was logged' },
        'done'
      );

    let taskId: string | null = null;
    if (template) {
      const fresh = await this.requireCase(claimId);
      if (eventReplacesScheduledDraft(template)) {
        await this.supersedeOpenDrafts(claimId);
      }
      const task = await this.createDraftTask({
        row: fresh,
        template,
        trigger: 'contact',
        contactLogId: contact.id,
        dueDate: todayIso(),
        variables: this.contactVariables(
          fresh,
          contact,
          input,
          await updateLimit(fresh)
        ),
        statusParagraph: input.statusParagraph ?? null,
      });
      taskId = task.id;
      await db
        .update(clientContactLog)
        .set({ draftTaskId: task.id, updatedAt: new Date() })
        .where(eq(clientContactLog.id, contact.id));
    }

    await this.audit(
      actor,
      'client_updates_contact',
      claimId,
      { contactId: contact.id, type: input.type, template, taskId },
      exec
    );
    return { contactId: contact.id, template, taskId };
  }

  /** By the date of the letter if given, else of the contact. */
  private static async hasLaterTransfer(
    claimId: string,
    input: Pick<ContactInput, 'contactDate' | 'details'>,
    exec: Executor = db
  ): Promise<boolean> {
    const dated = (c: {
      contactDate: string;
      details?: Record<string, string | null> | null;
    }) => (isIsoDate(c.details?.date ?? '') ? c.details!.date! : c.contactDate);
    const rows = await exec
      .select({
        contactDate: clientContactLog.contactDate,
        details: clientContactLog.details,
      })
      .from(clientContactLog)
      .where(
        and(
          eq(clientContactLog.claimId, claimId),
          eq(clientContactLog.type, 'transfer')
        )
      );
    return rows.some((r: (typeof rows)[number]) => dated(r) > dated(input));
  }

  /** What a contact asks of the client, or settles for them. */
  private static async requestsOfContact(
    claimId: string,
    contactLogId: string,
    input: ContactInput,
    actor: Actor
  ): Promise<void> {
    const by = { actorId: actor.id };
    const text = input.customerAction?.trim();
    const needsCustomer =
      input.type !== 'info_request' || input.infoRequestSource !== 'file';
    const deadline = input.details?.officeDeadline;
    if (text && needsCustomer)
      await db.transaction((tx: any) =>
        openRequest(
          tx,
          {
            claimId,
            kind: 'drv_request',
            text,
            dueDate: input.customerActionDue ?? null,
            officeDeadline: deadline && isIsoDate(deadline) ? deadline : null,
            contactLogId,
          },
          by
        )
      );
    // Forwarded to the office: that closes what the client sent for it. A
    // single request still open was answered another way (e-mail, post).
    // Corrections of the ATLAES check are not the office's.
    if (input.type === 'documents_forwarded') {
      const asked = (await activeRequests(claimId)).filter(
        (r) => r.kind === 'drv_request'
      );
      const back = asked.filter((r) => r.state === 'received');
      const reason = 'Documents forwarded to the pension office';
      const { ClientFilesService } = await import('../client-files');
      await db.transaction(async (tx: any) => {
        // Only the files that were sent on count as checked. A request with
        // others stays with staff.
        for (const r of back)
          if (
            await ClientFilesService.requestForwarded(
              tx,
              r,
              input.forwardedFileIds ?? [],
              actor.id
            )
          )
            await acceptRequest(tx, r.id, by, reason);
        if (!back.length && asked.length === 1)
          await closeRequest(tx, asked[0].id, by, reason);
      });
    }
  }

  /** Variables the contact supplies to its e-mail. */
  private static contactVariables(
    row: ClaimCaseRow,
    contact: typeof clientContactLog.$inferSelect,
    input: ContactInput,
    /** `intervalLimit`: the client was told a shorter rhythm. */
    limit: number | null
  ): TemplateVariables {
    const d = input.details ?? {};
    const fmt = (v: string | null | undefined) =>
      v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatLongDate(v) : (v ?? null);
    const contactDate = formatLongDate(contact.contactDate);
    const action = officeActionOf(row);
    // A day that has passed is no promise any more.
    const promised =
      row.nextClientUpdateDue && row.nextClientUpdateDue >= todayIso()
        ? formatLongDate(row.nextClientUpdateDue)
        : null;
    const nextPromise = formatLongDate(
      latestNextUpdate(
        row.submissionDate ?? contact.contactDate,
        todayIso(),
        limit
      )
    );
    const vars: TemplateVariables = {
      contactDate,
      date: fmt(d.date) ?? contactDate,
      sentDate: fmt(d.sentDate) ?? contactDate,
      explanation: input.summaryEn ?? null,
      // Event mails state the next date; E3 keeps the existing promise.
      customerUpdateDate:
        input.type === 'documents_forwarded'
          ? (promised ?? nextPromise)
          : nextPromise,
      followUpDate: fmt(d.followUpDate),
      actionDate:
        fmt(d.actionDate) ??
        (action && action.status !== 'done'
          ? formatLongDate(action.dueDate)
          : null),
      nextAction:
        d.nextAction ??
        (action && action.status !== 'done'
          ? action.label.charAt(0).toLowerCase() + action.label.slice(1)
          : null),
      specificNextAction: d.nextAction ?? null,
      requestedReplyDate: fmt(d.requestedReplyDate),
      estimatedDate: fmt(d.estimatedDate),
      dates: d.dates ?? null,
      item: d.item ?? input.customerAction ?? null,
      reason: d.reason ?? null,
      plainEnglishReason: d.plainEnglishReason ?? d.reason ?? null,
      documentOrDetail: d.documentOrDetail ?? d.item ?? null,
      documents: d.documents ?? null,
      // The date the client has to act by; never the letter's own date.
      customerActionDate:
        fmt(input.customerActionDue) ?? fmt(d.customerActionDate),
      requestedItems: d.requestedItems ?? input.customerAction ?? null,
      oldOffice:
        row.pensionOffice &&
        input.newOffice &&
        row.pensionOffice !== input.newOffice
          ? row.pensionOffice
          : (d.oldOffice ?? null),
      newOffice: input.newOffice ?? null,
      replySummary: d.replySummary ?? null,
      responseSummary: d.responseSummary ?? null,
      reviewOutcome: d.reviewOutcome ?? input.summaryEn ?? null,
      latestDevelopment: d.latestDevelopment ?? null,
      waitLength: d.waitLength ?? null,
      officeDeadline: fmt(d.officeDeadline) ?? fmt(d.date) ?? null,
      residencePensionName: d.residencePensionName ?? null,
      residencePensionAuthority: d.residencePensionAuthority ?? null,
      residencePensionAdjective: d.residencePensionAdjective ?? null,
      // The office it was sent to, whatever office has the case later.
      ...(input.type === 'documents_forwarded' && d.pensionOffice
        ? {
            pensionOffice: d.pensionOffice,
            [SENT_FROM_FILE]: d[SENT_FROM_FILE] ?? null,
            [NO_NEXT_UPDATE]: d[NO_NEXT_UPDATE] ?? null,
          }
        : {}),
    };
    return vars;
  }

  static async updateContact(
    contactId: string,
    patch: Partial<ContactInput>,
    actor: Actor
  ) {
    const existing = await this.getContact(contactId);
    if (!existing) throw new Error('Contact not found');
    if (await contactOfDispatch(contactId))
      throw new Error(`Invalid change: ${KEPT_BY_DISPATCH}`);
    const clean = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined)
    );
    await this.keepComplaint(existing, clean);
    const [row] = await db
      .update(clientContactLog)
      .set({ ...(clean as any), updatedAt: new Date() })
      .where(eq(clientContactLog.id, contactId))
      .returning();
    await this.audit(
      actor,
      'client_updates_contact_updated',
      existing.claimId,
      { contactId, patch }
    );
    await transferEdited(existing, row);
    return row;
  }

  static async deleteContact(contactId: string, actor: Actor): Promise<void> {
    const existing = await this.getContact(contactId);
    if (!existing) throw new Error('Contact not found');
    if (await contactOfDispatch(contactId))
      throw new Error(`Invalid change: ${KEPT_BY_DISPATCH}`);
    await this.keepComplaint(existing, null);
    await db.transaction(async (tx: any) => {
      await this.lockCase(tx, existing.claimId);
      if (existing.draftTaskId)
        await tx
          .update(clientUpdateTasks)
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where(
            and(
              eq(clientUpdateTasks.id, existing.draftTaskId),
              eq(clientUpdateTasks.status, 'open')
            )
          );
      // Drafts and sent e-mails stay on file without the entry.
      await tx
        .update(clientUpdateTasks)
        .set({ contactLogId: null })
        .where(eq(clientUpdateTasks.contactLogId, contactId));
      await tx
        .delete(clientContactLog)
        .where(eq(clientContactLog.id, contactId));
    });
    await this.audit(
      actor,
      'client_updates_contact_deleted',
      existing.claimId,
      { contactId }
    );
  }

  /** A complaint is recorded and taken back with its proof, not as a note. */
  private static async keepComplaint(
    contact: typeof clientContactLog.$inferSelect,
    /** Null: the entry is deleted. */
    patch: Record<string, unknown> | null
  ): Promise<void> {
    if (contact.type !== 'complaint') {
      if (
        patch?.type === 'complaint' &&
        isClientUpdateCase(await this.requireCase(contact.claimId))
      )
        throw new Error(
          'A complaint needs a decision and a proof: record it under “Complaints to the pension office”'
        );
      return;
    }
    const facts = ['type', 'contactDate', 'channel', 'uncertain'] as const;
    if (patch && facts.every((k) => !(k in patch) || patch[k] === contact[k]))
      return;
    if (
      (await complaintsOf(db, contact.claimId)).some(
        (c) => c.contactId === contact.id
      )
    )
      throw new Error(
        'This entry needs its complaint: withdraw that under “Complaints to the pension office”, then record it again'
      );
  }

  // ---------------- tasks / drafts ----------------

  /**
   * The text about a complaint that was recorded as sent (task 69), with
   * the open complaint call and the promise the client has. Safe to repeat.
   * Nothing is sent, and none is written when no update may go out.
   */
  static async draftComplaint(
    claimId: string,
    contactId: string,
    /** Drafts that are open stay. */
    opts: { keepOpen?: boolean } = {}
  ): Promise<string | null> {
    const row = await this.requireCase(claimId);
    const contact = await this.getContact(contactId);
    if (contact?.type !== 'complaint') return null;
    if (contact.draftTaskId) return contact.draftTaskId;
    if (
      updatesOff(row) ||
      heldByWithdrawal(row) ||
      row.clientUpdateStoppedAt ||
      row.decisionReceivedAt ||
      row.fundsReceivedAt ||
      !row.submissionDate ||
      (await hasRecordedRejection(claimId))
    )
      return null;
    const values = await this.renderDraft({
      row,
      template: 'M6A',
      trigger: 'contact',
      contactLogId: contactId,
      dueDate: todayIso(),
      variables: await this.complaintValues(row, contact),
    });
    const task: DraftRow | null = await db.transaction(async (tx: any) => {
      await this.lockCase(tx, claimId);
      const [now] = await tx
        .select({ draftTaskId: clientContactLog.draftTaskId })
        .from(clientContactLog)
        .where(eq(clientContactLog.id, contactId));
      if (!now || now.draftTaskId) return null;
      if (!opts.keepOpen)
        await this.supersedeOpenDrafts(claimId, undefined, tx);
      const [created] = await tx
        .insert(clientUpdateTasks)
        .values(values)
        .returning();
      await tx
        .update(clientContactLog)
        .set({ draftTaskId: created.id, updatedAt: new Date() })
        .where(eq(clientContactLog.id, contactId));
      return created;
    });
    if (task) await this.sendDraftNotice(row, task);
    return task?.id ?? null;
  }

  /** The logged complaint, with the wait and the dates of today. */
  private static async complaintValues(
    row: ClaimCaseRow,
    contact: typeof clientContactLog.$inferSelect
  ): Promise<TemplateVariables> {
    return {
      ...this.contactVariables(
        row,
        contact,
        contact as unknown as ContactInput,
        null
      ),
      ...(row.submissionDate
        ? complaintVariables(await this.complaintDates(row))
        : {}),
    };
  }

  private static async complaintDates(
    row: ClaimCaseRow,
    exec: Pick<typeof db, 'select'> = db
  ): Promise<ComplaintDates> {
    const call = await openComplaintCall(exec, row.id);
    // Complaints from before task 69 have no call of their own: there it is
    // the planned office action.
    const recorded = (await complaintsOf(exec, row.id)).some(
      (c) => c.status === 'sent'
    );
    const action = recorded ? null : officeActionOf(row);
    return {
      callDue:
        call?.dueDate ??
        (action && action.status !== 'done' ? action.dueDate : null),
      promised: row.nextClientUpdateDue,
      submissionDate: row.submissionDate!,
      today: todayIso(),
    };
  }

  /** The draft as it has to be now; null: nothing to save. */
  private static async freshComplaint(
    draft: DraftRow,
    dates: ComplaintDates
  ): Promise<{
    set: Partial<typeof clientUpdateTasks.$inferInsert>;
    /** Somebody has to read the text again. */
    textChanged: boolean;
  } | null> {
    const fresh = refreshComplaint(draft, this.draftEdited(draft), dates);
    if (!fresh) return null;
    const rendered =
      fresh.body === null
        ? renderStoredDraft(
            { ...draft, variables: fresh.variables },
            await clientHasSomethingToDo(draft.claimId)
          )
        : null;
    const body = rendered?.body ?? fresh.body;
    return {
      set: {
        variables: fresh.variables,
        draftBody: body,
        ...(rendered
          ? {
              draftSubject: rendered.subject,
              unresolvedPlaceholders: rendered.unresolved,
            }
          : {}),
        updatedAt: new Date(),
      },
      textChanged: body !== draft.draftBody,
    };
  }

  /**
   * The wait, the complaint call or the promise moved: the unsent text
   * follows. True when a text changed.
   */
  static async refreshComplaintDraft(claimId: string): Promise<boolean> {
    const open: DraftRow[] = await db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.templateKey, 'M6A'),
          eq(clientUpdateTasks.status, 'open')
        )
      );
    if (!open.length) return false;
    const row = await this.requireCase(claimId);
    if (!row.submissionDate || heldByWithdrawal(row)) return false;
    const dates = await this.complaintDates(row);
    let changed = false;
    for (const draft of open) {
      const fresh = await this.freshComplaint(draft, dates);
      if (!fresh) continue;
      const because =
        'The planned call, the promised date or the months waited changed.';
      const saved = await db
        .update(clientUpdateTasks)
        .set(
          fresh.textChanged
            ? {
                ...fresh.set,
                variables: {
                  ...fresh.set.variables,
                  [HISTORY]: withHistory(draft, because),
                },
              }
            : fresh.set
        )
        .where(
          and(
            this.stillOpen(draft),
            eq(clientUpdateTasks.id, draft.id),
            // Not over what staff typed in the meantime.
            eq(clientUpdateTasks.draftBody, draft.draftBody ?? '')
          )
        )
        .returning({ id: clientUpdateTasks.id });
      if (!saved.length || !fresh.textChanged) continue;
      changed = true;
      await db.insert(auditLogs).values({
        userId: null,
        action: 'client_updates_draft_refreshed',
        resource: 'claim',
        resourceId: claimId,
        details: {
          taskId: draft.id,
          what: 'dates renewed',
          because,
          previousTemplate: draft.templateKey,
          template: draft.templateKey,
          previousSubject: draft.draftSubject,
          previousBody: draft.draftBody,
        },
      });
    }
    return changed;
  }

  /** The case has moved on: M6A says that we still wait for an answer. */
  private static complaintOver(row: ClaimCaseRow): string | null {
    const over = row.fundsReceivedAt
      ? 'The refund has arrived'
      : row.decisionReceivedAt
        ? 'The decision is on file'
        : isClosedCase(row)
          ? 'The claim is closed'
          : row.clientUpdateStoppedAt
            ? 'The routine updates have stopped'
            : null;
    return (
      over &&
      `${over}, and this text says we are still waiting: discard the draft`
    );
  }

  /** Why the text about the complaint cannot go out today; null: it can. */
  private static async complaintHeld(
    taskId: string,
    row: ClaimCaseRow,
    promising: IsoDate | null
  ): Promise<string | null> {
    const over = this.complaintOver(row);
    if (over) return over;
    if (!row.submissionDate) return null;
    if (await this.refreshComplaintDraft(row.id))
      return 'The planned call, the promised date or the months waited changed, and the draft with it: check the text, then send it';
    return complaintProblem(
      (await this.getTask(taskId))!,
      await this.complaintDates(row),
      promising
    );
  }

  /**
   * The last check, with the claim locked: nobody moves the call or the
   * promise between it and the mark that the text is being sent.
   */
  private static async claimComplaintForSending(
    task: DraftRow,
    promising: IsoDate | null
  ): Promise<boolean> {
    const todo = await clientHasSomethingToDo(task.claimId);
    return db.transaction(async (tx: any) => {
      const row = await this.lockCase(tx, task.claimId);
      if (this.complaintOver(row)) return false;
      if (row.submissionDate) {
        const dates = await this.complaintDates(row, tx);
        const [now]: DraftRow[] = await tx
          .select()
          .from(clientUpdateTasks)
          .where(eq(clientUpdateTasks.id, task.id));
        const fresh = refreshComplaint(now, this.draftEdited(now), dates);
        const body =
          fresh &&
          (fresh.body ??
            renderStoredDraft({ ...now, variables: fresh.variables }, todo)
              .body);
        if (
          (body !== null && body !== now.draftBody) ||
          complaintProblem(
            { ...now, variables: fresh?.variables ?? now.variables },
            dates,
            promising
          )
        )
          return false;
      }
      return this.claimForSending(task, tx);
    });
  }

  /**
   * After a call (services/office-calls/log.ts): "now" gives the case
   * manager a draft with the caller's sentence, "next" puts it into the
   * update that is already drafted. Nothing is sent, and the date promised
   * to the client stays. A text staff changed is never replaced: the
   * sentence is shown beside it. Safe to repeat.
   */
  static async draftAfterCall(
    claimId: string,
    contactId: string
  ): Promise<void> {
    const [call] = await db
      .select({
        choice: officeCallLog.clientUpdate,
        told: officeCallLog.toldInTaskId,
        reached: officeCallLog.reached,
        contact: clientContactLog,
      })
      .from(officeCallLog)
      .innerJoin(
        clientContactLog,
        eq(clientContactLog.id, officeCallLog.contactId)
      )
      .where(eq(officeCallLog.contactId, contactId))
      .limit(1);
    if (!call) return;
    await this.refreshQuietly(claimId, { missedCall: !call.reached });
    const { contact } = call;
    const row = await this.requireCase(claimId);
    if (heldByWithdrawal(row)) return;
    const said = await sentenceForClient(claimId);
    if (call.reached) await this.dropOldSentence(claimId, said);
    if (
      !['now', 'next'].includes(call.choice ?? '') ||
      call.told ||
      contact.uncertain ||
      contact.draftTaskId ||
      updatesOff(row) ||
      row.clientUpdateStoppedAt ||
      !row.submissionDate
    )
      return;
    const open: DraftRow[] = await db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          inArray(clientUpdateTasks.status, ['open', 'sending'])
        )
      );
    const drafts = open.filter(
      (d) => !isRoutineAcknowledgement(d.templateKey as ClientUpdateTemplate)
    );
    const free = (d: DraftRow) =>
      d.status === 'open' &&
      !this.draftEdited(d) &&
      (d.trigger === 'scheduled' || CALL_SENTENCE in (d.variables ?? {}));

    if (call.choice === 'next') {
      const draft = drafts.find(free);
      if (!draft || !said || draft.variables?.[CALL_SENTENCE] === said.sentence)
        return;
      await this.putCallSentence(draft, said.sentence);
      return;
    }

    if (!drafts.every(free)) return;
    const template = contact.channel === 'phone' ? 'M3A' : 'M4';
    const values = await this.renderDraft({
      row,
      template,
      trigger: 'contact',
      contactLogId: contact.id,
      dueDate: todayIso(),
      variables: {
        ...this.contactVariables(
          row,
          contact,
          { ...(contact as unknown as ContactInput), summaryEn: null },
          await updateLimit(row)
        ),
        [CALL_SENTENCE]: said?.sentence ?? null,
      },
    });
    const task: DraftRow | null = await db.transaction(async (tx: any) => {
      await this.lockCase(tx, claimId);
      const [now] = await tx
        .select({ draftTaskId: clientContactLog.draftTaskId })
        .from(clientContactLog)
        .where(eq(clientContactLog.id, contact.id));
      if (now?.draftTaskId) return null;
      if (drafts.length) {
        const replaced = await tx
          .update(clientUpdateTasks)
          .set({ status: 'superseded', updatedAt: new Date() })
          .where(
            and(
              inArray(
                clientUpdateTasks.id,
                drafts.map((d) => d.id)
              ),
              eq(clientUpdateTasks.status, 'open')
            )
          )
          .returning({ id: clientUpdateTasks.id });
        // One went out while this ran: the new draft would say it twice.
        if (replaced.length !== drafts.length)
          throw new Error('The drafts changed: reload the case');
      }
      const [created] = await tx
        .insert(clientUpdateTasks)
        .values(values)
        .returning();
      await tx
        .update(clientContactLog)
        .set({ draftTaskId: created.id, updatedAt: new Date() })
        .where(eq(clientContactLog.id, contact.id));
      return created;
    });
    if (task) await this.sendDraftNotice(row, task);
  }

  /**
   * The E3 draft of a dispatch (services/document-dispatches), to be saved
   * together with its contact. Reads only; `forwardingDraftReady` tells the
   * owner afterwards.
   */
  static async forwardingDraft(
    row: ClaimCaseRow,
    contact: { contactDate: IsoDate; details: Record<string, string | null> }
  ): Promise<typeof clientUpdateTasks.$inferInsert> {
    return this.renderDraft({
      row,
      template: 'E3',
      trigger: 'contact',
      dueDate: todayIso(),
      variables: this.contactVariables(
        row,
        contact as typeof clientContactLog.$inferSelect,
        { ...contact, type: 'documents_forwarded' } as ContactInput,
        await updateLimit(row)
      ),
    });
  }

  static async forwardingDraftReady(taskId: string): Promise<void> {
    const task = await this.getTask(taskId);
    if (task)
      await this.sendDraftNotice(await this.requireCase(task.claimId), task);
  }

  /** A newer answer stands: what an older call proposed leaves the drafts. */
  private static async dropOldSentence(
    claimId: string,
    said: { sentence: string } | null
  ): Promise<void> {
    const open: DraftRow[] = await db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          eq(clientUpdateTasks.status, 'open')
        )
      );
    for (const draft of open) {
      const old = draft.variables?.[CALL_SENTENCE];
      if (old && old !== said?.sentence && !this.draftEdited(draft))
        await this.putCallSentence(draft, null);
    }
  }

  /** The caller's sentence in a draft nobody changed by hand. */
  private static async putCallSentence(
    draft: DraftRow,
    sentence: string | null
  ): Promise<void> {
    const variables = {
      ...((this.asWritten(draft) ?? draft).variables ?? {}),
      [CALL_SENTENCE]: sentence,
    };
    const rendered = renderStoredDraft(
      { ...draft, variables },
      await clientHasSomethingToDo(draft.claimId)
    );
    await db
      .update(clientUpdateTasks)
      .set({
        variables,
        draftSubject: rendered.subject,
        draftBody: rendered.body,
        unresolvedPlaceholders: rendered.unresolved,
        updatedAt: new Date(),
      })
      .where(
        and(
          this.stillOpen(draft),
          eq(clientUpdateTasks.id, draft.id),
          // Not over what staff typed in the meantime.
          eq(clientUpdateTasks.draftBody, draft.draftBody ?? '')
        )
      );
  }

  private static async createDraftTask(input: DraftInput) {
    const [task] = await db
      .insert(clientUpdateTasks)
      .values(await this.renderDraft(input))
      .returning();
    await this.sendDraftNotice(input.row, task);
    return task;
  }

  /**
   * The row of a new draft. Reads only; nothing is saved. Every draft of
   * this service is written here, so none is while a withdrawal is undecided.
   */
  private static async renderDraft(
    input: DraftInput
  ): Promise<typeof clientUpdateTasks.$inferInsert> {
    const row = input.row;
    await requireNotHeld(row.id);
    const customerTaskOpen = await clientHasSomethingToDo(row.id);
    const variables = {
      ...(await this.baseVariables(row)),
      ...input.variables,
    };
    const rendered = renderTemplate({
      template: input.template,
      variables,
      accountUrl: accountUrl(),
      customerTaskOpen,
      statusParagraph: input.statusParagraph ?? null,
      lastContactKind: input.lastContactKind ?? null,
      includeBlockB: input.includeBlockB ?? false,
    });
    return {
      claimId: row.id,
      kind: 'client_update_draft',
      templateKey: input.template,
      trigger: input.trigger,
      contactLogId: input.contactLogId ?? null,
      assignedTo: this.owner(row),
      assignedToEmail: this.ownerEmail(row),
      dueDate: input.dueDate,
      draftSubject: rendered.subject,
      draftBody: rendered.body,
      unresolvedPlaceholders: rendered.unresolved,
      variables: {
        ...Object.fromEntries(
          Object.entries(variables).map(([k, v]) => [k, v ?? null])
        ),
        ...(DEADLINE_TEMPLATES.includes(input.template)
          ? { [DEADLINE_MARK]: 'true' }
          : {}),
        // To write it again as it was: `draftEdited` compares with that.
        ...(input.lastContactKind
          ? { __lastContactKind: input.lastContactKind }
          : {}),
      },
      status: 'open',
    };
  }

  /** Tells the owner that a draft is ready. */
  private static async sendDraftNotice(
    row: ClaimCaseRow,
    task: DraftRow
  ): Promise<void> {
    const unresolved = task.unresolvedPlaceholders ?? [];

    const notified = await sendTaskNoticeEmail({
      to: this.ownerEmail(row),
      subject: `Client update to send: ${claimantName(row)} — ${TEMPLATES[task.templateKey as ClientUpdateTemplate].title} (${task.templateKey}), due ${task.dueDate}`,
      lines: [
        `A draft of "${task.draftSubject}" is ready for ${claimantName(row)}.`,
        unresolved.length
          ? `Placeholders to resolve before sending: ${unresolved.join(', ')}.`
          : 'Every placeholder is resolved; review and send.',
        `Promised client date: ${row.nextClientUpdateDue ?? task.dueDate}.`,
      ],
      caseUrl: adminCaseUrl(row.id),
    }).catch((e) => {
      logger.error('Task notice failed', toErrorMeta(e));
      return false;
    });
    if (notified) {
      await db
        .update(clientUpdateTasks)
        .set({ notifiedAt: new Date() })
        .where(eq(clientUpdateTasks.id, task.id));
    }
  }

  /** Overlapping drafts are combined into one: older open drafts step aside. */
  private static async supersedeOpenDrafts(
    claimId: string,
    onlyTemplates?: ClientUpdateTemplate[],
    executor: any = db
  ): Promise<number> {
    const open: { id: string; templateKey: string | null }[] = await executor
      .select({
        id: clientUpdateTasks.id,
        templateKey: clientUpdateTasks.templateKey,
      })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          eq(clientUpdateTasks.status, 'open')
        )
      );
    const ids = open
      .filter(
        (t) =>
          !onlyTemplates ||
          onlyTemplates.includes(t.templateKey as ClientUpdateTemplate)
      )
      .map((t) => t.id);
    if (!ids.length) return 0;
    await executor
      .update(clientUpdateTasks)
      .set({ status: 'superseded', updatedAt: new Date() })
      .where(inArray(clientUpdateTasks.id, ids));
    return ids.length;
  }

  private static async cancelOpenTasks(
    claimId: string,
    reason: string,
    opts: { keepContactDrafts?: boolean; only?: ClientUpdateTaskKind } = {}
  ): Promise<void> {
    const cancelled = await db
      .update(clientUpdateTasks)
      .set({
        status: 'cancelled',
        updatedAt: new Date(),
        variables: sql`coalesce(${clientUpdateTasks.variables}, '{}'::jsonb) || ${JSON.stringify({ cancelledBecause: reason })}::jsonb`,
      })
      .where(
        and(
          eq(clientUpdateTasks.claimId, claimId),
          eq(clientUpdateTasks.status, 'open'),
          opts.keepContactDrafts
            ? ne(clientUpdateTasks.trigger, 'contact')
            : undefined,
          opts.only ? eq(clientUpdateTasks.kind, opts.only) : undefined
        )
      )
      .returning({ id: clientUpdateTasks.id, kind: clientUpdateTasks.kind });
    if (!opts.only)
      await nextUpdateSettled(
        db,
        claimId,
        { actorId: null, reason: `No longer needed: ${reason}` },
        'cancelled'
      );
    for (const t of cancelled)
      if (t.kind === 'senior_review')
        await StaffTaskSources.seniorReviewChanged(db, t.id, {
          actorId: null,
          reason: `No longer needed: ${reason}`,
        });
  }

  static async listTasks(
    filter: { status?: string; claimId?: string; assignedTo?: string } = {}
  ) {
    const conds = [];
    if (filter.status) conds.push(eq(clientUpdateTasks.status, filter.status));
    if (filter.claimId)
      conds.push(eq(clientUpdateTasks.claimId, filter.claimId));
    if (filter.assignedTo)
      conds.push(eq(clientUpdateTasks.assignedTo, filter.assignedTo));
    const rows = await db
      .select({
        task: clientUpdateTasks,
        firstName: claimCase.firstName,
        lastName: claimCase.lastName,
        nextClientUpdateDue: claimCase.nextClientUpdateDue,
        status: claimCase.status,
        caseType: claimCase.caseType,
        pensionType: claimCase.pensionType,
        applicationId: claimCase.applicationId,
      })
      .from(clientUpdateTasks)
      .innerJoin(claimCase, eq(claimCase.id, clientUpdateTasks.claimId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(clientUpdateTasks.dueDate, clientUpdateTasks.createdAt);
    return rows
      .filter(
        (r) =>
          r.task.status !== 'open' ||
          r.task.trigger === 'contact' ||
          !updatesOff(r)
      )
      .map((r) => ({
        ...r.task,
        claimantName: [r.firstName, r.lastName].filter(Boolean).join(' '),
        nextClientUpdateDue: r.nextClientUpdateDue,
      }));
  }

  static async getTask(taskId: string) {
    const [row] = await db
      .select()
      .from(clientUpdateTasks)
      .where(eq(clientUpdateTasks.id, taskId))
      .limit(1);
    return row ?? null;
  }

  /**
   * Admin edits a draft: pick the template part, fill variables, or edit
   * the text directly. Changing template/variables re-renders; editing the
   * text keeps it as typed (placeholders are still checked on send).
   */
  static async updateTaskDraft(
    taskId: string,
    patch: {
      templateKey?: ClientUpdateTemplate;
      /** Another template although staff changed the text: it is replaced. */
      replaceEdits?: boolean;
      /** Staff checked the text against what was logged after it. */
      evidenceChecked?: boolean;
      /** The draft staff had in front of them (`draftVersion`). */
      seenVersion?: string;
      /** The reason they saw why it is outdated (`OUTDATED_KEY`). */
      seenOutdated?: string | null;
      /** The newest contact on that page (`newestContact`). */
      seenContact?: string | null;
      variables?: TemplateVariables;
      statusParagraph?: M4StatusParagraph | null;
      lastContactKind?: 'confirmed' | 'asked' | null;
      includeBlockB?: boolean;
      /** E2A / originals: the client's deadline; rewrites the draft. */
      customerActionDue?: IsoDate;
      draftSubject?: string;
      draftBody?: string;
      /** From six months: what happens next and when (next-step.ts). */
      nextStep?: { what: string; date: string };
    },
    actor: Actor
  ) {
    const shown = await this.getTask(taskId);
    if (!shown) throw new Error('Task not found');
    // A confirmation stands for what is on file now.
    if (patch.evidenceChecked) await this.refreshQuietly(shown.claimId);
    const task = (await this.getTask(taskId))!;
    if (task.status !== 'open') throw new Error('Task is not open');
    if (patch.seenVersion && patch.seenVersion !== draftVersion(task))
      throw new Error(DRAFT_CHANGED);
    const outdatedNow = task.variables?.[OUTDATED_KEY] ?? null;
    if (patch.evidenceChecked && outdatedNow !== (patch.seenOutdated ?? null))
      throw new Error(
        `This changed in the meantime, so it was not confirmed. ${
          outdatedNow
            ? `The draft is outdated: ${task.variables?.[OUTDATED]}`
            : 'The reason you saw no longer applies.'
        } Reload the page and check the text again`
      );
    const checkedAt = patch.evidenceChecked
      ? await this.checkedAgainst(task, patch.seenContact)
      : null;
    const row = await this.requireCase(task.claimId);

    const set: Partial<typeof clientUpdateTasks.$inferInsert> = {
      updatedAt: new Date(),
    };
    const from = task.templateKey as ClientUpdateTemplate | null;
    const switching = !!patch.templateKey && patch.templateKey !== from;
    // Another template is another update.
    if (switching) await requireNotHeld(task.claimId);
    const switched = switching
      ? await this.switchTemplate(
          row,
          task,
          patch.templateKey!,
          !!patch.replaceEdits
        )
      : null;
    const asked = await this.requestOfDraft(task);
    const clientDate = patch.customerActionDue ?? asked?.dueDate;
    const unchecked = !switching && deadlineUnchecked(task);
    const bodyEdited =
      patch.draftBody !== undefined && patch.draftBody !== task.draftBody;
    // Saving an old draft as it is writes it again under the new rule.
    const rewrite = unchecked && !bodyEdited;
    if (
      rewrite ||
      patch.customerActionDue ||
      patch.templateKey ||
      patch.variables ||
      patch.statusParagraph !== undefined ||
      patch.lastContactKind !== undefined ||
      patch.includeBlockB !== undefined
    ) {
      const template =
        patch.templateKey ?? (task.templateKey as ClientUpdateTemplate);
      const variables = {
        ...(await this.baseVariables(row)),
        ...(switched?.variables ?? task.variables ?? {}),
        ...clientVariables(patch.variables),
        // The request keeps the date; the contact only had the first one.
        ...(clientDate
          ? { customerActionDate: formatLongDate(clientDate) }
          : {}),
      };
      const rendered = renderTemplate({
        template,
        variables,
        accountUrl: accountUrl(),
        customerTaskOpen: await clientHasSomethingToDo(row.id),
        statusParagraph:
          patch.statusParagraph ??
          switched?.statusParagraph ??
          (task.variables?.__statusParagraph as
            | M4StatusParagraph
            | undefined) ??
          null,
        lastContactKind:
          patch.lastContactKind ??
          (task.variables?.__lastContactKind as
            | 'confirmed'
            | 'asked'
            | undefined) ??
          null,
        includeBlockB:
          patch.includeBlockB ?? task.variables?.__includeBlockB === 'true',
      });
      set.templateKey = template;
      if (switched) set.contactLogId = switched.contactLogId;
      set.variables = {
        ...Object.fromEntries(
          Object.entries(variables).map(([k, v]) => [k, v ?? null])
        ),
        __statusParagraph:
          patch.statusParagraph ??
          switched?.statusParagraph ??
          task.variables?.__statusParagraph ??
          null,
        __lastContactKind:
          patch.lastContactKind ?? task.variables?.__lastContactKind ?? null,
        ...(DEADLINE_TEMPLATES.includes(template)
          ? { [DEADLINE_MARK]: 'true' }
          : {}),
        __includeBlockB: String(
          patch.includeBlockB ?? task.variables?.__includeBlockB === 'true'
        ),
        // Written from what is on file now.
        ...(switched
          ? {
              [EVIDENCE_CHECKED]: new Date().toISOString(),
              [CHOSEN_BY]: actor.id,
            }
          : {}),
      };
      if (task.variables?.[HISTORY])
        set.variables[HISTORY] = task.variables[HISTORY];
      if (switched)
        set.variables = dropOutdated(set.variables!) as Record<
          string,
          string | null
        >;
      set.draftSubject = rendered.subject;
      set.draftBody = rendered.body;
      set.unresolvedPlaceholders = rendered.unresolved;
    }
    // Staff looked at the draft: the note about the cut-off sending is done.
    if (task.variables?.[SEND_INTERRUPTED]) {
      const { [SEND_INTERRUPTED]: _seen, ...rest } =
        set.variables ?? task.variables;
      set.variables = rest;
    }
    if (patch.evidenceChecked)
      set.variables = {
        ...confirmOutdated(set.variables ?? task.variables ?? {}),
        [EVIDENCE_CHECKED]: checkedAt!.toISOString(),
      } as Record<string, string | null>;
    if (patch.draftSubject !== undefined) set.draftSubject = patch.draftSubject;
    if (patch.draftBody !== undefined && !rewrite && !patch.customerActionDue) {
      set.draftBody = patch.draftBody;
      // The date typed in the text counts, also for another template.
      const promised = promisedDates(patch.draftBody);
      if (promised.length === 1)
        set.variables = {
          ...(set.variables ?? task.variables ?? {}),
          [promiseVariable(
            (set.templateKey ?? task.templateKey) as ClientUpdateTemplate | null
          )]: formatLongDate(promised[0]),
        };
      // Staff corrected the text themselves; the old date must be gone.
      const old = task.variables as Record<string, string | null> | null;
      const stale =
        old?.date && old.date !== old.customerActionDate ? old.date : null;
      if (unchecked && !(stale && mentionsDate(patch.draftBody, stale)))
        set.variables = {
          ...(set.variables ?? task.variables ?? {}),
          [DEADLINE_MARK]: 'true',
        };
      set.unresolvedPlaceholders = [
        ...patch.draftBody.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g),
      ].map((m) => m[1]);
    }
    if (patch.nextStep) {
      const put = putNextStep(
        {
          body: set.draftBody ?? task.draftBody ?? '',
          variables: set.variables ?? task.variables,
        },
        patch.nextStep,
        todayIso()
      );
      set.draftBody = put.body;
      set.variables = put.variables as Record<string, string | null>;
      set.unresolvedPlaceholders = (
        set.unresolvedPlaceholders ??
        task.unresolvedPlaceholders ??
        []
      ).filter((p) => !['specificNextAction', 'actionDate'].includes(p));
    }
    // Not over a draft that is being sent, or that was written again or
    // marked in the meantime.
    const updated = await db.transaction(async (tx: any) => {
      if (
        asked &&
        patch.customerActionDue &&
        asked.dueDate !== patch.customerActionDue
      )
        await this.moveRequestDate(
          tx,
          asked.id,
          patch.customerActionDue,
          actor
        );
      const [saved] = await tx
        .update(clientUpdateTasks)
        .set(set)
        .where(unchanged(task))
        .returning();
      if (!saved)
        throw new Error('Task is not open any more or was changed; reload it');
      return saved as DraftRow;
    });
    const textChanged =
      updated.draftSubject !== task.draftSubject ||
      updated.draftBody !== task.draftBody;
    await this.audit(actor, 'client_updates_draft_edited', task.claimId, {
      taskId,
      ...(switching
        ? {
            previousTemplate: from,
            template: patch.templateKey,
            previousSubject: task.draftSubject,
            previousBody: task.draftBody,
          }
        : {}),
      ...(patch.evidenceChecked ? { evidenceChecked: true } : {}),
      ...(patch.evidenceChecked && outdatedNow
        ? { confirmed: task.variables?.[OUTDATED] }
        : {}),
      ...(!switching && !patch.variables && !textChanged
        ? { textUnchanged: true }
        : {}),
    });
    return { ...updated, version: draftVersion(updated) };
  }

  /** Until when a person knows what was logged about the office. */
  private static checkedUntil(task: DraftRow): number {
    return Math.max(
      task.createdAt?.getTime() ?? 0,
      Date.parse(task.variables?.[EVIDENCE_CHECKED] ?? '') || 0
    );
  }

  /** The contacts logged after `since` that a draft has to be read against. */
  private static contactsAfter(
    contacts: (typeof clientContactLog.$inferSelect)[],
    task: DraftRow,
    since: number
  ) {
    return contacts.filter(
      (k) =>
        k.id !== task.contactLogId &&
        k.type !== 'unsuccessful_attempt' &&
        (k.createdAt?.getTime() ?? 0) > since
    );
  }

  /**
   * A confirmation covers the contacts the person had on their page, and
   * none that was logged since. It counts up to the newest of them.
   */
  private static async checkedAgainst(
    task: DraftRow,
    seenContact: string | null | undefined
  ): Promise<Date> {
    const contacts = await this.listContacts(task.claimId);
    const seen = contacts.find((k) => k.id === seenContact);
    const until = Math.max(
      this.checkedUntil(task),
      seen?.createdAt?.getTime() ?? 0
    );
    const [unseen] = this.contactsAfter(contacts, task, until);
    if (unseen)
      throw new Error(
        `This changed in the meantime, so it was not confirmed. A contact with the office (${unseen.contactDate}) was logged that was not on your page. Reload the page, read it, and check the text again`
      );
    return new Date(until);
  }

  /** The open request this draft tells the client about for the first time. */
  private static async requestOfDraft(
    task: Pick<DraftRow, 'contactLogId'>
  ): Promise<{
    id: string;
    dueDate: IsoDate | null;
    officeDeadline: IsoDate | null;
  } | null> {
    if (!task.contactLogId) return null;
    const [r] = await db
      .select({
        id: clientRequests.id,
        dueDate: clientRequests.dueDate,
        officeDeadline: clientRequests.officeDeadline,
      })
      .from(clientRequests)
      .where(
        and(
          eq(clientRequests.contactLogId, task.contactLogId),
          eq(clientRequests.kind, 'drv_request'),
          eq(clientRequests.state, 'open'),
          eq(clientRequests.round, 1)
        )
      )
      .limit(1);
    return r ?? null;
  }

  /** The date in the draft and the date of the request are the same one. */
  private static async moveRequestDate(
    tx: any,
    requestId: string,
    dueDate: IsoDate,
    actor: Actor
  ): Promise<void> {
    // Loaded on use: that file imports this one.
    const { changeDates } = await import('../client-requests/staff');
    try {
      await changeDates(
        tx,
        requestId,
        { dueDate },
        'Date changed in the draft of the e-mail',
        actor
      );
    } catch (error) {
      if (error instanceof ClientRequestError)
        throw new Error(`Invalid date: ${error.message}`);
      throw error;
    }
  }

  /** The e-mail must name the date the reminders will name. */
  private static async clientDateProblems(task: DraftRow): Promise<string[]> {
    if (!DEADLINE_TEMPLATES.includes(task.templateKey as ClientUpdateTemplate))
      return [];
    const asked = await this.requestOfDraft(task);
    if (!asked) return [];
    if (!asked.dueDate)
      return task.variables?.customerActionDate
        ? [
            'This draft names a date, but the request to the client has none. Put the date in the draft again below.',
          ]
        : [];
    if (asked.dueDate < todayBerlin())
      return [
        `The client’s date (${formatLongDate(asked.dueDate)}) has passed. Put a later date in the draft below.`,
      ];
    const late = clientDateProblem(
      asked.dueDate,
      (await latestClientDates(db, [asked])).get(asked.id) ?? null,
      todayBerlin()
    );
    if (late) return [late.message];
    return mentionsDate(task.draftBody ?? '', asked.dueDate)
      ? []
      : [
          `This draft does not name the date of the request (${formatLongDate(asked.dueDate)}), which the reminders will name. Change the date below, not in the text.`,
        ];
  }

  /**
   * The values a draft takes along to another template. Refuses one that
   * nothing on file supports, and does not replace a text staff changed
   * unless they said so.
   */
  private static async switchTemplate(
    row: ClaimCaseRow,
    task: DraftRow,
    to: ClientUpdateTemplate,
    replaceEdits: boolean
  ) {
    if (task.kind !== 'client_update_draft')
      throw new Error('Not an e-mail task');
    const { facts, contacts } = await this.templateFacts(row);
    const problem = templateProblem(to, facts);
    if (problem)
      throw new Error(
        `Invalid template: "${TEMPLATES[to].title}" does not fit, ${problem}`
      );
    if (!replaceEdits && this.draftEdited(task))
      throw new Error(
        'Changing the template needs your confirmation: this draft was edited, and its text will be replaced'
      );
    const contact = evidenceFor(to, contacts);
    const evidence = contact
      ? this.contactVariables(
          row,
          contact,
          contact as unknown as ContactInput,
          intervalLimit(facts)
        )
      : null;
    // The dates of the old draft were about something else.
    const complaint =
      to === 'M6A' && row.submissionDate
        ? complaintVariables(await this.complaintDates(row))
        : to === 'M6B' && row.submissionDate
          ? { waitLength: waitLengthOf(row.submissionDate, facts.today) }
          : {};
    const variables = {
      ...switchVariables({
        from: task.templateKey as ClientUpdateTemplate | null,
        to,
        variables: task.variables ?? {},
        evidence,
        fallbackPromise: row.nextClientUpdateDue
          ? formatLongDate(row.nextClientUpdateDue)
          : null,
      }),
      ...complaint,
    };
    const { customerUpdateDate: _date, ...current } = this.scheduleValues(
      row,
      facts
    );
    return {
      // The refresh keeps the promised date within its limit.
      variables: UPDATE_TEXTS.includes(to)
        ? { ...variables, ...current }
        : variables,
      contactLogId: contact?.id ?? null,
      statusParagraph:
        (contact?.statusParagraph as M4StatusParagraph | null) ?? null,
    };
  }

  /** The text is not what the template gives: staff changed it. */
  private static draftEdited(task: DraftRow): boolean {
    return !this.asWritten(task);
  }

  /**
   * The draft with the values its text was written from; null: a person
   * changed the text. Drafts from before 30 Dec 2026 do not say which
   * paragraph about the last contact they have.
   */
  private static asWritten(task: DraftRow): DraftRow | null {
    const kinds = task.variables?.__lastContactKind
      ? [task.variables.__lastContactKind]
      : [null, 'confirmed', 'asked'];
    for (const kind of kinds) {
      const draft = kind
        ? {
            ...task,
            variables: { ...(task.variables ?? {}), __lastContactKind: kind },
          }
        : task;
      // Written while the client had something to do, or while not.
      for (const todo of [true, false]) {
        const rendered = renderStoredDraft(draft, todo);
        if (
          rendered.subject === task.draftSubject &&
          rendered.body === task.draftBody
        )
          return draft;
      }
    }
    return null;
  }

  /**
   * A draft nobody will send. A scheduled one does not come back for the
   * same period (scheduledDue). A six-month review can go the same way once
   * a decision is on file: there is nothing left to review.
   */
  static async discardDraft(
    taskId: string,
    reason: string,
    actor: Actor
  ): Promise<void> {
    const task = await this.getTask(taskId);
    if (!task) throw new Error('Task not found');
    const row = await this.requireCase(task.claimId);
    const review = task.kind === 'senior_review';
    if (review && !row.decisionReceivedAt)
      throw new Error(
        'The review needs to be finished: no decision is on file'
      );
    const record = {
      cancelledBecause: reason,
      ...(task.trigger === 'scheduled' && row.nextClientUpdateDue
        ? {
            [DISCARDED_ON]: todayIso(),
            [DISCARDED_PROMISE]: row.nextClientUpdateDue,
          }
        : {}),
    };
    const [done] = await db
      .update(clientUpdateTasks)
      .set({
        status: 'cancelled',
        updatedAt: new Date(),
        variables: sql`coalesce(${clientUpdateTasks.variables}, '{}'::jsonb) || ${JSON.stringify(record)}::jsonb`,
      })
      .where(
        and(
          eq(clientUpdateTasks.id, taskId),
          eq(clientUpdateTasks.status, 'open')
        )
      )
      .returning();
    if (!done) throw new Error('Task is not open');
    await this.audit(
      actor,
      review
        ? 'client_updates_senior_review_discarded'
        : 'client_updates_draft_discarded',
      done.claimId,
      { taskId, template: done.templateKey, reason }
    );
    if (review)
      await StaffTaskSources.seniorReviewChanged(db, taskId, {
        actorId: actor.id,
        reason: 'Six-month review not needed: a decision is on file',
      });
  }

  /**
   * The day the next scheduled update is written for: the date promised to
   * the client, or the round after it once staff discarded that draft. The
   * promise on the case stays as it is.
   */
  private static async scheduledDue(
    row: ClaimCaseRow,
    limit: () => Promise<number | null>
  ): Promise<IsoDate> {
    const promised = row.nextClientUpdateDue!;
    const discarded: { variables: TemplateVariables | null }[] = await db
      .select({ variables: clientUpdateTasks.variables })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, row.id),
          eq(clientUpdateTasks.status, 'cancelled'),
          eq(clientUpdateTasks.trigger, 'scheduled')
        )
      );
    const last = discarded
      .filter((t) => t.variables?.[DISCARDED_PROMISE] === promised)
      .map((t) => t.variables![DISCARDED_ON]!)
      .sort()
      .pop();
    return last
      ? dueAfterDiscard(row.submissionDate!, promised, last, await limit())
      : promised;
  }

  /**
   * The scheduled update, when it is due and no draft is open. Returns
   * whether one was written.
   */
  private static async draftScheduled(
    row: ClaimCaseRow,
    today: IsoDate,
    interim: Interim
  ): Promise<boolean> {
    const due = row.nextClientUpdateDue
      ? await this.scheduledDue(row, async () =>
          intervalLimit((await this.templateFacts(row, today, interim)).facts)
        )
      : null;
    if (!due || !isDraftDue(due, today)) return false;
    const [open] = await db
      .select({ id: clientUpdateTasks.id })
      .from(clientUpdateTasks)
      .where(
        and(
          eq(clientUpdateTasks.claimId, row.id),
          eq(clientUpdateTasks.kind, 'client_update_draft'),
          inArray(clientUpdateTasks.status, ['open', 'sending'])
        )
      )
      .limit(1);
    if (open) return false;
    const { facts, current } = await this.templateFacts(
      // With the office action `ensureOfficeAction` has just set.
      await this.requireCase(row.id),
      today,
      interim
    );
    const input = await this.scheduledInput(
      row,
      facts,
      scheduledSent(current),
      due
    );
    // Nothing true to say: a warning asks a person (updatePrompts).
    if (!input) return false;
    await this.createDraftTask(input);
    return true;
  }

  /** Open, and no posting-date flag set or cleared since `task` was read. */
  private static stillOpen(task: DraftRow) {
    const flag = task.variables?.[DATES_CHANGED] ?? null;
    return and(
      eq(clientUpdateTasks.status, 'open'),
      sql`${clientUpdateTasks.variables}->>${DATES_CHANGED}::text is not distinct from ${flag}::text`
    );
  }

  /**
   * Marks the draft as being sent if it is still the one that was checked:
   * a correction, a renewal or a mark ("outdated") saved since then stops
   * it. Under the lock of the claim, so that an event being recorded is
   * waited for. No connection is held while the e-mail goes out.
   */
  private static async claimForSending(
    task: DraftRow,
    /** A transaction that holds the lock on the claim already. */
    locked?: Pick<typeof db, 'update'>
  ): Promise<boolean> {
    const claim = async (exec: Pick<typeof db, 'update'>) => {
      const claimed = await exec
        .update(clientUpdateTasks)
        .set({ status: 'sending', updatedAt: new Date() })
        .where(unchanged(task))
        .returning({ id: clientUpdateTasks.id });
      return claimed.length > 0;
    };
    if (locked) return claim(locked);
    return db.transaction(async (tx: any) => {
      await this.lockCase(tx, task.claimId);
      return claim(tx);
    });
  }

  /**
   * What was recorded on the case while the checks ran, whose refresh of
   * the drafts has not happened or failed; null: nothing.
   */
  private static async changedWhileSending(
    task: DraftRow,
    row: ClaimCaseRow,
    facts: TemplateFacts
  ): Promise<string | null> {
    const now = await this.requireCase(row.id);
    if (heldByWithdrawal(now)) return WITHDRAWAL_HELD;
    const { facts: f } = await this.templateFacts(now, facts.today);
    const stamp = (r: ClaimCaseRow, x: TemplateFacts) =>
      JSON.stringify([
        x.interim,
        x.decisionOnFile,
        x.decisionWaiting,
        x.officeRejected,
        x.heard,
        x.told,
        x.sent.length,
        x.contacts.length,
        r.status,
        r.clientUpdateStoppedAt,
        visibleOfficeAction(r),
      ]);
    if (stamp(now, f) === stamp(row, facts)) return null;
    const why = outdatedReason(
      {
        templateKey: task.templateKey,
        body: task.draftBody ?? '',
        statedAction: task.variables?.actionDate ?? undefined,
      },
      f,
      actionAhead(visibleOfficeAction(now), f.today)
    );
    return `Something new was recorded on the case while this was being sent, so it did not go out. ${why ? `${why.reason} ` : ''}Reload the case and check the text`;
  }

  /** The e-mail did not go out: the draft can be edited and sent again. */
  private static async reopenAfterSending(
    taskId: string,
    claimId: string
  ): Promise<void> {
    await db
      .update(clientUpdateTasks)
      .set({ status: 'open', updatedAt: new Date() })
      .where(
        and(
          eq(clientUpdateTasks.id, taskId),
          eq(clientUpdateTasks.status, 'sending')
        )
      );
    await this.dropEndedDrafts(claimId);
    // What arrived in the meantime passed over a draft being sent.
    await this.refreshQuietly(claimId);
  }

  /**
   * A draft in "sending" is left alone when the case ends. Open again, a
   * routine one must not stay to be sent.
   */
  private static async dropEndedDrafts(claimId: string): Promise<void> {
    const row = await this.requireCase(claimId);
    if (updatesOff(row) || row.clientUpdateStoppedAt)
      await this.cancelOpenTasks(claimId, 'case ended while sending', {
        keepContactDrafts: true,
      });
  }

  /**
   * Drafts a crash left in "sending" are open again. Whether the e-mail went
   * out is not known, so the log, the audit trail and the draft say so.
   */
  private static async reopenInterruptedSends(now: Date): Promise<void> {
    const reopened = await db
      .update(clientUpdateTasks)
      .set({
        status: 'open',
        updatedAt: new Date(),
        variables: sql`coalesce(${clientUpdateTasks.variables}, '{}'::jsonb) || ${JSON.stringify({ [SEND_INTERRUPTED]: 'true' })}::jsonb`,
      })
      .where(
        and(
          eq(clientUpdateTasks.status, 'sending'),
          lt(
            clientUpdateTasks.updatedAt,
            new Date(now.getTime() - SEND_INTERRUPTED_MS)
          )
        )
      )
      .returning({
        id: clientUpdateTasks.id,
        claimId: clientUpdateTasks.claimId,
      });
    for (const { id, claimId } of reopened) {
      logger.warn('Client update was interrupted while sending', {
        taskId: id,
        claimId,
      });
      await db.insert(auditLogs).values({
        userId: null,
        action: 'client_updates_send_interrupted',
        resource: 'claim',
        resourceId: claimId,
        details: { taskId: id, delivery: 'unknown' },
      });
      await this.dropEndedDrafts(claimId);
    }
  }

  /**
   * Send the draft. Refuses with the pre-send problems when a placeholder
   * is unresolved, "nothing needed" appears while a task is open, or a
   * stated contact has no log entry. On success: task closed,
   * lastClientUpdateSent = today, nextClientUpdateDue = the promised date
   * (≤ 28 / ≤ 14 days); a routine acknowledgement keeps the existing date.
   */
  static async sendTask(
    taskId: string,
    actor: Actor,
    options: {
      promisedUpdateDate?: IsoDate | null;
      /** Days ahead in the text that are not our next update. */
      otherDates?: IsoDate[];
      routineAcknowledgement?: boolean;
      statedContactDates?: IsoDate[];
      /** The address staff saw next to the draft. */
      expectedTo?: string | null;
      /** The draft staff had in front of them (`draftVersion`). */
      seenVersion?: string;
      /** For a text of their own: does it tell the good news (told.ts)? */
      tellsNews?: NewsAnswer | null;
      /** A manager: the text is right although it names another day. */
      followUpOverride?: { key: string; reason: string } | null;
    } = {}
  ): Promise<{
    sent: boolean;
    problems: string[];
    nextClientUpdateDue: IsoDate | null;
    /** The box the sender has to answer first. */
    question?: NewsQuestion;
    /** What a manager may override, by its key. */
    followUp?: { key: string; reason: string };
  }> {
    const [before] = await db
      .select({ claimId: clientUpdateTasks.claimId })
      .from(clientUpdateTasks)
      .where(eq(clientUpdateTasks.id, taskId));
    const callIds = before ? await callsToTell(before.claimId) : [];
    const shown = await this.getTask(taskId);
    if (!shown) throw new Error('Task not found');
    if (shown.status !== 'open') throw new Error('Task is not open');
    if (shown.kind !== 'client_update_draft')
      throw new Error('Not an e-mail task');
    const current = await this.requireCase(shown.claimId);
    // Before anything that renews or cancels a draft.
    if (heldByWithdrawal(current))
      return {
        sent: false,
        problems: [WITHDRAWAL_HELD],
        nextClientUpdateDue: current.nextClientUpdateDue,
      };
    if (options.seenVersion && options.seenVersion !== draftVersion(shown))
      return {
        sent: false,
        problems: [DRAFT_CHANGED],
        nextClientUpdateDue: current.nextClientUpdateDue,
      };
    // Not quietly: a draft that could not be checked does not go out.
    await this.refreshOpenDrafts(shown.claimId);
    let task = (await this.getTask(taskId))!;
    const row = await this.requireCase(task.claimId);
    if (task.status !== 'open' || task.draftBody !== shown.draftBody)
      return {
        sent: false,
        problems: [
          task.status === 'superseded'
            ? 'This draft is no longer true and was set aside: something new is on file. Reload the case'
            : 'Something new is on file, so this draft was written again: reload it, read it, then send it',
        ],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    if (task.variables?.[OUTDATED])
      return {
        sent: false,
        problems: [
          `This draft is outdated. ${task.variables[OUTDATED]} Correct the text and confirm it, or choose another template`,
        ],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };

    if (updatesOff(row) && task.trigger !== 'contact') {
      await this.cancelOpenTasks(row.id, 'no routine updates', {
        keepContactDrafts: true,
      });
      return {
        sent: false,
        problems: [
          isClosedCase(row)
            ? 'The claim is closed; routine updates are no longer sent'
            : 'Routine client updates are for GPR claims only',
        ],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    }

    // Replace a stale draft: a decision or funds event closes the sequence.
    if (row.clientUpdateStoppedAt && task.trigger !== 'contact') {
      await this.cancelOpenTasks(row.id, 'sequence stopped');
      return {
        sent: false,
        problems: [
          row.clientUpdateStopReason === OFFICE_REJECTION_STOP
            ? OFFICE_REJECTED
            : 'The waiting sequence has stopped (decision/funds recorded); use the A1–A3 mails',
        ],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    }

    const changed = task.variables?.[DATES_CHANGED];
    if (changed) {
      return {
        sent: false,
        problems: [datesChangedProblem(changed)],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    }

    if (task.templateKey === 'M6A') {
      const problem = await this.complaintHeld(
        taskId,
        row,
        options.promisedUpdateDate ?? null
      );
      if (problem)
        return {
          sent: false,
          problems: [problem],
          nextClientUpdateDue: row.nextClientUpdateDue,
        };
      // The check may have saved the dates of today; the text is the same.
      const now = await this.getTask(taskId);
      if (
        now &&
        draftVersion(now) === draftVersion(task) &&
        !now.variables?.[OUTDATED]
      )
        task = now;
    }

    if (deadlineUnchecked(task))
      return {
        sent: false,
        problems: [
          'This draft may show the date of the letter instead of the client’s deadline. Check the deadline and save the draft again before sending.',
        ],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };

    const dateProblems = await this.clientDateProblems(task);
    if (dateProblems.length)
      return {
        sent: false,
        problems: dateProblems,
        nextClientUpdateDue: row.nextClientUpdateDue,
      };

    const { facts, contacts, tasks } = await this.templateFacts(row);
    const customerTaskOpen = await clientHasSomethingToDo(row.id);
    const check = checkBeforeSend({
      subject: task.draftSubject ?? '',
      body: task.draftBody ?? '',
      customerTaskOpen,
      statedContactDates: options.statedContactDates,
      loggedContactDates: contacts.map((c) => c.contactDate),
    });
    if (!check.ok) {
      return {
        sent: false,
        problems: check.problems,
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    }

    const to = await this.claimantEmail(row);
    if (!to)
      return {
        sent: false,
        problems: ['Client has no e-mail address'],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };

    // Also after "I have checked the text": this date is checked last.
    const planned = actionAhead(visibleOfficeAction(row), facts.today);
    const followUp = followUpReason(
      {
        templateKey: task.templateKey,
        body: task.draftBody ?? '',
        statedAction: task.variables?.actionDate ?? undefined,
      },
      facts,
      planned
    );
    // Only for the difference the manager saw.
    const overridden =
      followUp && options.followUpOverride?.key === followUp.key
        ? options.followUpOverride.reason.trim()
        : null;
    if (overridden !== null) {
      const refusal = !can(
        await StaffRolesService.roleOf(actor),
        'updates.override_follow_up'
      )
        ? forbiddenMessage('updates.override_follow_up')
        : overridden.length < 3
          ? 'The override needs a reason'
          : null;
      if (refusal)
        return {
          sent: false,
          problems: [refusal],
          followUp: followUp!,
          nextClientUpdateDue: row.nextClientUpdateDue,
        };
    }
    const problems = dispatchProblems({
      template: task.templateKey as ClientUpdateTemplate,
      templateTitle:
        TEMPLATES[task.templateKey as ClientUpdateTemplate]?.title ??
        'This update',
      templateProblem: draftProblem(
        task.templateKey as ClientUpdateTemplate,
        facts
      ),
      subject: task.draftSubject ?? '',
      body: task.draftBody ?? '',
      today: facts.today,
      to,
      expectedTo: options.expectedTo,
      clientName: { first: row.firstName, last: row.lastName },
      accountUrl: accountUrl(),
      customerTaskOpen,
      decisionOnFile: facts.decisionOnFile,
      decisionWaiting: facts.decisionWaiting,
      officeRejected: facts.officeRejected,
      otherDrafts: tasks.filter(
        (t) =>
          t.id !== task.id &&
          t.kind === 'client_update_draft' &&
          (t.status === 'open' || t.status === 'sending')
      ),
      reviewer: { name: row.reviewerName, role: row.reviewerRole },
      heardSinceLast: facts.heard,
      fundsOnFile: facts.interim === 'funds',
      newerContacts: this.contactsAfter(
        contacts,
        task,
        this.checkedUntil(task)
      ),
      promisedUpdateDate: options.promisedUpdateDate,
      followUpProblem:
        followUp && overridden === null
          ? `${followUp.reason} ${followUp.todo}`
          : null,
      nextStepProblem: nextStepProblem(
        {
          templateKey: task.templateKey,
          body: task.draftBody ?? '',
          variables: task.variables,
        },
        facts,
        planned
      ),
      waitProblem:
        task.templateKey === 'M6B' && row.submissionDate
          ? waitProblem(
              task.draftBody ?? '',
              waitLengthOf(row.submissionDate, facts.today)
            )
          : null,
    });
    if (problems.length)
      return {
        sent: false,
        problems,
        ...(followUp && overridden === null ? { followUp } : {}),
        nextClientUpdateDue: row.nextClientUpdateDue,
      };

    const ended = noNextUpdate(row);
    const promise = promiseOfText({
      subject: task.draftSubject ?? '',
      body: task.draftBody ?? '',
      promisedUpdateDate: options.promisedUpdateDate,
      otherDates: options.otherDates,
      ended,
      current: row.nextClientUpdateDue,
      today: facts.today,
      submissionDate: row.submissionDate,
      limit: intervalLimit(facts),
      active:
        !ended &&
        isSequenceActive({
          submissionDate: row.submissionDate,
          stoppedAt: isoFromDate(row.clientUpdateStoppedAt),
          off: updatesOff(row),
        }),
      acknowledgement: isRoutineAcknowledgement(
        task.templateKey as ClientUpdateTemplate
      ),
      receipt:
        isRoutineAcknowledgement(task.templateKey as ClientUpdateTemplate) &&
        options.routineAcknowledgement !== false,
    });
    const takeover = await takeoverProblem(
      row.id,
      actor.id,
      task.draftBody ?? ''
    );
    const refused = [promise.problem, takeover.problem].filter(
      (p): p is string => !!p
    );
    if (refused.length)
      return {
        sent: false,
        problems: refused,
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    // An unchanged template is known to tell the news or not.
    const untold =
      (facts.interim === 'funds' || facts.interim === 'decision') &&
      !facts.told?.includes(facts.interim) &&
      (this.draftEdited(task) || !!task.variables?.[CALL_SENTENCE])
        ? facts.interim
        : null;
    const ask = newsQuestion(
      untold,
      options.tellsNews,
      task.draftBody ?? '',
      task.templateKey
    );
    if (ask)
      return {
        sent: false,
        problems: [ask.problem],
        question: ask.question,
        nextClientUpdateDue: row.nextClientUpdateDue,
      };

    const paragraphs = (task.draftBody ?? '').split(/\n\n/);
    const buttonLabel =
      TEMPLATES[task.templateKey as ClientUpdateTemplate]?.button;
    const mail = {
      to,
      subject: task.draftSubject ?? '',
      paragraphs,
      button: buttonLabel ? { label: buttonLabel, url: accountUrl() } : null,
      fromName:
        takeover.signer?.name ??
        (await OpsSettingsService.payoutSigner()).senderName,
      photo: takeover.signer?.headshotUrl ?? null,
      replyTo: clientReplyTo(row.communicationOwnerEmail, 'gpr'),
    };
    const claimed =
      task.templateKey === 'M6A'
        ? await this.claimComplaintForSending(task, promise.date)
        : await this.claimForSending(task);
    if (!claimed) {
      const now = await this.getTask(taskId);
      if (now?.status !== 'open') throw new Error('Task is not open');
      const change = now.variables?.[DATES_CHANGED];
      const over =
        task.templateKey === 'M6A' &&
        this.complaintOver(await this.requireCase(row.id));
      return {
        sent: false,
        problems: [
          change
            ? datesChangedProblem(change)
            : over ||
              (now.variables?.[OUTDATED]
                ? `This draft is outdated. ${now.variables[OUTDATED]} Correct the text and confirm it, or choose another template`
                : 'The draft changed while it was being sent: reload it and check the text'),
        ],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    }
    let ok = false;
    let late: string | null = null;
    try {
      late = await this.changedWhileSending(task, row, facts);
      if (!late) {
        const out = await mailClientUpdate(row.id, mail);
        ok = out.sent;
        if (out.held) late = WITHDRAWAL_HELD;
      }
    } finally {
      if (!ok) await this.reopenAfterSending(taskId, row.id);
    }
    if (!ok) {
      return {
        sent: false,
        problems: [late ?? 'E-mail delivery failed; the task stays open'],
        nextClientUpdateDue: row.nextClientUpdateDue,
      };
    }

    const today = todayIso();
    const template = task.templateKey as ClientUpdateTemplate;
    const routine =
      options.routineAcknowledgement ??
      // The field is filled in for every text with a date, receipts too.
      isRoutineAcknowledgement(template);
    // The promised date, or the one the client has already. On a closed
    // case the news is out, and nothing new can be promised. The same while
    // a rejection is worked on, where a new date may be promised; a receipt
    // is no news.
    const newsIsOut =
      isClosedCase(row) ||
      (row.clientUpdateStopReason === OFFICE_REJECTION_STOP && !routine);
    const nextDue: IsoDate | null =
      promise.date ?? (newsIsOut ? null : row.nextClientUpdateDue);
    const moves = !!promise.date || newsIsOut;

    await db.transaction(async (tx: any) => {
      await tx
        .update(clientUpdateTasks)
        .set({
          status: 'sent',
          sentAt: new Date(),
          sentBy: actor.id,
          sentSubject: task.draftSubject,
          sentBody: task.draftBody,
          variables: sql`(coalesce(${clientUpdateTasks.variables}, '{}'::jsonb) - ${SEND_INTERRUPTED}::text) || ${JSON.stringify(
            untold ? { [TELLS_NEWS]: storedAnswer(options.tellsNews!) } : {}
          )}::jsonb`,
          promisedUpdateDate: promise.date,
          updatedAt: new Date(),
        })
        .where(eq(clientUpdateTasks.id, taskId));
      if (!routine) await clientWasTold(tx, row.id, taskId, actor.id, callIds);
      await tx
        .update(claimCase)
        .set({
          lastClientUpdateSent: today,
          ...(moves ? { nextClientUpdateDue: nextDue } : {}),
          updatedAt: new Date(),
        })
        .where(eq(claimCase.id, row.id));
      if (!routine || promise.date)
        await nextUpdateSettled(tx, row.id, {
          actorId: actor.id,
          reason: 'The client update was sent',
        });
      // One entry on the claim's timeline, linked to the text as sent.
      const [claim] = await tx
        .select({ workflowState: claimsTable.workflowState })
        .from(claimsTable)
        .where(eq(claimsTable.id, row.id));
      await tx.insert(claimWorkflowStates).values({
        claimId: row.id,
        state: claim?.workflowState ?? 'draft',
        previousState: claim?.workflowState ?? null,
        triggeredBy: 'admin',
        metadata: {
          type: 'client_update',
          taskId,
          template,
          subject: task.draftSubject,
          to,
          promisedUpdateDate: promise.date,
          adminUserId: actor.id,
          adminEmail: actor.email,
        },
        createdAt: new Date(),
      });
    });
    await this.audit(actor, 'client_update_sent', row.id, {
      taskId,
      template,
      promisedUpdateDate: promise.date,
      routineAcknowledgement: routine,
      ...(untold ? { tellsNews: options.tellsNews } : {}),
    });
    // It went out: a problem with another draft must not say otherwise.
    await this.refreshComplaintDraft(row.id).catch((e) =>
      logger.error('Complaint draft not refreshed', toErrorMeta(e))
    );
    if (overridden !== null)
      await this.audit(actor, 'client_updates_follow_up_override', row.id, {
        taskId,
        difference: followUp!.reason,
        reason: overridden,
      });
    return { sent: true, problems: [], nextClientUpdateDue: nextDue };
  }

  /**
   * Finish the six-month review: who reviewed, in which role and why. With
   * a complaint it has to be in the contact log, and M6A tells the client;
   * otherwise M6B is drafted, to be edited and sent. Nothing is sent here.
   * With a decision on file (reviews from before the rule) it is only
   * recorded: both texts are about a case without one.
   */
  static async completeTask(
    taskId: string,
    actor: Actor,
    outcome: SeniorReviewOutcome
  ): Promise<{ template: ClientUpdateTemplate; taskId: string | null }> {
    const task = await this.getTask(taskId);
    if (!task) throw new Error('Task not found');
    if (task.kind !== 'senior_review') throw new Error('Not a review task');
    if (task.status !== 'open') throw new Error('Task is not open');
    const reason = outcome.reason.trim();
    if (!reason) throw new Error('The review needs a reason');
    const reviewer = await resolveReviewer(outcome);
    const row = await this.requireCase(task.claimId);
    const { facts, contacts, tasks } = await this.templateFacts(row);
    const complaint = evidenceFor('M6A', contacts);
    if (outcome.complaintFiled && !complaint)
      throw new Error(
        'The review needs the complaint in the contact log first: record when and how it was sent'
      );
    if (!outcome.complaintFiled && complaint)
      throw new Error(
        'Invalid outcome: a complaint is in the contact log; finish the review with it'
      );

    const template = selectSeniorReviewTemplate(outcome);
    const after: ClaimCaseRow = {
      ...row,
      reviewerName: reviewer.name,
      reviewerRole: reviewer.role,
    };
    const fits =
      !facts.decisionOnFile &&
      !templateProblem(template, {
        ...facts,
        // The draft is written and held until the decision is checked.
        decisionWaiting: false,
        review: { complaintFiled: outcome.complaintFiled },
      });
    // The complaint contact usually drafted M6A already.
    const has = tasks.some(
      (t) =>
        t.templateKey === template &&
        ['open', 'sending', 'sent'].includes(t.status)
    );
    const promise = row.submissionDate
      ? formatLongDate(latestNextUpdate(row.submissionDate, todayIso()))
      : null;
    const draft =
      !fits || has || heldByWithdrawal(row)
        ? null
        : await this.renderDraft({
            row: after,
            template,
            trigger: complaint ? 'contact' : 'milestone',
            contactLogId: complaint?.id ?? null,
            dueDate: todayIso(),
            variables: complaint
              ? await this.complaintValues(after, complaint)
              : {
                  date: promise,
                  customerUpdateDate: promise,
                  reviewOutcome: outcome.clientText?.trim() || null,
                  waitLength: row.submissionDate
                    ? waitLengthOf(row.submissionDate, todayIso())
                    : null,
                },
          });

    const action = officeActionOf(row);
    const created = await db.transaction(async (tx: any) => {
      const [closed] = await tx
        .update(clientUpdateTasks)
        .set({
          status: 'done',
          sentAt: new Date(),
          sentBy: actor.id,
          sentBody: reason,
          assignedTo: reviewer.name,
          variables: reviewRecord(reviewer, outcome),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(clientUpdateTasks.id, taskId),
            eq(clientUpdateTasks.status, 'open')
          )
        )
        .returning({ id: clientUpdateTasks.id });
      if (!closed) throw new Error('Task is not open');
      await tx
        .update(claimCase)
        .set({
          reviewerName: reviewer.name,
          reviewerRole: reviewer.role,
          // The review was the next step with the office.
          ...(action?.type === 'senior_review' && action.status !== 'done'
            ? {
                nextOfficeAction: {
                  ...action,
                  status: 'done' as const,
                  completedAt: new Date().toISOString(),
                },
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(claimCase.id, row.id));
      if (action?.type === 'senior_review')
        await syncCallTasks(tx, row.id, { actorId: actor?.id });
      if (!draft) return null;
      await this.supersedeOpenDrafts(row.id, undefined, tx);
      const [inserted] = await tx
        .insert(clientUpdateTasks)
        .values(draft)
        .returning();
      return inserted as DraftRow;
    });
    await this.audit(actor, 'client_updates_senior_review_done', task.claimId, {
      taskId,
      ...reviewRecord(reviewer, outcome),
      reason,
      template,
      draftTaskId: created?.id ?? null,
    });
    await StaffTaskSources.seniorReviewChanged(db, taskId, {
      actorId: actor.id,
      reason: 'Six-month review finished',
    });
    if (created) await this.sendDraftNotice(after, created);
    return { template, taskId: created?.id ?? null };
  }

  // ---------------- daily run ----------------

  /**
   * Daily: draft the scheduled update ≥ 1 working day before it is due,
   * create the senior review task at + 6 months, keep the office action
   * current, and mail ops the warnings.
   */
  static async runDaily(now: Date = new Date()): Promise<{
    today: IsoDate;
    casesChecked: number;
    draftsCreated: number;
    seniorReviewsCreated: number;
    warnings: Array<CaseWarning & { claimId: string; claimant: string }>;
  }> {
    const today = todayIso(now);
    await this.reopenInterruptedSends(now);
    const rows = await db
      .select(caseWithWithdrawal)
      .from(claimCase)
      .where(
        and(
          sql`${claimCase.status} <> 'draft'`,
          sql`(${claimCase.submissionDate} is not null or ${claimCase.lawFirmReleasedAt} is not null or ${claimCase.nextClientUpdateDue} is not null)`,
          // Not with the firm yet (ATLAES check, correction, filing date;
          // e.g. pulled back by migration 0041): no posting-date or
          // update warnings until it is released again.
          sql`not (${claimCase.submissionDate} is null and ${claimCase.lawFirmReleasedAt} is null and ${claimCase.reviewStatus} is not null)`
        )
      );

    const reported = await reportedOffices(rows);
    const interims = await interimStates(rows, now);
    let draftsCreated = 0;
    let seniorReviewsCreated = 0;
    const warnings: Array<CaseWarning & { claimId: string; claimant: string }> =
      [];
    /** Shown to managers, not in the daily e-mail. */
    const onDashboard = new Set<CaseWarning>();
    const { postingDays } = await OpsSettingsService.lawFirmMonitor();

    for (const row of rows) {
      const stoppedAt = isoFromDate(row.clientUpdateStoppedAt);
      const active = isSequenceActive({
        submissionDate: row.submissionDate,
        stoppedAt,
        off: updatesOff(row) || heldByWithdrawal(row),
      });

      if (active) {
        await this.ensureOfficeAction(row.id).catch((e) =>
          logger.error('ensureOfficeAction failed', toErrorMeta(e))
        );

        // Six-month review, once per case. A staff task shows it to the
        // reviewer (Settings → who gets new tasks); no alert is mailed.
        const m = milestones(row.submissionDate!);
        if (
          today >= m.seniorReviewDue &&
          !row.seniorReviewTaskCreatedAt &&
          // With either one here the office has decided.
          !row.decisionReceivedAt &&
          !row.fundsReceivedAt
        ) {
          const [review] = await db
            .insert(clientUpdateTasks)
            .values({
              claimId: row.id,
              kind: 'senior_review',
              trigger: 'milestone',
              assignedTo: row.reviewerName || 'Not chosen yet',
              dueDate: m.seniorReviewDue,
              status: 'open',
            })
            .returning({ id: clientUpdateTasks.id });
          await this.patchCase(row.id, { seniorReviewTaskCreatedAt: now });
          await StaffTaskSources.seniorReviewChanged(db, review.id, {
            actorId: null,
            reason: 'Six months without a decision',
          });
          seniorReviewsCreated += 1;
        }

        const interim = interims.get(row.id) ?? null;
        await this.refreshQuietly(row.id, { now, interim });

        if (await this.draftScheduled(row, today, interim)) draftsCreated += 1;
      }

      for (const w of computeWarnings(
        warningInput(row, reported.get(row.id), {
          today,
          interim: interims.get(row.id) ?? null,
        }),
        today,
        postingLimit(row, postingDays)
      )) {
        const warning = {
          ...w,
          claimId: row.id,
          claimant: claimantName(row),
        };
        warnings.push(warning);
        // Repeated every day until the firm posts: for GPR the figures on
        // Home → Management replace it (services/law-firm-monitor.ts).
        if (
          w.kind === 'posting_date_unconfirmed' &&
          resolveCaseType(row) === 'drv_refund'
        )
          onDashboard.add(warning);
        if (
          w.kind === 'next_action_missing' ||
          w.kind === 'update_text_missing'
        )
          onDashboard.add(warning);
      }
    }

    const mailed = warnings.filter((w) => !onDashboard.has(w));
    if (mailed.length && env.OPS_NOTIFICATION_EMAIL) {
      await sendOpsLawFirmActivityEmail({
        brand: 'gpr',
        subject: `Client updates: ${mailed.length} warning${mailed.length === 1 ? '' : 's'} on ${today}`,
        summary: 'Cases needing attention in the client-update engine',
        detailLines: mailed.map(
          (w) => `${w.claimant}: ${w.kind.replace(/_/g, ' ')} — ${w.detail}`
        ),
        claimUrl: `${env.ADMIN_URL.replace(/\/$/, '')}/home`,
      }).catch(() => false);
    }

    logger.info('Client updates daily run', {
      today,
      cases: rows.length,
      draftsCreated,
      seniorReviewsCreated,
      warnings: warnings.length,
    });
    return {
      today,
      casesChecked: rows.length,
      draftsCreated,
      seniorReviewsCreated,
      warnings,
    };
  }

  /** All current admin warnings (computed live). */
  static async listWarnings(now: Date = new Date()) {
    const today = todayIso(now);
    const rows = await db
      .select(caseWithWithdrawal)
      .from(claimCase)
      .where(
        sql`${claimCase.status} <> 'draft' and (${claimCase.submissionDate} is not null or ${claimCase.lawFirmReleasedAt} is not null or ${claimCase.fundsReceivedAt} is not null)`
      );
    const reported = await reportedOffices(rows);
    const interims = await interimStates(rows, now);
    const { postingDays } = await OpsSettingsService.lawFirmMonitor();
    const out: Array<CaseWarning & { claimId: string; claimant: string }> = [];
    for (const row of rows) {
      for (const w of computeWarnings(
        warningInput(row, reported.get(row.id), {
          today,
          interim: interims.get(row.id) ?? null,
        }),
        today,
        postingLimit(row, postingDays)
      )) {
        out.push({ ...w, claimId: row.id, claimant: claimantName(row) });
      }
    }
    return out;
  }

  private static async latestVerifiedContact(claimId: string) {
    const later = await laterFiling(claimId);
    const [row] = await db
      .select()
      .from(clientContactLog)
      .where(
        and(
          eq(clientContactLog.claimId, claimId),
          eq(clientContactLog.uncertain, false),
          sql`${clientContactLog.type} <> 'unsuccessful_attempt'`,
          later ? gte(clientContactLog.contactDate, later.filedOn) : undefined,
          // Not one a later entry corrects.
          sql`not exists (select 1 from ${officeCallLog} where ${officeCallLog.correctsContactId} = ${clientContactLog.id})`
        )
      )
      .orderBy(
        desc(clientContactLog.contactDate),
        desc(clientContactLog.createdAt)
      )
      .limit(1);
    return row ?? null;
  }

  // ---------------- admin case view ----------------

  /** The date to propose when an update goes out today; null: no schedule. */
  private static suggestedUpdate(
    row: ClaimCaseRow,
    today: IsoDate,
    limit: number | null
  ) {
    if (
      !isSequenceActive({
        submissionDate: row.submissionDate,
        stoppedAt: isoFromDate(row.clientUpdateStoppedAt),
        off: updatesOff(row) || heldByWithdrawal(row),
      })
    )
      return null;
    const days = updateIntervalDays(row.submissionDate!, today, limit);
    return {
      suggested: latestNextUpdate(row.submissionDate!, today, limit),
      latest: addDays(today, days),
      days,
    };
  }

  static async getAdminCase(claimId: string, now: Date = new Date()) {
    const row = await this.requireCase(claimId);
    const today = todayIso(now);
    await this.refreshQuietly(claimId, { now });
    const reported = await reportedOffices([row]);
    const [contacts, tasks, letters, taskDocs] = await Promise.all([
      this.listContacts(claimId),
      this.listTasks({ claimId }),
      db
        .select({ letter: clientLetters, document: documents })
        .from(clientLetters)
        .innerJoin(documents, eq(documents.id, clientLetters.documentId))
        .where(eq(clientLetters.claimId, claimId))
        .orderBy(desc(clientLetters.createdAt)),
      db
        .select({ doc: clientTaskDocumentColumns, document: documents })
        .from(clientTaskDocuments)
        .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
        .where(eq(clientTaskDocuments.claimId, claimId))
        .orderBy(desc(clientTaskDocuments.createdAt)),
    ]);
    const { postingDays } = await OpsSettingsService.lawFirmMonitor();
    const { facts } = await this.templateFacts(row, today);
    const warnings = computeWarnings(
      warningInput(row, reported.get(row.id), {
        today,
        interim: facts.interim ?? null,
      }),
      today,
      postingLimit(row, postingDays)
    );
    return {
      /** The last call to the office, for whoever writes to the client. */
      latestCall: await latestCall(claimId),
      nextUpdate: this.suggestedUpdate(row, today, intervalLimit(facts)),
      /** Templates staff may switch a draft to (what is on file). */
      applicableTemplates: applicableTemplates(facts),
      /** Why the "still waiting" texts are missing from that list. */
      templatesHeldReason: facts.decisionWaiting
        ? facts.officeRejected
          ? REJECTED_HELD
          : WAITING_HELD
        : facts.interim === 'unclear'
          ? UNSETTLED_HELD
          : null,
      case: {
        claimId: row.id,
        claimant: claimantName(row),
        stage: stageFor({
          submissionDate: row.submissionDate,
          decisionReceivedAt: isoFromDate(row.decisionReceivedAt),
          fundsReceivedAt: isoFromDate(row.fundsReceivedAt),
        }),
        pensionOffice: row.pensionOffice || row.drvOffice || null,
        submissionDate: row.submissionDate,
        handoffDate: isoFromDate(
          row.lawFirmReleasedAt ?? row.lawFirmAssignedAt
        ),
        communicationOwner: this.owner(row),
        communicationOwnerEmail: row.communicationOwnerEmail,
        reviewerName: row.reviewerName,
        reviewerRole: row.reviewerRole,
        caseManagerSignature: row.caseManagerSignature,
        nextClientUpdateDue:
          updatesOff(row) || heldAtFirm(row) || heldByWithdrawal(row)
            ? null
            : row.nextClientUpdateDue,
        /** The next update follows when the case resumes. */
        heldAtFirm:
          !updatesOff(row) && !row.clientUpdateStoppedAt && heldAtFirm(row),
        /** On hold until the contract withdrawal is decided. */
        withdrawalHeld: heldByWithdrawal(row),
        /** Came during the withdrawal; the draft follows once it is decided. */
        newsWaiting: heldByWithdrawal(row)
          ? (await waitingNews(claimId)).map(({ contact }) => ({
              date: contact.contactDate,
              outcome: contact.outcome,
            }))
          : [],
        openPromise: openPromiseOf(row),
        lastClientUpdateSent: row.lastClientUpdateSent,
        nextOfficeAction: visibleOfficeAction(row),
        decisionReceivedAt: row.decisionReceivedAt,
        fundsReceivedAt: row.fundsReceivedAt,
        fundsBeforeDecision: row.fundsBeforeDecision,
        sequenceStoppedAt: row.clientUpdateStoppedAt,
        sequenceStopReason: row.clientUpdateStopReason,
        fortnightly: row.submissionDate
          ? isFortnightlyPhase(row.submissionDate, today)
          : false,
        milestones: row.submissionDate ? milestones(row.submissionDate) : null,
      },
      warnings,
      latestContact: contacts[0] ?? null,
      /** The one logged last: a confirmation names it (`seenContact`). */
      newestContact:
        contacts.reduce<(typeof contacts)[number] | null>(
          (a, k) =>
            k.type === 'unsuccessful_attempt' ||
            (a && (a.createdAt ?? 0) >= (k.createdAt ?? 0))
              ? a
              : k,
          null
        )?.id ?? null,
      contacts,
      tasks: tasks.map((t) => ({
        ...t,
        version: draftVersion(t),
        /** The texts the engine replaced, the latest first. */
        history: historyOf(t.variables).reverse(),
        /** Staff changed the text; another template would replace it. */
        edited:
          t.status === 'open' &&
          t.kind === 'client_update_draft' &&
          this.draftEdited(t),
        /** From six months: the fields the update cannot go without. */
        nextStep:
          t.status === 'open' &&
          t.kind === 'client_update_draft' &&
          needsNextStep(t.templateKey, facts)
            ? {
                ...storedStep(t.variables),
                /** The day the text has to name; null: none is planned. */
                planned:
                  actionAhead(visibleOfficeAction(row), facts.today)?.date ??
                  null,
              }
            : null,
      })),
      letters: letters.map((l) => ({
        ...l.letter,
        fileName: l.document.fileName,
        fileType: l.document.fileType,
        fileSize: l.document.fileSize,
        s3Key: l.document.s3Key,
      })),
      taskDocuments: taskDocs.map((d) => ({
        ...d.doc,
        fileName: d.document.fileName,
        fileType: d.document.fileType,
        fileSize: d.document.fileSize,
        s3Key: d.document.s3Key,
      })),
      templates: Object.values(TEMPLATES).map((t) => ({
        key: t.key,
        title: t.title,
        note: t.note,
        subject: t.subject,
        variables: templateVariables(t.key),
      })),
    };
  }

  // ---------------- client account ----------------

  /**
   * The client's case, of their claims that are not drafts:
   * 1. DRV refunds before other case types (as PayoutFlowService.claimForUser);
   * 2. open claims before closed ones (`isClosedCase`);
   * 3. of open claims, one with something for the client to do first, so a
   *    task on an older claim (e.g. own + spouse) is not hidden. A task on a
   *    closed claim is a leftover and does not count;
   * 4. the newest.
   *
   * Never a CompanyPension claim next to a submitted pension refund, also
   * not a named one (service-scope.ts).
   *
   * An account with an invited payout customer's case shows the case the
   * client asked for (`claimId`, or the one of an open `requestId`; anything
   * else is ignored), else the one the payout screens show while its payout
   * is open.
   */
  static async findCaseForUser(
    userId: string,
    claimId: string | null = null,
    requestId: string | null = null
  ): Promise<ClaimCaseRow | null> {
    const rows = await this.visibleCases(userId);
    if (rows.some((r) => r.payoutOnly)) {
      const [first] = await this.payoutCases(rows);
      const requests = requestId
        ? [...(await activeRequestsOf(rows.map((r) => r.id))).values()].flat()
        : [];
      const wanted =
        requests.find((q) => q.id === requestId)?.claimId ?? claimId;
      const id = rows.some((r) => r.id === wanted)
        ? wanted
        : first?.release.status === 'open'
          ? first.claim.id
          : null;
      const chosen = rows.find((r) => r.id === id);
      if (chosen) return chosen;
    }
    const asked =
      rows.length > 1
        ? await activeRequestsOf(rows.map((r) => r.id))
        : new Map();
    const rank = (r: ClaimCaseRow) =>
      (isClientUpdateCase(r) ? 0 : 3) +
      (isClosedCase(r) ? 2 : asked.has(r.id) ? 0 : 1);
    // The sort is stable: the newest stays first within a rank.
    return rows.sort((a, b) => rank(a) - rank(b))[0] ?? null;
  }

  /** Newest first; no drafts and no payout nobody was invited to yet. */
  private static async visibleCases(userId: string): Promise<ClaimCaseRow[]> {
    return gprAccountCases(await this.submittedCases(userId));
  }

  /** The same, of both services. */
  private static async submittedCases(userId: string): Promise<ClaimCaseRow[]> {
    const rows: ClaimCaseRow[] = await db
      .select(caseWithWithdrawal)
      .from(claimCase)
      .where(
        and(
          eq(claimCase.userId, userId),
          sql`${claimCase.status} <> 'draft'`,
          onlyViewedClaim(claimCase.id)
        )
      )
      .orderBy(desc(claimCase.updatedAt));
    const hidden = await uninvitedCases(rows);
    return rows.filter((r) => !hidden.has(r.id));
  }

  private static async payoutCases(rows: ClaimCaseRow[]) {
    const claims = await db
      .select()
      .from(claimsTable)
      .where(
        inArray(
          claimsTable.id,
          rows.map((r) => r.id)
        )
      );
    return (await payoutCasesOf(claims)) ?? [];
  }

  /**
   * Every case of an account that holds a payout customer's, each with its
   * own state, to change between them. Empty for all other accounts.
   */
  private static async accountCases(userId: string): Promise<AccountCaseRef[]> {
    const rows = (await this.visibleCases(userId)).filter(isClientUpdateCase);
    if (rows.length < 2 || !rows.some((r) => r.payoutOnly)) return [];
    const ids = rows.map((r) => r.id);
    const statuses = await this.accountStatuses(ids);
    const asked = await activeRequestsOf(ids);
    const payouts = await this.payoutCases(rows);
    return rows.map((r) => ({
      claimId: r.id,
      name: claimantName(r),
      status: statuses.get(r.id) ?? 'preparing',
      receivedOn:
        payouts.find((p) => p.claim.id === r.id)?.release.valueDate ?? null,
      /** Staff asked the client for something on this case. */
      asked: (asked.get(r.id) ?? []).some((q) => q.state === 'open'),
    }));
  }

  /**
   * Payout spec v1.5 (GPR escrow): the decision and the funds stay internal
   * until the decision is matched to the funds; the account shows neither
   * (stage, activity, decision PDF) before that.
   */
  private static async payoutVisible(claimId: string): Promise<boolean> {
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    if (!claim || !readinessGated(claim) || isDirectDrvRefund(claim))
      return true;
    const [matched] = await db
      .select({ id: payoutReleases.id })
      .from(payoutReleases)
      .where(
        and(
          eq(payoutReleases.claimId, claimId),
          isNotNull(payoutReleases.matchedAt)
        )
      )
      .limit(1);
    return !!matched;
  }

  private static accountStage(row: ClaimCaseRow, payoutVisible: boolean) {
    return stageFor({
      submissionDate: row.submissionDate,
      decisionReceivedAt: payoutVisible
        ? isoFromDate(row.decisionReceivedAt)
        : null,
      fundsReceivedAt: payoutVisible ? isoFromDate(row.fundsReceivedAt) : null,
    });
  }

  /**
   * Stage, or how a rejected claim ended. A decision the client can see
   * comes before the ending. One that is still internal is not hinted at,
   * nor is the ending called ours: the pension office may have refused.
   */
  private static accountStatus(
    row: ClaimCaseRow,
    payoutVisible: boolean,
    ending: ClaimEnding | undefined
  ): AccountStatus {
    const stage = this.accountStage(row, payoutVisible);
    if (!ending || stage === 'decision' || stage === 'payout') return stage;
    return ending === 'closed' && row.decisionReceivedAt ? 'ended' : ending;
  }

  /**
   * The state `/account` shows, per claim, for the client's claim list and
   * claim page. DRV refunds only; a claim not in the result has none.
   */
  static async accountStatuses(
    claimIds: string[]
  ): Promise<Map<string, AccountStatus>> {
    const out = new Map<string, AccountStatus>();
    if (!claimIds.length) return out;
    const rows: ClaimCaseRow[] = await db
      .select()
      .from(claimCase)
      .where(inArray(claimCase.id, claimIds));
    const endings = await claimEndings(rows);
    for (const row of rows) {
      if (!isClientUpdateCase(row) || (row.status ?? 'draft') === 'draft')
        continue;
      out.set(
        row.id,
        this.accountStatus(
          row,
          await this.payoutVisible(row.id),
          endings.get(row.id)
        )
      );
    }
    return out;
  }

  static async getAccountCase(
    userId: string,
    claimId: string | null = null,
    requestId: string | null = null
  ): Promise<AccountPanel | null> {
    const row = await this.findCaseForUser(userId, claimId, requestId);
    if (!row) return null;
    const payoutVisible = await this.payoutVisible(row.id);
    const stage = this.accountStage(row, payoutVisible);
    const office = row.pensionOffice || row.drvOffice || 'the pension office';
    const fill = (s: string, v: Record<string, string>) =>
      s.replace(/\{\{(\w+)\}\}/g, (_m, k) => v[k] ?? '');

    const [sent, letters, taskDocs, claimDocs] = await Promise.all([
      db
        .select()
        .from(clientUpdateTasks)
        .where(
          and(
            eq(clientUpdateTasks.claimId, row.id),
            eq(clientUpdateTasks.status, 'sent')
          )
        )
        .orderBy(desc(clientUpdateTasks.sentAt)),
      db
        .select({ letter: clientLetters, document: documents })
        .from(clientLetters)
        .innerJoin(documents, eq(documents.id, clientLetters.documentId))
        .where(eq(clientLetters.claimId, row.id)),
      db
        .select({ doc: clientTaskDocumentColumns, document: documents })
        .from(clientTaskDocuments)
        .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
        .where(eq(clientTaskDocuments.claimId, row.id)),
      db
        .select({ cd: claimDocuments, document: documents })
        .from(claimDocuments)
        .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
        .where(eq(claimDocuments.claimId, row.id)),
    ]);

    // The signature drawn in the claim (its own table, not a document).
    const signed = await db
      .select({
        id: signatures.id,
        s3Key: signatures.s3Key,
        signatureData: signatures.signatureData,
        createdAt: signatures.createdAt,
      })
      .from(claimsTable)
      .innerJoin(signatures, eq(signatures.id, claimsTable.signatureId))
      .where(and(eq(claimsTable.id, row.id), eq(signatures.userId, userId)));

    // Only submissions since this entry exists carry the mark.
    const submissions = await db
      .select({ at: claimWorkflowStates.createdAt })
      .from(claimWorkflowStates)
      .where(
        and(
          eq(claimWorkflowStates.claimId, row.id),
          eq(claimWorkflowStates.state, 'submitted'),
          sql`${claimWorkflowStates.metadata}->>'clientActivity' = ${CLIENT_SUBMISSION_MARK}`
        )
      );

    const ending = (await claimEndings([row])).get(row.id);
    const status = this.accountStatus(row, payoutVisible, ending);
    const stopped = status === 'stopped';
    const closed = status === 'closed' || status === 'ended';
    const tasks = await accountRequests(row);
    const task = tasks[0] ?? null;
    // A decision or payment that is still internal is not hinted at. Once
    // the client knows, a step that ended with it is gone here too.
    const later = await laterFiling(row.id);
    const knows = await newsTold(row, sinceRecorded(sent, later), later);
    const action = heldByWithdrawal(row)
      ? null
      : visibleOfficeAction({
          ...row,
          decisionReceivedAt: knows.includes('decision')
            ? row.decisionReceivedAt
            : null,
          fundsReceivedAt: knows.includes('funds') ? row.fundsReceivedAt : null,
        });
    // What the client was last told; contact notes stay with the team.
    const latestUpdate = sent.find((t) => t.sentSubject && t.sentAt) ?? null;

    const activity: AccountPanel['activity'] = [];
    if (row.submissionDate) {
      activity.push({
        date: row.submissionDate,
        kind: 'submitted',
        text: `Your application was sent to ${office}.`,
      });
    }
    // Filed again: the earlier ones stay in the history.
    for (const f of (await filingsOf(row.id)).slice(0, -1))
      activity.push({
        date: f.filedOn,
        kind: 'submitted',
        text: 'Your application was sent to the pension office.',
      });
    for (const t of sent) {
      if (t.sentAt)
        activity.push({
          date: toIsoDate(t.sentAt),
          kind: 'update_sent',
          text: t.sentSubject ?? 'Update sent',
        });
    }
    for (const l of letters) {
      activity.push({
        date:
          isoFromDate(l.letter.receivedDate) ??
          toIsoDate(l.letter.createdAt ?? new Date()),
        kind: 'letter_uploaded',
        text: `You uploaded a letter: ${l.document.fileName}`,
      });
    }
    for (const d of taskDocs) {
      activity.push({
        date: toIsoDate(d.doc.createdAt ?? new Date()),
        kind: 'documents_uploaded',
        text: `You uploaded ${d.document.fileName}`,
      });
    }
    if (row.decisionReceivedAt && payoutVisible)
      activity.push({
        date: toIsoDate(row.decisionReceivedAt),
        kind: 'decision',
        text: 'The decision arrived.',
      });
    if (row.fundsReceivedAt && payoutVisible)
      activity.push({
        date: toIsoDate(row.fundsReceivedAt),
        kind: 'funds',
        text: 'Your refund reached the client escrow account.',
      });
    // Last: the sort is stable, so on one day it stays below what followed.
    for (const s of submissions)
      if (s.at)
        activity.push({
          date: toIsoDate(s.at),
          kind: 'client_submitted',
          text: 'You submitted your application.',
        });
    activity.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

    const withUrl = async (s3Key: string) =>
      getPresignedUrl(s3Key, 900).catch(() => null);
    const documentsOut: AccountPanel['documents'] = [];
    const published = await accountFileTitles(row.id);
    for (const d of claimDocs) {
      if (d.cd.documentRole === ACCOUNT_FILE_ROLE) {
        documentsOut.push(await accountFileEntry(row, d, published));
        continue;
      }
      if (!payoutVisible && d.cd.documentRole === 'drv_refund_decision')
        continue;
      documentsOut.push({
        id: d.document.id,
        fileName: d.document.fileName,
        fileType: d.document.fileType,
        fileSize: d.document.fileSize,
        kind: 'claim',
        role: d.cd.documentRole,
        createdAt: d.document.createdAt,
        url: await withUrl(d.document.s3Key),
      });
    }
    // Tester run 21 Dec 2026, 7.2: the signature was missing from the list.
    for (const sig of signed)
      if (sig.s3Key)
        documentsOut.push({
          id: sig.id,
          fileName: 'signature.png',
          fileType: 'image/png',
          // Decoded size of the base64 PNG.
          fileSize: Math.floor(
            (sig.signatureData.replace(/^data:[^,]*,/, '').length * 3) / 4
          ),
          kind: 'claim',
          role: 'signature',
          createdAt: sig.createdAt,
          url: await withUrl(sig.s3Key),
        });
    for (const l of letters)
      documentsOut.push({
        id: l.document.id,
        fileName: l.document.fileName,
        fileType: l.document.fileType,
        fileSize: l.document.fileSize,
        kind: 'letter',
        role: 'letter',
        createdAt: l.document.createdAt,
        url: await withUrl(l.document.s3Key),
      });
    // An accepted replacement is already listed under its own role.
    const listed = new Set(documentsOut.map((d) => d.id));
    for (const d of taskDocs.filter((t) => !listed.has(t.document.id)))
      documentsOut.push({
        id: d.document.id,
        fileName: d.document.fileName,
        fileType: d.document.fileType,
        fileSize: d.document.fileSize,
        kind: 'task',
        role: 'task_document',
        createdAt: d.document.createdAt,
        url: await withUrl(d.document.s3Key),
      });

    // A rejection, once its explanation was sent; a refund decision the
    // client can see comes first.
    const rejections = await publishedRejections(row.id);
    const wrong = await sentInError(row.id);
    for (const { document: d } of rejections)
      if (d && !documentsOut.some((o) => o.id === d.id))
        documentsOut.push({
          id: d.id,
          fileName: d.fileName,
          fileType: d.fileType,
          fileSize: d.fileSize,
          kind: 'letter',
          role: 'drv_rejection',
          createdAt: d.createdAt,
          url: await withUrl(d.s3Key),
        });
    const told =
      stage === 'decision' || stage === 'payout'
        ? undefined
        : rejections.find((r) => !r.filedAgain);

    const identity: IdentityStepView =
      stage === 'preparing' && !stopped && !closed
        ? await identityStepView(row)
        : { identityStep: false, identityPhase: null, identityWaiting: null };
    const identityOpen = identity.identityStep;
    // A date that passed without an update is staff's to settle (it stays on
    // the case as overdue); the client is not shown it. Nor a date that is
    // only planned: no e-mail with it has gone out, unless the client saw it
    // already before this rule came. Nor while the case is held at the law
    // firm: a new date follows when that ends (next-update-task.ts).
    // What a recorded rejection changes shows once the client was told.
    const internal =
      row.clientUpdateStopReason === OFFICE_REJECTION_STOP &&
      (await rejectionIsInternal(row.id));
    const nextUpdateDate =
      (row.clientUpdateStoppedAt && !internal) ||
      updatesOff(row) ||
      heldAtFirm(row) ||
      heldByWithdrawal(row) ||
      (row.nextClientUpdateDue ?? '') < todayBerlin() ||
      !(
        (await this.promiseWasSent(db, row)) ||
        (await shownBeforeRule(row.id, row.nextClientUpdateDue))
      )
        ? null
        : row.nextClientUpdateDue;
    return {
      claimId: row.id,
      cases: await this.accountCases(userId),
      companyPayout: isClientUpdateCase(row)
        ? await companyPayoutOf(await this.submittedCases(userId))
        : null,
      stage,
      stopped,
      closed,
      closedByUs: status === 'closed',
      updatesEnded: isClosedCase(row),
      // Where a submitted application stands before the firm posts it.
      preparingNote:
        stage === 'preparing' && !stopped && !closed
          ? preparingNoteFor(row, formatLongDate, undefined, identityOpen, {
              waiting: identity.identityWaiting,
              review: identity.identityPhase === 'review',
              noConfirmMail:
                row.reviewStatus === 'approved' &&
                (await hasIdentityWindow(row.id)),
              // As `replacement` in apps/gpr/lib/account-api.ts.
              replacement: tasks.some(
                (t) =>
                  t.source === 'review' &&
                  !!t.documentRole &&
                  (t.accepts === 'files' || t.accepts === 'both') &&
                  !t.documentsReceivedAt
              ),
            })
          : null,
      ...identity,
      heading: ACCOUNT_COPY.heading,
      intro: row.submissionDate
        ? fill(ACCOUNT_COPY.intro, {
            pensionOffice: office,
            submissionDate: formatLongDate(row.submissionDate),
          })
        : null,
      submissionDate: row.submissionDate,
      pensionOffice: row.pensionOffice || row.drvOffice || null,
      nextUpdate: {
        heading: ACCOUNT_COPY.nextUpdate.heading,
        text: nextUpdateDate
          ? fill(ACCOUNT_COPY.nextUpdate.text, {
              date: formatLongDate(nextUpdateDate),
            })
          : null,
        date: nextUpdateDate,
      },
      anythingToDo: {
        heading: ACCOUNT_COPY.anythingToDo.heading,
        task,
        tasks,
        // Never "nothing" while anything is open; those come first. What
        // staff are checking is no task for the client.
        text:
          task && !task.documentsReceivedAt
            ? (task.reopenReason ?? task.text)
            : identityOpen
              ? IDENTITY_STEP_NOTE
              : identity.identityWaiting
                ? waitingNote(
                    identity.identityWaiting.contactOn,
                    identity.identityWaiting.emailed
                  )
                : identity.identityPhase === 'review'
                  ? REVIEW_NOTE
                  : ACCOUNT_COPY.anythingToDo.nothing,
      },
      whatWeAreDoingNext: {
        heading: ACCOUNT_COPY.whatWeAreDoingNext.heading,
        text:
          action && action.status !== 'done' && !row.clientUpdateStoppedAt
            ? fill(ACCOUNT_COPY.whatWeAreDoingNext.text, {
                specificNextAction: action.label,
                date: formatLongDate(action.dueDate),
              })
            : null,
        action:
          action && action.status !== 'done' && !row.clientUpdateStoppedAt
            ? { label: action.label, date: action.dueDate }
            : null,
      },
      latest: {
        heading: ACCOUNT_COPY.latest.heading,
        text: latestUpdate
          ? fill(ACCOUNT_COPY.latest.text, {
              date: formatLongDate(toIsoDate(latestUpdate.sentAt!)),
              summary: latestUpdate.sentSubject!,
            })
          : null,
        date: latestUpdate ? toIsoDate(latestUpdate.sentAt!) : null,
        summary: latestUpdate?.sentSubject ?? null,
      },
      howLong: ACCOUNT_COPY.howLong,
      howWeKeepYouUpdated: ACCOUNT_COPY.howWeKeepYouUpdated,
      receivedALetter: ACCOUNT_COPY.receivedALetter,
      questions: ACCOUNT_COPY.questions,
      activity,
      updates: sent.map((t) => ({
        id: t.id,
        date: toIsoDate(t.sentAt ?? new Date()),
        subject: t.sentSubject ?? '',
        body: t.sentBody ?? '',
        template: t.templateKey,
        sentInErrorOn: wrong.get(t.id) ?? null,
      })),
      documents: documentsOut,
      rejection: told
        ? {
            status: told.status,
            label: told.label,
            heading: told.heading,
            paragraphs: told.paragraphs,
            // A day that passed is staff's to settle, as above.
            promisedDate:
              heldAtFirm(row) ||
              heldByWithdrawal(row) ||
              (told.promisedDate ?? '') < todayBerlin()
                ? null
                : told.promisedDate,
            documentUrl:
              documentsOut.find((d) => d.id === told.document?.id)?.url ?? null,
          }
        : null,
    };
  }

  static validateUpload(file: File): string | null {
    if (file.size > 10 * 1024 * 1024) return 'File size exceeds 10MB limit';
    if (
      !['application/pdf', 'image/jpeg', 'image/png', 'image/jpg'].includes(
        file.type
      )
    )
      return 'Invalid file type. Allowed: PDF, JPG, PNG';
    return null;
  }

  /** A letter the client received directly from the pension office. */
  static async uploadLetter(
    userId: string,
    file: File,
    meta: {
      receivedDate?: IsoDate | null;
      note?: string | null;
      claimId?: string | null;
    }
  ): Promise<{ letterId: string; documentId: string }> {
    const row = await this.findCaseForUser(userId, meta.claimId);
    if (!row) throw new Error('No application found');
    const invalid = this.validateUpload(file);
    if (invalid) throw new Error(invalid);
    const ext = file.name.split('.').pop() || 'bin';
    const s3Key = `claims/${row.id}/letters/${randomUUID()}.${ext}`;
    const bytes = Buffer.from(await file.arrayBuffer());
    await uploadFile(s3Key, bytes, file.type);
    const [doc] = await db
      .insert(documents)
      .values({
        userId,
        fileName: file.name,
        fileType: file.type,
        fileSize: file.size,
        s3Key,
        documentType: 'office_letter',
        status: 'completed',
      })
      .returning();
    const [letter] = await db
      .insert(clientLetters)
      .values({
        claimId: row.id,
        documentId: doc.id,
        uploadedBy: userId,
        receivedDate: meta.receivedDate ?? null,
        note: meta.note ?? null,
      })
      .returning();
    await db
      .update(claimCase)
      .set({ lastCustomerActivityAt: new Date() })
      .where(eq(claimCase.id, row.id));
    await sendOpsLawFirmActivityEmail({
      brand: 'gpr',
      subject: `Client uploaded a letter: ${claimantName(row)}`,
      summary: `${claimantName(row)} uploaded a letter received directly from the pension office.`,
      detailLines: [
        `File: ${file.name}.`,
        meta.receivedDate ? `Received on ${meta.receivedDate}.` : '',
        meta.note ? `Note: ${meta.note}` : '',
        'Check it and handle any deadline.',
      ].filter(Boolean),
      claimUrl: adminCaseUrl(row.id),
    }).catch(() => false);
    await this.audit(
      { id: userId, email: '' },
      'client_letter_uploaded',
      row.id,
      { letterId: letter.id, documentId: doc.id }
    );
    const { letterArrived } = await import('../drv-letters/intake');
    await letterArrived({
      channel: 'client_letter',
      claimId: row.id,
      documentId: doc.id,
      uploadedBy: userId,
      file: { name: file.name, type: file.type, size: file.size, s3Key },
      bytes,
      receivedDate: meta.receivedDate,
      note: meta.note,
      source: { type: 'client_letter', id: letter.id },
    });
    return { letterId: letter.id, documentId: doc.id };
  }

  /** Documents for one open request (services/client-requests). */
  static async uploadTaskDocument(
    userId: string,
    customerTaskId: string,
    file: File
  ): Promise<{ documentId: string; taskId: string }> {
    const invalid = this.validateUpload(file);
    if (invalid) throw new Error(invalid);
    return uploadForRequest(userId, customerTaskId, file);
  }
}
