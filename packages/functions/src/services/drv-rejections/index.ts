/**
 * Rejections by the pension office (launch handover v1.2 ch. 06): a manager
 * records the decision with its reason, the next step and who does it, or
 * says that a letter is no rejection; enters the verified objection
 * deadline; and decides on that deadline. Internal: the client learns of it
 * only through the message a case manager sends (./messages.ts), nothing
 * here writes to the law firm, and no payout record is made.
 *
 * The objection deadline is never calculated. Its alarms (./tasks.ts) end
 * only with "No objection required", "Objection submitted" or "not a
 * rejection", whatever happens to the claim.
 */

import {
  countsOfLetter,
  markReviewed,
  reviewUndone,
  settleOptional,
} from '../letter-actions/state';
import { randomUUID } from 'crypto';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { deleteFile, getPresignedUrl, uploadFile } from '../../utils/s3';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import type { ClientRequestRow } from '../../drizzle/schema/client-requests';
import {
  drvRejectionEvents,
  drvRejectionMessages,
  drvRejections,
  type DrvRejectionMessageRow,
  type DrvRejectionRow,
  type RejectionMessageStatus,
  type RejectionState,
} from '../../drizzle/schema/drv-rejections';
import {
  lawFirmLetters,
  type LetterChannel,
} from '../../drizzle/schema/law-firm-letters';
import { payoutDecisions, UPLOAD_REJECTED } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { auditLogs, documents, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import {
  ACTIONS_OF,
  NEXT_ACTION_LABELS,
  REASON_LABELS,
  deadlineAlert,
  type DeadlineAlert,
  type Disposition,
  type NextAction,
  type RejectionReason,
} from '../../utils/rejections';
import {
  can,
  forbiddenMessage,
  type Capability,
} from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { activeRequestsOf } from '../client-requests/store';
import { ClientUpdatesService } from '../client-updates';
import { claimCase } from '../client-updates/case-columns';
import { receivedOn } from '../drv-letters/filing';
import { clientLetterReviewed } from '../law-firm-letters';
import { answeredRejections, laterFiling } from '../filings';
import { PayoutFlowService } from '../payout-flow';
import {
  isIsoDate,
  todayBerlin,
  verifiedDatesProblem,
  type IsoDate,
} from '../payout-flow/deadlines';
import { objectionChanged } from '../objections/changes';
import { endedObjections, refilingProblem } from '../objections/state';
import { withdrawnOn } from '../objections/withdrawn';
import { StaffRolesService } from '../staff-roles';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { StaffTaskSources } from '../staff-tasks/sources';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  lockTask,
  setReopened,
  updateFacts,
} from '../staff-tasks/store';
import { syncHeldMessages } from './held-message';
import { hasRecordedRejection } from './lookup';
import { isFiledLate, syncLateObjection } from './late-objection';
import {
  claimOfLetter,
  lockRejection,
  logEvent,
  syncRejectionTasks,
} from './tasks';
import {
  CLIENT_STATUSES,
  MESSAGE_TEXTS,
  kindFits,
  messageKind,
  type MessageKind,
} from './texts';

const URL_TTL_SECONDS = 900;
/** A send that takes longer than this was interrupted. */
export const STUCK_AFTER_MS = 2 * 60_000;

export const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
export const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);
const notFound = () => new StaffTaskError('Rejection not found', 404);

export function mustBeAble(actor: TaskViewer, capability: Capability): void {
  if (!can(actor.role, capability))
    throw new StaffTaskError(
      forbiddenMessage(capability),
      403,
      'role_forbidden'
    );
}

type LetterRow = typeof lawFirmLetters.$inferSelect;
type ClaimRow = typeof claimsTable.$inferSelect;

export interface RecordInput {
  /** The version the page showed; null: nothing was recorded or flagged. */
  version: number | null;
  decisionDate: IsoDate;
  officeReference: string | null;
  filedOn: IsoDate;
  filingReference: string | null;
  reason: RejectionReason;
  reasonNote: string | null;
  nextAction: NextAction;
  nextActionNote: string | null;
  ownerId: string;
  nextDate: IsoDate;
  resubmitFrom: IsoDate | null;
  neededFromClient: string | null;
  /** Next action "explain and close": the person approves the closing. */
  approveClosing: boolean;
}

export type DispositionInput = {
  version: number;
} & (
  | { disposition: 'under_review'; reason: string | null }
  | { disposition: 'no_objection'; reason: string }
  | {
      disposition: 'objection_submitted';
      reason: string | null;
      /** The day the law firm really filed it. */
      filedOn: IsoDate;
      /** The proof: a letter on this claim, or a new file. */
      evidenceLetterId: string | null;
      file: File | null;
    }
);

export interface RejectionView {
  id: string;
  version: number;
  state: RejectionState;
  claimId: string | null;
  letter: {
    id: string;
    fileName: string;
    receivedOn: IsoDate;
    channel: LetterChannel;
  } | null;
  decisionDate: IsoDate | null;
  officeReference: string | null;
  filedOn: IsoDate | null;
  filingReference: string | null;
  reason: RejectionReason | null;
  reasonNote: string | null;
  nextAction: NextAction | null;
  nextActionNote: string | null;
  owner: TaskPerson | null;
  nextDate: IsoDate | null;
  resubmitFrom: IsoDate | null;
  neededFromClient: string | null;
  closingApproved: boolean;
  recordedBy: TaskPerson | null;
  recordedAt: string | null;
  dismissedReason: string | null;
  /** The recorded rejection this letter is another copy of. */
  duplicateOf: string | null;
  deadline: {
    alert: DeadlineAlert;
    notificationDate: IsoDate | null;
    objectionDeadline: IsoDate | null;
    verifiedBy: TaskPerson | null;
    verifiedAt: string | null;
  };
  disposition: {
    value: Disposition;
    reason: string | null;
    by: TaskPerson | null;
    at: string | null;
    filedOn: IsoDate | null;
    /** After the verified deadline. */
    late: boolean;
    evidenceUrl: string | null;
  } | null;
  events: { action: string; by: TaskPerson | null; at: string }[];
  /** The explanation for the client: the open draft and what was sent. */
  message: {
    /** The kind that fits the record now. */
    fits: string;
    /** This kind promises news by a day. */
    promise: boolean;
    /** The client's address, shown before sending. */
    to: string | null;
    /** What the client still has to do; the text has to name it. */
    openRequests: OpenRequest[];
    draft: MessageView | null;
    sent: MessageView[];
  } | null;
}

