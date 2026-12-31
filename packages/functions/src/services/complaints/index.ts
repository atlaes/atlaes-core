/**
 * Complaints to the pension office about the delay (launch handover v1.2
 * ch. 04, task 69). A manager decides, with the reason; a person sends the
 * complaint outside the platform and uploads the proof; then one call is
 * planned and the text for the client is drafted.
 *
 *  - Nothing here writes to the pension office, the law firm or the client.
 *  - Without the proof a complaint does not count as sent, whatever else is
 *    on file.
 *  - Time or failed calls never decide: they are only shown to a manager.
 *  - Objections are something else (services/drv-rejections).
 */

import { randomUUID } from 'crypto';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import {
  officeComplaints,
  type OfficeComplaintRow,
} from '../../drizzle/schema/complaints';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import {
  clientContactLog,
  clientUpdateTasks,
  type NextOfficeAction,
} from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import {
  staffTasks,
  type StaffTaskRow,
} from '../../drizzle/schema/staff-tasks';
import {
  PROOF_OF_CHANNEL,
  callMoveProblem,
  complaintCallDue,
  lastCallDay,
  type ComplaintChannel,
  type ComplaintDecision,
  type ProofKind,
} from '../../utils/complaints';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { deleteFile, getPresignedUrl, uploadFile } from '../../utils/s3';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { ClientUpdatesService } from '../client-updates';
import {
  claimCase,
  isClientUpdateCase,
  isClosedCase,
  type ClaimCaseRow,
} from '../client-updates/case-columns';
import { formatLongDate, milestones } from '../client-updates/schedule';
import { hasRecordedRejection } from '../drv-rejections/lookup';
import { lockClaim, syncCallTasks } from '../office-calls/link';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
  type Executor,
} from '../staff-tasks/store';
import {
  COMPLAINT_CALL_TITLE,
  closeComplaintWork,
  complaintCallKey,
  complaintDecisionKey,
  complaintOfCall,
  complaintsOf,
  currentOf,
  needsDecision,
} from './calls';

const URL_TTL_SECONDS = 900;

const invalid = (message: string) => new StaffTaskError(message, 400);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);
const changed = () =>
  conflict(
    'Someone changed this complaint in the meantime. Reload and check again.',
    'complaint_changed'
  );

export interface ComplaintView {
  id: string;
  decision: ComplaintDecision;
  status: OfficeComplaintRow['status'];
  reason: string;
  decidedBy: TaskPerson | null;
  decidedAt: string;
  /** What the decision rests on. */
  contacts: { id: string; date: IsoDate; outcome: string }[];
  letters: { id: string; fileName: string }[];
  /** Sent after an earlier complaint on this case. */
  repeat: boolean;
  proof: {
    kind: ProofKind;
    url: string | null;
    contentUrl: string | null;
    by: TaskPerson | null;
  } | null;
  sent: {
    on: IsoDate;
    channel: ComplaintChannel;
    office: string | null;
    officeReference: string | null;
    recordedBy: TaskPerson | null;
  } | null;
  /** The call that follows, while it is open. */
  call: { taskId: string; dueDate: IsoDate; owner: TaskPerson | null } | null;
  /** The call was given up or ended by itself: who and why. */
  callEnded: { at: string; by: TaskPerson | null; reason: string } | null;
  returned: {
    at: string;
    by: TaskPerson | null;
    outcome: string | null;
  } | null;
  /** The office wrote after it was sent: read it before calling. */
  replyOn: IsoDate | null;
  withdrawn: { at: string; by: TaskPerson | null; reason: string } | null;
}

export interface ClaimComplaints {
  claimId: string;
  /** Newest decision first. */
  complaints: ComplaintView[];
  /** A manager has to decide what follows. */
  decisionDue: boolean;
  /** Why no new decision can be made now; null: it can. */
  closedBecause: string | null;
  /** Six months after posting; stays due whatever is decided earlier. */
  reviewDue: IsoDate | null;
  /** Days between sending and the call, from Settings. */
  callDays: number;
  /** The last day for the call without a manager. */
  lastCallDay: IsoDate;
  office: string | null;
  choices: {
    contacts: { id: string; date: IsoDate; outcome: string }[];
    letters: { id: string; fileName: string }[];
  };
  allowed: { decide: boolean; record: boolean };
}