export interface OpenRequest {
  /** The request in this round; a new round has to be read again. */
  key: string;
  text: string;
  dueDate: IsoDate | null;
}

export const openRequestsOf = (requests: ClientRequestRow[]): OpenRequest[] =>
  requests
    .filter((r) => r.state === 'open')
    .map((r) => ({
      key: `${r.id}:${r.round}`,
      text: r.reopenReason ?? r.text,
      dueDate: r.dueDate,
    }));

export interface MessageView {
  id: string;
  version: number;
  label: string;
  /** What the client's account shows as the status. */
  clientStatus: string;
  status: RejectionMessageStatus;
  /** `sending` for too long: a person has to say whether it went out. */
  interrupted: boolean;
  /** The record changed since: read the text and save it again. */
  outdated: boolean;
  /** Another kind fits now: write it again. */
  otherKind: boolean;
  closesClaim: boolean;
  subject: string;
  body: string;
  accountHeading: string;
  accountBody: string;
  promisedDate: IsoDate | null;
  lastError: string | null;
  sentTo: string | null;
  sentAt: string | null;
  sentBy: TaskPerson | null;
}

export interface Permissions {
  /** Record, dismiss, enter the deadline, decide on it. */
  decide: boolean;
  /** Write and send the explanation. */
  send: boolean;
}

const permissions = (viewer: TaskViewer): Permissions => ({
  decide: can(viewer.role, 'rejections.decide'),
  send: can(viewer.role, 'customer.contact'),
});

export interface ClaimRejections {
  claimId: string;
  rejections: RejectionView[];
  /** Letters on the claim a rejection can be recorded from. */
  letters: { id: string; fileName: string; receivedOn: IsoDate }[];
  /** Suggested for the prior filing; the person confirms them. */
  filing: { filedOn: IsoDate | null; reference: string | null };
  /** Who can be the owner of the next step. */
  owners: TaskPerson[];
  allowed: Permissions;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
const text = (v: string | null | undefined) => v?.trim() || null;

async function gprClaim(claimId: string): Promise<ClaimRow> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw invalid('Rejections are recorded on GPR claims only', 'not_gpr');
  return claim;
}

async function loadLetter(letterId: string): Promise<LetterRow> {
  const [letter] = await db
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, letterId))
    .limit(1);
  if (!letter) throw new StaffTaskError('Letter not found', 404);
  return letter;
}

/** The application a new rejection is about: the last one posted. */
const filingFacts = async (c: ClaimRow) => {
  const later = await laterFiling(c.id);
  if (later)
    return {
      filedOn: later.filedOn,
      reference: later.reference ?? c.lawFirmRef,
    };
  const at = c.lawFirmSubmittedAt ?? c.submissionDispatchedAt;
  return { filedOn: at ? todayBerlin(at) : null, reference: c.lawFirmRef };
};

/** Published as a refund decision, or on its way there: no rejection. */
async function refuseRefundDecision(tx: any, letter: LetterRow) {
  if (!letter.documentId) return;
  const [decision] = await tx
    .select({
      id: payoutDecisions.id,
      publishedAt: payoutDecisions.publishedAt,
    })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.documentId, letter.documentId),
        ne(payoutDecisions.source, UPLOAD_REJECTED),
        // The client's own copy is retired when the rejection is recorded.
        letter.sourceType === 'payout_decision'
          ? sql`${payoutDecisions.publishedAt} is not null`
          : undefined
      )
    )
    .limit(1);
  if (!decision) return;
  throw conflict(
    decision.publishedAt
      ? 'This letter was published to the client as a refund decision, so it cannot be recorded as a rejection.'
      : 'This letter is recorded as a refund decision. Reject it under Payout on the claim first.',
    'is_refund_decision'
  );
}

function checked(input: RecordInput, today: IsoDate): RecordInput {
  const { reason, nextAction } = input;
  const day = (value: IsoDate | null, label: string) => {
    if (!value || !isIsoDate(value)) throw invalid(`Enter ${label}`);
    return value;
  };
  if (day(input.decisionDate, 'the date of the decision') > today)
    throw invalid('The date of the decision cannot be in the future');
  if (day(input.filedOn, 'when the application was filed') > input.decisionDate)
    throw invalid('The application was filed before the decision');
  if (day(input.nextDate, 'the date of the next step') < today)
    throw invalid('The date of the next step cannot be in the past');
  if (!ACTIONS_OF[reason].includes(nextAction))
    throw invalid(
      `“${NEXT_ACTION_LABELS[nextAction]}” does not fit “${REASON_LABELS[reason]}”`
    );
  if (reason === 'other' && !text(input.reasonNote))
    throw invalid('Say what the pension office wrote');
  const resubmits = nextAction === 'schedule_resubmission';
  if (
    resubmits &&
    day(input.resubmitFrom, 'the checked date for the new application') <= today
  )
    throw invalid('The new application can only be sent on a later day');
  const closes = nextAction === 'explain_close';
  if (closes && !input.approveClosing)
    throw invalid(
      'Confirm that the claim is closed when the explanation is sent',
      'closing_not_approved'
    );
  return {
    ...input,
    officeReference: text(input.officeReference),
    filingReference: text(input.filingReference),
    reasonNote: text(input.reasonNote),
    nextActionNote: text(input.nextActionNote),
    resubmitFrom: resubmits ? input.resubmitFrom : null,
    neededFromClient:
      nextAction === 'request_evidence' ? text(input.neededFromClient) : null,
    approveClosing: closes,
  };
}

/** Of a decision that was withdrawn: nothing of it holds for a new record. */
const NO_DECISION = {
  notificationDate: null,
  objectionDeadline: null,
  deadlineVerifiedAt: null,
  deadlineVerifiedBy: null,
  disposition: null,
  dispositionReason: null,
  dispositionAt: null,
  dispositionBy: null,
  objectionFiledOn: null,
  objectionEvidenceId: null,
};

export const DUPLICATE_REASON = 'Duplicate of the recorded decision';
const COPY_REOPENED = 'The decision it is a copy of was taken back';

/** The letter needs no next step any more. */
async function letterHandled(
  tx: any,
  letter: LetterRow,
  actorId: string,
  handledNote: string
): Promise<void> {
  if (letter.nextStepStatus !== 'pending') return;
  // Its other actions go on; the letter closes with the last of them.
  const { required, total } = await countsOfLetter(tx, letter.id);
  if (total) await markReviewed(tx, letter.id, handledNote, actorId);
  if (required) return;
  if (total) await settleOptional(tx, letter.id, actorId);
  await tx
    .update(lawFirmLetters)
    .set({
      nextStepStatus: 'done',
      nextStepAction: 'mark_handled',
      handledBy: actorId,
      handledAt: new Date(),
      handledNote,
      updatedAt: new Date(),
    })
    .where(eq(lawFirmLetters.id, letter.id));
  await clientLetterReviewed(tx, letter, actorId);
}

/** The claim's own owner, or who told the client, or the next step's. */
async function correctionOwner(
  tx: any,
  row: DrvRejectionRow,
  sentBy: string | null
): Promise<string | null> {
  const [owner] = await tx
    .select({ id: users.id })
    .from(claimCase)
    .innerJoin(
      users,
      sql`lower(${users.email}) = lower(${claimCase.communicationOwnerEmail})`
    )
    .where(eq(claimCase.id, row.claimId!))
    .limit(1);
  for (const id of [owner?.id, sentBy, row.ownerId]) {
    const eligible = await eligibleOwner(tx, 'general', id);
    if (eligible) return eligible;
  }
  return null;
}

/**
 * The client read about a rejection that was none: the account drops it and
 * marks the message as sent in error, and a person tells them. No e-mail goes out here.
 */
async function withdrawMessages(
  tx: any,
  row: DrvRejectionRow,
  actorId: string
): Promise<boolean> {
  const sent: DrvRejectionMessageRow[] = await tx
    .update(drvRejectionMessages)
    .set({ status: 'withdrawn', updatedAt: new Date() })
    .where(
      and(
        eq(drvRejectionMessages.rejectionId, row.id),
        eq(drvRejectionMessages.status, 'sent')
      )
    )
    .returning();
  if (!sent.length) return false;
  const last = sent.reduce((a, b) => (a.sentAt! > b.sentAt! ? a : b));
  await insertTask(tx, {
    claimId: row.claimId,
    type: 'general',
    title: 'Tell the client the rejection entry was wrong',
    detail: [
      'The client was told that the pension office rejected the application. That entry was wrong and was taken back; their account shows that message as sent in error. No e-mail about this was sent: write to the client or call.',
      sent.some((m) => m.closesClaim)
        ? 'If the claim was closed with that message, a manager opens it again under Eligibility.'
        : null,
    ]
      .filter(Boolean)
      .join('\n'),
    priority: 'urgent',
    ownerId: await correctionOwner(tx, row, last.sentBy),
    dueDate: todayBerlin(),
    dedupeKey: `rejection_correction:${last.id}`,
    createdBy: actorId,
    rule: 'drv_rejection',
  });
  return true;
}

/**
 * The recorded decision was taken back, so nothing settles its copies any
 * more: each is an unrecorded decision again, with its own alarms.
 */
async function reopenCopies(
  tx: any,
  id: string,
  actorId: string
): Promise<DrvRejectionRow[]> {
  const copies: DrvRejectionRow[] = await tx
    .update(drvRejections)
    .set({
      state: 'possible',
      dismissedReason: null,
      duplicateOf: null,
      version: sql`${drvRejections.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(drvRejections.duplicateOf, id),
        eq(drvRejections.state, 'dismissed')
      )
    )
    .returning();
  for (const copy of copies) {
    await logEvent(tx, copy.id, 'copy_reopened', actorId, { duplicateOf: id });
    await syncRejectionTasks(tx, copy, { actorId, reason: COPY_REOPENED });
  }
  return copies;
}

export const nextStepKey = (id: string) => `rejection_next:${id}`;

/** The next step as a task of its owner; done by hand. */
async function syncNextStep(
  tx: any,
  row: DrvRejectionRow,
  actorId: string
): Promise<void> {
  const title = `DRV rejection: ${NEXT_ACTION_LABELS[row.nextAction!]}`;
  const detail = [
    `Reason: ${REASON_LABELS[row.reason!]}`,
    row.nextActionNote,
    row.resubmitFrom ? `New application from ${row.resubmitFrom}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  const created = await insertTask(tx, {
    claimId: row.claimId,
    type: 'general',
    title,
    detail,
    ownerId: row.ownerId,
    dueDate: row.nextDate!,
    dedupeKey: nextStepKey(row.id),
    createdBy: actorId,
    rule: 'drv_rejection',
  });
  if (created) return;
  const [found] = await tx
    .select({ id: staffTasks.id })
    .from(staffTasks)
    .where(eq(staffTasks.dedupeKey, nextStepKey(row.id)))
    .limit(1);
  const task = found ? await lockTask(tx, found.id) : null;
  if (!task) return;
  if (task.status !== 'open')
    await setReopened(tx, task, actorId, 'The rejection was recorded again', {
      dueDate: row.nextDate!,
      receivedAt: new Date(),
    });
  await updateFacts(tx, task, actorId, { claimId: row.claimId, title, detail });
  await tx
    .update(staffTasks)
    .set({
      ownerId: row.ownerId,
      dueDate: row.nextDate!,
      updatedAt: new Date(),
    })
    .where(eq(staffTasks.id, task.id));
}

function refuseStale(row: DrvRejectionRow | null, version: number | null) {
  if ((row?.version ?? null) !== version)
    throw conflict(
      'Somebody changed this in the meantime. Reload the page and check again.',
      'changed'
    );
}

async function save(
  tx: any,
  row: DrvRejectionRow,
  values: Partial<typeof drvRejections.$inferInsert>
): Promise<DrvRejectionRow> {
  const [saved] = await tx
    .update(drvRejections)
    .set({ ...values, version: row.version + 1, updatedAt: new Date() })
    .where(eq(drvRejections.id, row.id))
    .returning();
  return saved;
}

async function audit(
  tx: any,
  row: DrvRejectionRow,
  action: string,
  actor: TaskViewer,
  details: Record<string, unknown> = {}
): Promise<void> {
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action: `drv_rejection_${action}`,
    resource: row.claimId ? 'claim' : 'law_firm_letter',
    resourceId: row.claimId ?? row.letterId,
    details: { rejectionId: row.id, letterId: row.letterId, ...details },
  });
}