type Contact = typeof clientContactLog.$inferSelect;
type StoredFile = { id: string; s3Key: string };

async function gprCase(claimId: string): Promise<ClaimCaseRow> {
  const [row] = await db
    .select()
    .from(claimCase)
    .where(eq(claimCase.id, claimId))
    .limit(1);
  if (!row) throw new StaffTaskError('Claim not found', 404);
  if (!isClientUpdateCase(row))
    throw new StaffTaskError(
      'Complaints are for GPR claims only',
      400,
      'not_gpr'
    );
  return row;
}

const ended = (row: ClaimCaseRow) =>
  isClosedCase(row) || row.status === 'withdrawn';

/** Why a manager cannot decide on a complaint now. */
function problemOf(
  row: ClaimCaseRow,
  current: OfficeComplaintRow | null,
  /** The office rejected the application: an objection, not a complaint. */
  rejected: boolean
): string | null {
  if (ended(row)) return 'The claim is closed.';
  if (!row.submissionDate)
    return 'The application has not been posted yet, so there is no delay to complain about.';
  if (row.decisionReceivedAt) return 'The refund decision is on file.';
  if (row.fundsReceivedAt)
    return 'The refund has arrived, so there is no delay to complain about.';
  if (rejected)
    return 'The pension office rejected the application. What follows is decided under “DRV rejection”.';
  if (current?.status === 'decided' && current.decision === 'file')
    return 'A complaint is decided and not sent yet. Record the proof, or withdraw that decision first.';
  return null;
}

const officeOf = (row: ClaimCaseRow) =>
  row.pensionOffice || row.drvOffice || null;

const shortContact = (c: Contact) => ({
  id: c.id,
  date: c.contactDate as IsoDate,
  outcome: c.outcome,
});

async function lockComplaint(
  tx: Executor,
  id: string
): Promise<{ row: OfficeComplaintRow; claim: ClaimCaseRow }> {
  const [found]: OfficeComplaintRow[] = await tx
    .select()
    .from(officeComplaints)
    .where(eq(officeComplaints.id, id))
    .limit(1);
  // The claim first, as everywhere a call changes.
  const claim = found && (await lockClaim(tx, found.claimId));
  if (!claim) throw new StaffTaskError('Complaint not found', 404);
  const [row]: OfficeComplaintRow[] = await tx
    .select()
    .from(officeComplaints)
    .where(eq(officeComplaints.id, id))
    .for('update');
  return { row, claim };
}

async function audit(
  tx: Executor,
  claimId: string,
  action: string,
  actorId: string,
  details: Record<string, unknown>
): Promise<void> {
  await tx.insert(auditLogs).values({
    userId: actorId,
    action: `complaint_${action}`,
    resource: 'claim',
    resourceId: claimId,
    details,
  });
}

/** A note in the history of the claim; the client's account has no notes. */
async function note(
  tx: Executor,
  claimId: string,
  actorId: string,
  text: string
): Promise<void> {
  const [claim] = await tx
    .select({ state: claimsTable.workflowState })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  await tx.insert(claimWorkflowStates).values({
    claimId,
    state: claim?.state ?? 'draft',
    previousState: claim?.state ?? null,
    triggeredBy: 'admin',
    metadata: { type: 'admin_note', note: text, adminUserId: actorId },
    createdAt: new Date(),
  });
}

/** The draft for the client: a problem is logged, the record stands. */
const draft = (claimId: string, contactId: string) =>
  ClientUpdatesService.draftComplaint(claimId, contactId).catch(
    (error: unknown) => {
      logger.error('Draft about a complaint failed', {
        claimId,
        contactId,
        ...toErrorMeta(error),
      });
      return null;
    }
  );

export interface SentInput {
  sentOn: IsoDate;
  channel: ComplaintChannel;
  officeReference: string | null;
  /** The call; null: after the days in Settings. */
  callOn: IsoDate | null;
  /** Why a manager plans it later than staff may. */
  callReason: string | null;
}

export class ComplaintsService {
  static async ofClaim(
    claimId: string,
    viewer: TaskViewer
  ): Promise<ClaimComplaints> {
    const claim = await gprCase(claimId);
    const [rows, contacts, letters, rules] = await Promise.all([
      complaintsOf(db, claimId),
      ClientUpdatesService.listContacts(claimId) as Promise<Contact[]>,
      db
        .select({ id: lawFirmLetters.id, fileName: lawFirmLetters.fileName })
        .from(lawFirmLetters)
        .where(eq(lawFirmLetters.claimId, claimId))
        .orderBy(desc(lawFirmLetters.createdAt)),
      OpsSettingsService.officeCallRules(),
    ]);
    const current = currentOf(rows);
    const problem = problemOf(
      claim,
      current,
      await hasRecordedRejection(claimId)
    );
    return {
      claimId,
      complaints: await this.views(rows, contacts, letters),
      decisionDue: needsDecision(current) && !problem,
      closedBecause: problem,
      reviewDue: claim.submissionDate
        ? milestones(claim.submissionDate).seniorReviewDue
        : null,
      callDays: rules.complaintCallDays,
      lastCallDay: lastCallDay(todayBerlin(), claim.nextClientUpdateDue),
      office: officeOf(claim),
      choices: {
        contacts: contacts
          .filter((c) => c.type !== 'complaint')
          .map(shortContact),
        letters,
      },
      allowed: {
        decide: can(viewer.role, 'complaints.decide'),
        record: can(viewer.role, 'cases.work'),
      },
    };
  }

  private static async views(
    rows: OfficeComplaintRow[],
    contacts: Contact[],
    letters: { id: string; fileName: string }[]
  ): Promise<ComplaintView[]> {
    if (!rows.length) return [];
    const docIds = rows.flatMap((r) =>
      [r.proofDocumentId, r.contentDocumentId].filter(
        (id): id is string => !!id
      )
    );
    const files: StoredFile[] = docIds.length
      ? await db
          .select({ id: documents.id, s3Key: documents.s3Key })
          .from(documents)
          .where(inArray(documents.id, docIds))
      : [];
    const calls: StaffTaskRow[] = await db
      .select()
      .from(staffTasks)
      .where(
        and(
          eq(staffTasks.claimId, rows[0].claimId),
          eq(staffTasks.type, 'pension_office_call'),
          inArray(staffTasks.status, ['open', 'cancelled'])
        )
      )
      .orderBy(desc(staffTasks.closedAt));
    const who = await people([
      ...rows.flatMap((r) => [
        r.decidedBy,
        r.proofBy,
        r.sentRecordedBy,
        r.returnedBy,
        r.withdrawnBy,
      ]),
      ...calls.flatMap((t) => [t.ownerId, t.closedBy]),
    ]);
    const person = (id: string | null) => (id && who.get(id)) || null;
    const url = async (id: string | null) => {
      const file = files.find((f) => f.id === id);
      return file ? getPresignedUrl(file.s3Key, URL_TTL_SECONDS) : null;
    };
    return Promise.all(
      rows.map(async (r): Promise<ComplaintView> => {
        const own = calls.filter((t) => complaintOfCall(t) === r.id);
        const call = own.find((t) => t.status === 'open');
        const given = call ? undefined : own[0];
        const reply = contacts.find(
          (c) =>
            c.type === 'office_reply' && !!r.sentOn && c.contactDate >= r.sentOn
        );
        return {
          id: r.id,
          decision: r.decision,
          status: r.status,
          reason: r.reason,
          decidedBy: person(r.decidedBy),
          decidedAt: r.decidedAt.toISOString(),
          contacts: contacts
            .filter((c) => r.contactIds.includes(c.id))
            .map(shortContact),
          letters: letters.filter((l) => r.letterIds.includes(l.id)),
          repeat: !!r.followsId,
          proof: r.proofKind
            ? {
                kind: r.proofKind,
                url: await url(r.proofDocumentId),
                contentUrl: await url(r.contentDocumentId),
                by: person(r.proofBy),
              }
            : null,
          sent: r.sentOn
            ? {
                on: r.sentOn as IsoDate,
                channel: r.channel!,
                office: r.office,
                officeReference: r.officeReference,
                recordedBy: person(r.sentRecordedBy),
              }
            : null,
          call: call
            ? {
                taskId: call.id,
                dueDate: call.dueDate,
                owner: person(call.ownerId),
              }
            : null,
          callEnded: given?.closedAt
            ? {
                at: given.closedAt.toISOString(),
                by: person(given.closedBy),
                reason: given.closeReason ?? '',
              }
            : null,
          returned: r.returnedAt
            ? {
                at: r.returnedAt.toISOString(),
                by: person(r.returnedBy),
                outcome:
                  contacts.find((c) => c.id === r.returnContactId)?.outcome ??
                  null,
              }
            : null,
          replyOn: (reply?.contactDate as IsoDate) ?? null,
          withdrawn: r.withdrawnAt
            ? {
                at: r.withdrawnAt.toISOString(),
                by: person(r.withdrawnBy),
                reason: r.withdrawnReason ?? '',
              }
            : null,
        };
      })
    );
  }