/** As the older services want their actor. */
export const staffActor = async ({ id }: TaskViewer) => ({
  id,
  email: (await people([id])).get(id)?.email ?? '',
});

/** After the commit: a problem is logged, the record stands. */
async function after(what: string, claimId: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    logger.error(`DRV rejection: ${what} failed`, {
      claimId,
      ...toErrorMeta(error),
    });
  }
}

function messageOf(
  r: DrvRejectionRow,
  messages: DrvRejectionMessageRow[],
  to: string | null,
  openRequests: OpenRequest[],
  person: (id: string | null) => TaskPerson | null,
  objectionEnded: boolean
): RejectionView['message'] {
  if (r.state !== 'recorded') return null;
  const fits = messageKind({
    reason: r.reason!,
    nextAction: r.nextAction!,
    disposition: objectionEnded ? null : r.disposition,
  });
  const view = (m: DrvRejectionMessageRow): MessageView => {
    const text = MESSAGE_TEXTS[m.kind as MessageKind];
    return {
      id: m.id,
      version: m.version,
      label: text.label,
      clientStatus: CLIENT_STATUSES[text.status],
      status: m.status,
      interrupted:
        m.status === 'sending' &&
        Date.now() - (m.sendingAt?.getTime() ?? 0) >= STUCK_AFTER_MS,
      outdated: m.rejectionVersion !== r.version,
      otherKind: !kindFits(m.kind, fits),
      closesClaim: m.closesClaim,
      subject: m.subject,
      body: m.body,
      accountHeading: m.accountHeading,
      accountBody: m.accountBody,
      promisedDate: m.promisedDate,
      lastError: m.lastError,
      sentTo: m.sentTo,
      sentAt: iso(m.sentAt),
      sentBy: person(m.sentBy),
    };
  };
  const draft = messages.find((m) => ['draft', 'sending'].includes(m.status));
  return {
    fits,
    promise: MESSAGE_TEXTS[fits].promise,
    to,
    openRequests,
    draft: draft ? view(draft) : null,
    sent: messages
      .filter((m) => ['sent', 'withdrawn'].includes(m.status))
      .map(view),
  };
}

async function hasMessage(
  tx: any,
  rejectionId: string,
  statuses: RejectionMessageStatus[]
): Promise<boolean> {
  const rows = await tx
    .select({ id: drvRejectionMessages.id })
    .from(drvRejectionMessages)
    .where(
      and(
        eq(drvRejectionMessages.rejectionId, rejectionId),
        inArray(drvRejectionMessages.status, statuses)
      )
    )
    .limit(1);
  return rows.length > 0;
}