  /**
   * A manager's decision, at any time after posting. `after`: the newest
   * decision on the screen; another one in between answers 409, so that a
   * second click decides nothing twice.
   */
  static async decide(
    claimId: string,
    input: {
      decision: ComplaintDecision;
      reason: string;
      contactIds: string[];
      letterIds: string[];
      after: string | null;
    },
    actor: TaskViewer
  ): Promise<{ id: string }> {
    await gprCase(claimId);
    const reason = input.reason.trim();
    if (!reason) throw invalid('Give the reason for the decision');
    const contactIds = [...new Set(input.contactIds)];
    const letterIds = [...new Set(input.letterIds)];
    const rejected = await hasRecordedRejection(claimId);
    return db.transaction(async (tx: any) => {
      const claim = (await lockClaim(tx, claimId))!;
      const rows = await complaintsOf(tx, claimId);
      if ((rows[0]?.id ?? null) !== input.after) throw changed();
      const problem = problemOf(claim, currentOf(rows), rejected);
      if (problem) throw conflict(problem);
      await this.checkEvidence(tx, claimId, contactIds, letterIds);
      const before = rows.find((r) => r.status === 'sent');
      const [row] = await tx
        .insert(officeComplaints)
        .values({
          claimId,
          decision: input.decision,
          status: 'decided',
          reason,
          contactIds,
          letterIds,
          followsId: before?.id ?? null,
          decidedBy: actor.id,
          decidedAt: new Date(),
        })
        .returning();
      if (before)
        await closeForSource(
          tx,
          { dedupeKeys: [complaintDecisionKey(before.id)] },
          { actorId: actor.id, reason: 'A manager decided what follows' }
        );
      await audit(tx, claimId, 'decided', actor.id, {
        complaintId: row.id,
        decision: input.decision,
        reason,
        contactIds,
        letterIds,
      });
      await note(
        tx,
        claimId,
        actor.id,
        `${
          input.decision === 'file'
            ? 'Complaint to the pension office decided'
            : 'Decided: no complaint to the pension office'
        }. Reason: ${reason}`
      );
      return { id: row.id as string };
    });
  }

  private static async checkEvidence(
    tx: Executor,
    claimId: string,
    contactIds: string[],
    letterIds: string[]
  ): Promise<void> {
    const contacts = contactIds.length
      ? await tx
          .select({ id: clientContactLog.id })
          .from(clientContactLog)
          .where(
            and(
              eq(clientContactLog.claimId, claimId),
              inArray(clientContactLog.id, contactIds)
            )
          )
      : [];
    const letters = letterIds.length
      ? await tx
          .select({ id: lawFirmLetters.id })
          .from(lawFirmLetters)
          .where(
            and(
              eq(lawFirmLetters.claimId, claimId),
              inArray(lawFirmLetters.id, letterIds)
            )
          )
      : [];
    if (
      contacts.length !== contactIds.length ||
      letters.length !== letterIds.length
    )
      throw invalid('Choose calls and letters of this claim only');
  }