export class RejectionsService {
  static async views(rows: DrvRejectionRow[]): Promise<RejectionView[]> {
    if (!rows.length) return [];
    const letterIds = rows.flatMap((r) => (r.letterId ? [r.letterId] : []));
    const ids = rows.map((r) => r.id);
    const [letters, events, evidence, messages, clients]: [
      LetterRow[],
      (typeof drvRejectionEvents.$inferSelect)[],
      { id: string; s3Key: string }[],
      DrvRejectionMessageRow[],
      { claimId: string; email: string }[],
    ] = await Promise.all([
      letterIds.length
        ? db
            .select()
            .from(lawFirmLetters)
            .where(inArray(lawFirmLetters.id, letterIds))
        : [],
      db
        .select()
        .from(drvRejectionEvents)
        .where(inArray(drvRejectionEvents.rejectionId, ids))
        .orderBy(asc(drvRejectionEvents.createdAt)),
      this.files(rows.map((r) => r.objectionEvidenceId)),
      whenTableExists<DrvRejectionMessageRow[]>(
        () =>
          db
            .select()
            .from(drvRejectionMessages)
            .where(
              and(
                inArray(drvRejectionMessages.rejectionId, ids),
                ne(drvRejectionMessages.status, 'replaced')
              )
            )
            .orderBy(desc(drvRejectionMessages.createdAt)),
        []
      ),
      db
        .select({ claimId: claimsTable.id, email: users.email })
        .from(claimsTable)
        .innerJoin(users, eq(users.id, claimsTable.userId))
        .where(
          inArray(
            claimsTable.id,
            rows.flatMap((r) => (r.claimId ? [r.claimId] : []))
          )
        ),
    ]);
    const who = await people([
      ...rows.flatMap((r) => [
        r.ownerId,
        r.recordedBy,
        r.deadlineVerifiedBy,
        r.dispositionBy,
      ]),
      ...events.map((e) => e.actorId),
      ...messages.map((m) => m.sentBy),
    ]);
    const requests = await activeRequestsOf([
      ...new Set(rows.flatMap((r) => (r.claimId ? [r.claimId] : []))),
    ]);
    const ended = await endedObjections(ids);
    const withdrawn = await withdrawnOn(ids);
    const person = (id: string | null) => (id ? (who.get(id) ?? null) : null);
    const today = todayBerlin();
    return Promise.all(
      rows.map(async (r) => {
        const letter = letters.find((l) => l.id === r.letterId);
        const proof = evidence.find((d) => d.id === r.objectionEvidenceId);
        return {
          id: r.id,
          version: r.version,
          state: r.state,
          claimId: r.claimId,
          letter: letter
            ? {
                id: letter.id,
                fileName: letter.fileName,
                receivedOn: receivedOn(letter),
                channel: letter.channel,
              }
            : null,
          decisionDate: r.decisionDate,
          officeReference: r.officeReference,
          filedOn: r.filedOn,
          filingReference: r.filingReference,
          reason: r.reason,
          reasonNote: r.reasonNote,
          nextAction: r.nextAction,
          nextActionNote: r.nextActionNote,
          owner: person(r.ownerId),
          nextDate: r.nextDate,
          resubmitFrom: r.resubmitFrom,
          neededFromClient: r.neededFromClient,
          closingApproved: !!r.closingApprovedAt,
          recordedBy: person(r.recordedBy),
          recordedAt: iso(r.recordedAt),
          dismissedReason: r.dismissedReason,
          duplicateOf: r.duplicateOf,
          deadline: {
            alert: deadlineAlert(r, today, withdrawn.get(r.id)),
            notificationDate: r.notificationDate,
            objectionDeadline: r.objectionDeadline,
            verifiedBy: person(r.deadlineVerifiedBy),
            verifiedAt: iso(r.deadlineVerifiedAt),
          },
          disposition: r.disposition
            ? {
                value: r.disposition,
                reason: r.dispositionReason,
                by: person(r.dispositionBy),
                at: iso(r.dispositionAt),
                filedOn: r.objectionFiledOn,
                late: isFiledLate(r),
                evidenceUrl: proof
                  ? await getPresignedUrl(proof.s3Key, URL_TTL_SECONDS)
                  : null,
              }
            : null,
          events: events
            .filter((e) => e.rejectionId === r.id)
            .map((e) => ({
              action: e.action,
              by: person(e.actorId),
              at: e.createdAt.toISOString(),
            })),
          message: messageOf(
            r,
            messages.filter((m) => m.rejectionId === r.id),
            clients.find((c) => c.claimId === r.claimId)?.email ?? null,
            openRequestsOf((r.claimId && requests.get(r.claimId)) || []),
            person,
            ended.has(r.id)
          ),
        };
      })
    );
  }

  private static async files(
    ids: (string | null)[]
  ): Promise<{ id: string; s3Key: string }[]> {
    const wanted = ids.filter((id): id is string => !!id);
    if (!wanted.length) return [];
    return db
      .select({ id: documents.id, s3Key: documents.s3Key })
      .from(documents)
      .where(inArray(documents.id, wanted));
  }

  static async ofClaim(
    claimId: string,
    viewer: TaskViewer
  ): Promise<ClaimRejections> {
    const claim = await gprClaim(claimId);
    const rows = await whenTableExists<DrvRejectionRow[]>(
      () =>
        db
          .select()
          .from(drvRejections)
          .where(eq(drvRejections.claimId, claimId))
          .orderBy(desc(drvRejections.createdAt)),
      []
    );
    const letters: LetterRow[] = await db
      .select()
      .from(lawFirmLetters)
      .where(
        and(
          eq(lawFirmLetters.claimId, claimId),
          ne(lawFirmLetters.status, 'dismissed'),
          or(
            isNull(lawFirmLetters.nextStepAction),
            ne(lawFirmLetters.nextStepAction, 'record_decision')
          )
        )
      )
      .orderBy(desc(lawFirmLetters.createdAt));
    const known = new Set(rows.map((r) => r.letterId));
    return {
      claimId,
      rejections: await this.views(rows),
      letters: letters
        .filter((l) => !known.has(l.id))
        .map((l) => ({
          id: l.id,
          fileName: l.fileName,
          receivedOn: receivedOn(l),
        })),
      filing: await filingFacts(claim),
      owners: await this.owners(),
      allowed: permissions(viewer),
    };
  }

  /** What the letters page shows; also for a letter without a claim. */
  static async ofLetter(
    letterId: string,
    viewer: TaskViewer
  ): Promise<{
    letterId: string;
    claimId: string | null;
    rejection: RejectionView | null;
    allowed: Permissions;
  }> {
    const letter = await loadLetter(letterId);
    const rows = await whenTableExists<DrvRejectionRow[]>(
      () =>
        db
          .select()
          .from(drvRejections)
          .where(eq(drvRejections.letterId, letterId)),
      []
    );
    const [rejection] = await this.views(rows);
    return {
      letterId,
      claimId: letter.claimId,
      rejection: rejection ?? null,
      allowed: permissions(viewer),
    };
  }

  private static async owners(): Promise<TaskPerson[]> {
    return (await StaffRolesService.list())
      .filter((s) => can(s.role, 'cases.work'))
      .map(({ id, name, email }) => ({ id, name, email }));
  }

  /**
   * Records the rejection of one letter, or changes the record. The letter
   * is handled with it, the routine updates to the client stop, and the
   * claim stays open.
   */
  static async record(
    letterId: string,
    given: RecordInput,
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'rejections.decide');
    const today = todayBerlin();
    const { version, approveClosing, ...input } = checked(given, today);
    const letter = await loadLetter(letterId);
    const claimId = letter.claimId;
    if (!claimId)
      throw conflict(
        'File the letter to a claim first. The objection deadline can be entered already.',
        'not_filed'
      );
    if (letter.status === 'dismissed' || letter.status === 'outside')
      throw conflict(
        'This letter is not in the queue. Take it back first.',
        'letter_not_open'
      );
    await gprClaim(claimId);
    // Filed again since: the entry is corrected, no step starts from it.
    const over = await answeredRejections([claimId]);
    const saved = await db.transaction(async (tx: any) => {
      const [now]: LetterRow[] = await tx
        .select()
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.id, letterId))
        .for('update');
      if (now?.claimId !== claimId || now.status !== letter.status)
        throw conflict('The letter was moved. Reload the page.', 'changed');
      await refuseRefundDecision(tx, now);
      if (!(await eligibleOwner(tx, 'general', input.ownerId)))
        throw invalid('Choose an owner who can work on claims');
      let row = await lockRejection(tx, { letterId });
      refuseStale(row, version);
      if (!row)
        [row] = await tx
          .insert(drvRejections)
          .values({
            letterId,
            documentId: now.documentId,
            claimId,
            state: 'possible',
          })
          .onConflictDoNothing()
          .returning();
      if (!row) throw conflict('Somebody was faster. Reload.', 'changed');
      if (
        row.state !== 'dismissed' &&
        row.notificationDate &&
        row.notificationDate < input.decisionDate
      )
        throw invalid(
          `The notification date on record (${row.notificationDate}) is before this date of the decision. Check both; correct the wrong one first`
        );
      if (await hasMessage(tx, row.id, ['sending']))
        throw conflict(
          'The explanation is being sent. Finish that first.',
          'being_sent'
        );
      const before = row.state;
      row = await save(tx, row, {
        // Recorded again after "not a rejection": a decision of its own.
        ...(before === 'dismissed' ? NO_DECISION : {}),
        ...input,
        claimId,
        documentId: now.documentId,
        state: 'recorded',
        dismissedReason: null,
        duplicateOf: null,
        recordedBy: actor.id,
        recordedAt: new Date(),
        closingApprovedBy: approveClosing ? actor.id : null,
        closingApprovedAt: approveClosing ? new Date() : null,
      });
      await logEvent(
        tx,
        row.id,
        before === 'recorded' ? 'changed' : 'recorded',
        actor.id,
        { ...input, approveClosing }
      );
      await audit(tx, row, 'recorded', actor, {
        reason: input.reason,
        nextAction: input.nextAction,
      });
      await letterHandled(
        tx,
        now,
        actor.id,
        'Recorded as a rejection by the pension office'
      );
      if (!over.has(row.id)) await syncNextStep(tx, row, actor.id);
      const by = { actorId: actor.id, reason: 'Rejection recorded' };
      await syncRejectionTasks(tx, row, by);
      await StaffTaskSources.letterChanged(tx, letterId, by);
      return row;
    });
    await after('stopping the updates', claimId, async () =>
      ClientUpdatesService.onOfficeRejection(claimId, await staffActor(actor))
    );
    if (letter.sourceType === 'payout_decision' && letter.sourceId)
      await this.retireUpload(claimId, letter.sourceId, actor);
    await syncHeldMessages(claimId, actor.id);
    return (await this.views([saved]))[0];
  }

  /** The client's copy is no refund decision: it leaves the payout check. */
  private static async retireUpload(
    claimId: string,
    decisionId: string,
    actor: TaskViewer
  ): Promise<void> {
    const [open] = await db
      .select({ id: payoutDecisions.id })
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.id, decisionId),
          eq(payoutDecisions.source, 'client_upload'),
          isNull(payoutDecisions.publishedAt)
        )
      )
      .limit(1);
    if (!open) return;
    await after('taking the upload out of the payout', claimId, async () =>
      PayoutFlowService.rejectUpload(
        claimId,
        decisionId,
        'Recorded as a rejection by the pension office',
        await staffActor(actor)
      )
    );
  }

  /** Undoes `retireUpload`: the client's copy waits for its check again. */
  private static async restoreUpload(
    claimId: string,
    letterId: string
  ): Promise<void> {
    const letter = await loadLetter(letterId);
    if (letter.sourceType !== 'payout_decision' || !letter.sourceId) return;
    const decisionId = letter.sourceId;
    await db.transaction(async (tx: any) => {
      const [back] = await tx
        .update(payoutDecisions)
        .set({ source: 'client_upload', updatedAt: new Date() })
        .where(
          and(
            eq(payoutDecisions.id, decisionId),
            eq(payoutDecisions.source, UPLOAD_REJECTED),
            isNull(payoutDecisions.publishedAt)
          )
        )
        .returning({ id: payoutDecisions.id });
      if (!back) return;
      await tx
        .update(payoutTasks)
        .set({
          status: 'open',
          resolvedAt: null,
          resolvedBy: null,
          resolutionNote: null,
        })
        .where(eq(payoutTasks.dedupeKey, `decision_upload:${decisionId}`));
      await StaffTaskSources.payoutAlertsChanged(tx, claimId);
    });
  }

  /**
   * Another copy of a decision that is recorded on the claim. Only this
   * letter is settled: the record, its deadline, the updates and the
   * client's account stay as they are.
   */
  static async duplicate(
    id: string,
    input: { version: number; of: string },
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'rejections.decide');
    const { row, letter } = await db.transaction(async (tx: any) => {
      // The letter first, as in `record`.
      const [mail]: LetterRow[] = await tx
        .select()
        .from(lawFirmLetters)
        .where(
          eq(
            lawFirmLetters.id,
            sql`(select ${drvRejections.letterId} from ${drvRejections} where ${drvRejections.id} = ${id})`
          )
        )
        .for('update');
      const now = await lockRejection(tx, { id });
      if (!now) throw notFound();
      refuseStale(now, input.version);
      if (now.state === 'recorded')
        throw conflict(
          'This letter has a record of its own. Mark that as “Not a rejection” first.',
          'recorded'
        );
      if (now.duplicateOf)
        throw conflict('This is already marked as a duplicate.');
      const [first]: DrvRejectionRow[] = await tx
        .select()
        .from(drvRejections)
        .where(eq(drvRejections.id, input.of))
        .for('share')
        .limit(1);
      if (
        !mail?.claimId ||
        mail.id !== now.letterId ||
        first?.id === id ||
        first?.state !== 'recorded' ||
        first.claimId !== mail.claimId
      )
        throw invalid('Choose the rejection recorded on the same claim');
      const next = await save(tx, now, {
        state: 'dismissed',
        dismissedReason: DUPLICATE_REASON,
        duplicateOf: first.id,
      });
      const details = { duplicateOf: first.id };
      await logEvent(tx, id, 'duplicate', actor.id, details);
      await audit(tx, next, 'duplicate', actor, details);
      await letterHandled(tx, mail, actor.id, DUPLICATE_REASON);
      const by = { actorId: actor.id, reason: DUPLICATE_REASON };
      await syncRejectionTasks(tx, next, by);
      await StaffTaskSources.letterChanged(tx, mail.id, by);
      return { row: next, letter: mail };
    });
    if (letter.sourceType === 'payout_decision' && letter.sourceId)
      await this.retireUpload(letter.claimId!, letter.sourceId, actor);
    return (await this.views([row]))[0];
  }

  /**
   * The letter is none, or the record was a mistake; also after the client
   * was told, when a person has to correct it with them.
   */
  static async notARejection(
    id: string,
    input: { version: number; reason: string },
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'rejections.decide');
    const reason = text(input.reason);
    if (!reason) throw invalid('Write why this is no rejection');
    const { row, was, copies } = await db.transaction(async (tx: any) => {
      const now = await lockRejection(tx, { id });
      if (!now) throw notFound();
      refuseStale(now, input.version);
      if (now.state === 'dismissed')
        throw conflict('This is already marked as no rejection.');
      if (await hasMessage(tx, id, ['sending']))
        throw conflict(
          'The explanation is being sent. Finish that first.',
          'being_sent'
        );
      const clientWasTold = await withdrawMessages(tx, now, actor.id);
      await tx
        .update(drvRejectionMessages)
        .set({ status: 'replaced', updatedAt: new Date() })
        .where(
          and(
            eq(drvRejectionMessages.rejectionId, id),
            eq(drvRejectionMessages.status, 'draft')
          )
        );
      const next = await save(tx, now, {
        state: 'dismissed',
        dismissedReason: reason,
        closingApprovedBy: null,
        closingApprovedAt: null,
      });
      // With what was decided so far: a new record starts without it.
      await logEvent(tx, id, 'not_a_rejection', actor.id, {
        reason,
        clientWasTold,
        notificationDate: now.notificationDate,
        objectionDeadline: now.objectionDeadline,
        disposition: now.disposition,
        dispositionReason: now.dispositionReason,
        objectionFiledOn: now.objectionFiledOn,
        objectionEvidenceId: now.objectionEvidenceId,
      });
      await audit(tx, next, 'dismissed', actor, { reason, clientWasTold });
      const by = { actorId: actor.id, reason: `No rejection: ${reason}` };
      await syncRejectionTasks(tx, next, by);
      await objectionChanged(tx, next, false, by);
      await syncLateObjection(tx, next, actor.id);
      await closeForSource(
        tx,
        { dedupeKeys: [nextStepKey(id)] },
        by,
        'cancelled'
      );
      return {
        row: next,
        was: now.state,
        copies: await reopenCopies(tx, id, actor.id),
      };
    });
    if (was === 'recorded' && row.claimId) {
      const claimId = row.claimId;
      // The letter is open work again, and so are its copies.
      await this.reopenLetter(row, `No rejection: ${reason}`, actor);
      for (const copy of copies)
        await this.reopenLetter(copy, COPY_REOPENED, actor);
      if (!(await this.recordedOn(claimId)))
        await after('resuming the updates', claimId, async () =>
          ClientUpdatesService.onOfficeRejectionUndone(
            claimId,
            await staffActor(actor)
          )
        );
      await syncHeldMessages(claimId, actor.id);
    }
    return (await this.views([row]))[0];
  }

  private static async reopenLetter(
    { claimId, letterId }: DrvRejectionRow,
    reason: string,
    actor: TaskViewer
  ): Promise<void> {
    if (!claimId || !letterId) return;
    await after('opening the letter again', claimId, async () => {
      await reviewUndone(db, letterId);
      await db
        .update(lawFirmLetters)
        .set({
          nextStepStatus: 'pending',
          nextStepAction: null,
          handledBy: null,
          handledAt: null,
          handledNote: reason,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(lawFirmLetters.id, letterId),
            eq(lawFirmLetters.nextStepAction, 'mark_handled')
          )
        );
      await this.restoreUpload(claimId, letterId);
      await StaffTaskSources.letterChanged(db, letterId, {
        actorId: actor.id,
        reason,
      });
    });
  }

  private static async recordedOn(claimId: string): Promise<boolean> {
    return hasRecordedRejection(claimId);
  }

  /**
   * The verified dates, entered by a person; never calculated. Possible
   * before the letter is matched or anybody recorded the rejection. Both
   * empty: the dates turned out to be wrong and are unknown again.
   */
  static async setDeadline(
    id: string,
    input: {
      version: number;
      notificationDate: IsoDate | null;
      objectionDeadline: IsoDate | null;
    },
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'rejections.decide');
    const { notificationDate, objectionDeadline } = input;
    const cleared = !notificationDate && !objectionDeadline;
    const problem = cleared
      ? null
      : verifiedDatesProblem(
          notificationDate,
          objectionDeadline,
          todayBerlin()
        );
    if (problem) throw invalid(problem);
    return this.change(id, input.version, actor, 'deadline', (now) => {
      if (now.state === 'dismissed')
        throw conflict('This is marked as no rejection.');
      if (cleared && !now.objectionDeadline) throw invalid('Enter both dates');
      const early = cleared
        ? null
        : verifiedDatesProblem(
            notificationDate,
            objectionDeadline,
            todayBerlin(),
            now.decisionDate
          );
      if (early) throw invalid(early);
      return {
        values: {
          notificationDate,
          objectionDeadline,
          deadlineVerifiedAt: cleared ? null : new Date(),
          deadlineVerifiedBy: cleared ? null : actor.id,
        },
        details: { notificationDate, objectionDeadline },
      };
    });
  }

  /**
   * One of the three choices. "No objection required" and "Objection
   * submitted" end the monitoring of this deadline and nothing else: the
   * claim, the next step and the objection itself go on.
   */
  static async decide(
    id: string,
    input: DispositionInput,
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'rejections.decide');
    const reason = text(input.reason);
    if (input.disposition === 'no_objection' && !reason)
      throw invalid('Write why no objection is required');
    const submitted = input.disposition === 'objection_submitted';
    if (submitted) {
      if (!isIsoDate(input.filedOn))
        throw invalid('Enter the day the law firm filed the objection');
      if (input.filedOn > todayBerlin())
        throw invalid(
          'The objection must have been filed already; a planned one does not count'
        );
      if (!input.evidenceLetterId && !input.file)
        throw invalid('Add the proof that the objection was filed');
    }
    const stored =
      submitted && input.file
        ? await this.storeEvidence(id, input.file, actor)
        : null;
    try {
      const saved = await this.change(
        id,
        input.version,
        actor,
        `disposition_${input.disposition}`,
        async (now, tx) => {
          if (now.state !== 'recorded')
            throw conflict('Record the rejection first', 'not_recorded');
          if (submitted && input.filedOn < now.decisionDate!)
            throw invalid('The objection was filed after the decision');
          const wrongDay =
            submitted && (await refilingProblem(id, input.filedOn, tx));
          if (wrongDay) throw conflict(wrongDay, 'objection_ended');
          const evidenceId = !submitted
            ? null
            : (stored?.id ??
              (await this.letterEvidence(tx, now, input.evidenceLetterId!)));
          return {
            values: {
              disposition: input.disposition,
              dispositionReason: reason,
              dispositionAt: new Date(),
              dispositionBy: actor.id,
              objectionFiledOn: submitted ? input.filedOn : null,
              objectionEvidenceId: evidenceId,
            },
            details: {
              disposition: input.disposition,
              reason,
              filedOn: submitted ? input.filedOn : null,
              evidenceDocumentId: evidenceId,
              objectionDeadline: now.objectionDeadline,
              ...(submitted &&
              now.deadlineVerifiedAt &&
              now.objectionDeadline &&
              input.filedOn > now.objectionDeadline
                ? { filedLate: true }
                : {}),
            },
          };
        }
      );
      if (!submitted) return saved;
    } catch (error) {
      if (stored) {
        await db.delete(documents).where(eq(documents.id, stored.id));
        await deleteFile(stored.s3Key).catch(() => undefined);
      }
      throw error;
    }
    await after('preparing the objection e-mail', id, async () => {
      // Loaded on use: that file imports this one.
      const { ObjectionsService } = await import('../objections');
      await ObjectionsService.prepareUpdate(id, actor.id);
    });
    const rows = await db
      .select()
      .from(drvRejections)
      .where(eq(drvRejections.id, id));
    return (await this.views(rows))[0];
  }

  /** Belongs to the uploader: it is not in the client's account. */
  private static async storeEvidence(
    rejectionId: string,
    file: File,
    actor: TaskViewer
  ): Promise<{ id: string; s3Key: string }> {
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `rejections/${rejectionId}/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, Buffer.from(await file.arrayBuffer()), file.type);
    const [doc] = await db
      .insert(documents)
      .values({
        userId: actor.id,
        fileName: (file.name || 'objection').slice(0, 255),
        fileType: file.type,
        fileSize: file.size,
        s3Key,
        documentType: 'objection_evidence',
        status: 'completed',
      })
      .returning({ id: documents.id, s3Key: documents.s3Key });
    return doc;
  }

  private static async letterEvidence(
    tx: any,
    row: DrvRejectionRow,
    letterId: string
  ): Promise<string> {
    const [letter]: LetterRow[] = await tx
      .select()
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId))
      .limit(1);
    if (
      !letter?.documentId ||
      claimOfLetter(letter) !== row.claimId ||
      letter.id === row.letterId
    )
      throw invalid('Choose another letter of this claim as the proof');
    return letter.documentId;
  }

  /** One change of the record, with its history and its tasks. */
  private static async change(
    id: string,
    version: number,
    actor: TaskViewer,
    action: string,
    decide: (
      now: DrvRejectionRow,
      tx: any
    ) => MaybePromise<{
      values: Partial<typeof drvRejections.$inferInsert>;
      details: Record<string, unknown>;
    }>
  ): Promise<RejectionView> {
    const row = await db.transaction(async (tx: any) => {
      const now = await lockRejection(tx, { id });
      if (!now) throw notFound();
      refuseStale(now, version);
      const { values, details } = await decide(now, tx);
      const next = await save(tx, now, values);
      await logEvent(tx, id, action, actor.id, details);
      await audit(tx, next, action, actor, details);
      await objectionChanged(tx, next, action.startsWith('disposition_'), {
        actorId: actor.id,
        reason: ACTION_REASONS[action] ?? 'Changed',
      });
      // After it: an objection filed anew is no longer a withdrawn one.
      await syncRejectionTasks(tx, next, {
        actorId: actor.id,
        reason: ACTION_REASONS[action] ?? 'Changed',
      });
      await syncLateObjection(tx, next, actor.id);
      return next;
    });
    if (row.claimId) await syncHeldMessages(row.claimId, actor.id);
    return (await this.views([row]))[0];
  }
}

type MaybePromise<T> = T | Promise<T>;

const ACTION_REASONS: Record<string, string> = {
  deadline: 'Objection deadline entered',
  disposition_under_review: 'Under review',
  disposition_no_objection: 'No objection required',
  disposition_objection_submitted: 'Objection submitted',
};