  /** The proof, and what was submitted; replaced until it is recorded. */
  static async saveProof(
    id: string,
    input: { kind: ProofKind; file: File; content: File | null },
    actor: TaskViewer
  ): Promise<void> {
    const [known] = await db
      .select({ id: officeComplaints.id })
      .from(officeComplaints)
      .where(eq(officeComplaints.id, id))
      .limit(1);
    if (!known) throw new StaffTaskError('Complaint not found', 404);
    const stored: StoredFile[] = [];
    try {
      const proof = await this.store(id, input.file, 'complaint_proof', actor);
      stored.push(proof);
      const content = input.content
        ? await this.store(id, input.content, 'complaint_content', actor)
        : null;
      if (content) stored.push(content);
      await db.transaction(async (tx: any) => {
        const { row } = await lockComplaint(tx, id);
        if (row.status !== 'decided' || row.decision !== 'file')
          throw changed();
        await tx
          .update(officeComplaints)
          .set({
            proofKind: input.kind,
            proofDocumentId: proof.id,
            ...(content ? { contentDocumentId: content.id } : {}),
            proofBy: actor.id,
            proofAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(officeComplaints.id, id));
        await audit(tx, row.claimId, 'proof_uploaded', actor.id, {
          complaintId: id,
          kind: input.kind,
          documentId: proof.id,
          contentDocumentId: content?.id ?? null,
          // A replaced file stays in the store.
          replaces: row.proofDocumentId,
        });
      });
    } catch (error) {
      for (const file of stored) {
        await db.delete(documents).where(eq(documents.id, file.id));
        await deleteFile(file.s3Key).catch(() => undefined);
      }
      throw error;
    }
  }

  /** Belongs to the uploader: it is not in the client's account. */
  private static async store(
    complaintId: string,
    file: File,
    documentType: string,
    actor: TaskViewer
  ): Promise<StoredFile> {
    const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
    const s3Key = `complaints/${complaintId}/${randomUUID()}.${ext}`;
    await uploadFile(s3Key, Buffer.from(await file.arrayBuffer()), file.type);
    const [doc] = await db
      .insert(documents)
      .values({
        userId: actor.id,
        fileName: (file.name || 'complaint').slice(0, 255),
        fileType: file.type,
        fileSize: file.size,
        s3Key,
        documentType,
        status: 'completed',
      })
      .returning({ id: documents.id, s3Key: documents.s3Key });
    return doc;
  }

  /**
   * It was sent, and the proof is on file. Together: its entry in the
   * contact history, the one call and, after that, the draft for the
   * client. Sent twice, it counts once.
   */
  static async recordSent(
    id: string,
    input: SentInput,
    actor: TaskViewer & { email: string },
    /** Texts of an entry logged as a contact. */
    contact: { outcome?: string; summaryEn?: string | null } = {}
  ): Promise<{ contactId: string; taskId: string | null }> {
    const today = todayBerlin();
    if (!isIsoDate(input.sentOn) || input.sentOn > today)
      throw invalid('Date it was sent: choose today or earlier');
    if (input.callOn && (!isIsoDate(input.callOn) || input.callOn < today))
      throw invalid('Date of the call: choose today or later');
    const { complaintCallDays } = await OpsSettingsService.officeCallRules();
    const saved = await db.transaction(async (tx: any) => {
      const { row, claim } = await lockComplaint(tx, id);
      const { claimId } = row;
      if (row.status === 'sent' && row.sentOn === input.sentOn && row.contactId)
        return { claimId, contactId: row.contactId };
      if (row.status !== 'decided' || row.decision !== 'file') throw changed();
      if (!row.proofKind || !row.proofDocumentId)
        throw conflict(
          'Upload the proof first: without it the complaint does not count as sent.',
          'proof_missing'
        );
      if (!PROOF_OF_CHANNEL[input.channel].includes(row.proofKind))
        throw invalid('The proof on file does not fit the way it was sent');
      if (claim.submissionDate && input.sentOn < claim.submissionDate)
        throw invalid(
          'Date it was sent: it cannot be before the application was posted'
        );
      const office = officeOf(claim);
      const facts = [
        `Complaint sent ${input.channel === 'portal' ? 'by the DRV portal' : 'in writing'} on ${formatLongDate(input.sentOn)}`,
        office && `to ${office}`,
        input.officeReference && `(reference ${input.officeReference})`,
      ]
        .filter(Boolean)
        .join(' ');
      const [entry] = await tx
        .insert(clientContactLog)
        .values({
          claimId,
          contactDate: input.sentOn,
          loggedBy: actor.id,
          loggedByName: actor.email,
          channel: input.channel,
          type: 'complaint',
          // Callers read it: never the reason of the decision.
          outcome: contact.outcome?.trim() || facts,
          summaryEn: contact.summaryEn ?? null,
          updateWarranted: true,
          templateKey: 'M6A',
        })
        .returning();
      await tx
        .update(officeComplaints)
        .set({
          status: 'sent',
          office,
          officeReference: input.officeReference,
          channel: input.channel,
          sentOn: input.sentOn,
          sentRecordedBy: actor.id,
          sentRecordedAt: new Date(),
          contactId: entry.id,
          updatedAt: new Date(),
        })
        .where(eq(officeComplaints.id, id));

      // The review counts as done once it is due; before that it stays.
      const action = claim.nextOfficeAction as NextOfficeAction | null;
      if (
        action?.type === 'senior_review' &&
        action.status !== 'done' &&
        action.dueDate <= today
      ) {
        await tx
          .update(claimCase)
          .set({
            nextOfficeAction: {
              ...action,
              status: 'done',
              completedAt: new Date().toISOString(),
              contactLogId: entry.id,
            },
            updatedAt: new Date(),
          })
          .where(eq(claimCase.id, claimId));
        await syncCallTasks(tx, claimId, { actorId: actor.id });
      }

      // One call: what an earlier complaint still had open ends here.
      await closeComplaintWork(tx, claimId, {
        actorId: actor.id,
        reason: 'A newer complaint was sent',
      });
      let callDue: IsoDate | null = null;
      if (
        !ended(claim) &&
        !claim.decisionReceivedAt &&
        !claim.fundsReceivedAt
      ) {
        const usual = complaintCallDue(input.sentOn, complaintCallDays, today);
        callDue = input.callOn ?? usual;
        // The same limit as for moving it later.
        const far = callMoveProblem({
          manager: can(actor.role, 'complaints.decide'),
          today,
          from: usual,
          to: callDue,
          promised: claim.nextClientUpdateDue,
          reason: input.callReason,
        });
        if (far) throw new StaffTaskError(far.message, far.status, far.code);
        await insertTask(tx, {
          claimId,
          type: 'pension_office_call',
          title: COMPLAINT_CALL_TITLE,
          detail: `${facts}. Ask what is holding the case up and what the next step is, with a date.`,
          ownerId: await eligibleOwner(
            tx,
            'pension_office_call',
            row.decidedBy
          ),
          dueDate: callDue,
          dedupeKey: complaintCallKey(row.id),
          createdBy: row.decidedBy ?? actor.id,
          rule: 'complaint_sent',
        });
      }
      await audit(tx, claimId, 'sent', actor.id, {
        complaintId: id,
        ...input,
        office,
        contactId: entry.id,
        callDue,
      });
      await note(tx, claimId, actor.id, `${facts}. Proof on file.`);
      return { claimId, contactId: entry.id as string };
    });
    // Safe to repeat: a second save finishes a draft the first one missed.
    const taskId = await draft(saved.claimId, saved.contactId);
    return { contactId: saved.contactId, taskId };
  }

  /**
   * The entry "complaint" of the contact history: the same as recording it
   * under "Complaints", so it needs the decision and the proof as well.
   */
  static async fromContact(
    claimId: string,
    input: {
      contactDate: IsoDate;
      channel: string;
      outcome: string;
      summaryEn?: string | null;
    },
    actor: TaskViewer & { email: string }
  ): Promise<{ contactId: string; template: 'M6A'; taskId: string | null }> {
    const current = currentOf(await complaintsOf(db, claimId));
    if (current?.status !== 'decided' || current.decision !== 'file')
      throw conflict(
        'A manager has to decide on the complaint first, under “Complaints to the pension office” on the claim.',
        'decision_missing'
      );
    if (input.channel !== 'portal' && input.channel !== 'written')
      throw invalid('A complaint is sent by the portal or in writing');
    const saved = await this.recordSent(
      current.id,
      {
        sentOn: input.contactDate,
        channel: input.channel,
        officeReference: null,
        callOn: null,
        callReason: null,
      },
      actor,
      { outcome: input.outcome, summaryEn: input.summaryEn }
    );
    return { ...saved, template: 'M6A' };
  }

  /**
   * Takes a decision back, or a complaint recorded by mistake: its entry,
   * its call and the unsent draft go with it. Not once the client was told.
   */
  static async withdraw(
    id: string,
    input: { reason: string },
    actor: TaskViewer
  ): Promise<void> {
    const reason = input.reason.trim();
    if (!reason) throw invalid('Give the reason');
    await db.transaction(async (tx: any) => {
      const { row, claim } = await lockComplaint(tx, id);
      if (row.status === 'withdrawn') return;
      if (currentOf(await complaintsOf(tx, row.claimId))?.id !== id)
        throw conflict('A newer decision follows this one: it stays.');
      if (row.contactId)
        await this.takeBackDraft(tx, row, claim, row.contactId);
      await closeComplaintWork(
        tx,
        row.claimId,
        { actorId: actor.id, reason: `Complaint withdrawn: ${reason}` },
        id
      );
      await tx
        .update(officeComplaints)
        .set({
          status: 'withdrawn',
          contactId: null,
          withdrawnAt: new Date(),
          withdrawnBy: actor.id,
          withdrawnReason: reason,
          updatedAt: new Date(),
        })
        .where(eq(officeComplaints.id, id));
      if (row.contactId)
        await tx
          .delete(clientContactLog)
          .where(eq(clientContactLog.id, row.contactId));
      await audit(tx, row.claimId, 'withdrawn', actor.id, {
        complaintId: id,
        was: row.status,
        sentOn: row.sentOn,
        reason,
      });
      await note(
        tx,
        row.claimId,
        actor.id,
        `${
          row.status === 'sent'
            ? 'Complaint to the pension office was recorded by mistake'
            : 'Decision on a complaint to the pension office withdrawn'
        }. Reason: ${reason}`
      );
    });
  }

  /** The unsent text and the review the entry had finished. */
  private static async takeBackDraft(
    tx: any,
    row: OfficeComplaintRow,
    claim: ClaimCaseRow,
    contactId: string
  ): Promise<void> {
    // The review writes the same text with another cause.
    const about = or(
      eq(clientUpdateTasks.contactLogId, contactId),
      and(
        eq(clientUpdateTasks.claimId, row.claimId),
        eq(clientUpdateTasks.templateKey, 'M6A')
      )
    );
    const texts: { status: string; sentAt: Date | null }[] = await tx
      .select({
        status: clientUpdateTasks.status,
        sentAt: clientUpdateTasks.sentAt,
      })
      .from(clientUpdateTasks)
      .where(about)
      .for('update');
    const told = texts.some(
      (t) =>
        t.status === 'sending' ||
        (t.status === 'sent' && !!t.sentAt && t.sentAt >= row.sentRecordedAt!)
    );
    if (told)
      throw conflict(
        'The client was already told about this complaint, so it cannot be taken back.'
      );
    await tx
      .update(clientUpdateTasks)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(about, eq(clientUpdateTasks.status, 'open')));
    // The entry is deleted next.
    await tx
      .update(clientUpdateTasks)
      .set({ contactLogId: null })
      .where(eq(clientUpdateTasks.contactLogId, contactId));
    const action = claim.nextOfficeAction as NextOfficeAction | null;
    if (action?.contactLogId !== contactId || ended(claim)) return;
    const open: NextOfficeAction = { ...action, status: 'open' };
    delete open.completedAt;
    delete open.contactLogId;
    await tx
      .update(claimCase)
      .set({ nextOfficeAction: open, updatedAt: new Date() })
      .where(eq(claimCase.id, row.claimId));
  }
}
