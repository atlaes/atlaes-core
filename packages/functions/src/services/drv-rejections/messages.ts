/**
 * Explaining a recorded rejection to the client (launch task 95): a case
 * manager writes the draft from the record (./texts.ts), edits it and sends
 * it. Nothing sends it by itself. With the e-mail, the text, the pension
 * office's file and the next step appear in the account together
 * (./published.ts); before that the client sees nothing.
 *
 * draft → sending → sent. An e-mail that failed goes back to the same
 * draft. When nobody knows whether it went out it stays `sending` until a
 * person says so (`settle`), so no client gets it twice.
 */

import { and, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimWorkflowStates, claimsTable } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import {
  drvRejectionMessages as messages,
  drvRejections,
  type DrvRejectionMessageRow,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { REASON_LABELS } from '../../utils/rejections';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { accountUrl } from '../client-updates';
import { claimCase, WITHDRAWAL_HELD } from '../client-updates/case-columns';
import {
  mailClientUpdate,
  requireNotHeld,
  updatesHeld,
} from '../client-updates/withdrawal-hold';
import { formatLongDate } from '../client-updates/schedule';
import { invalidLinks, staleDates } from '../client-updates/send-checks';
import { checkBeforeSend } from '../client-updates/templates';
import {
  activeRequests,
  clientHasSomethingToDo,
  lockClaim,
} from '../client-requests/store';
import { EligibilityDecisionsService } from '../eligibility-decisions';
import { answeredRejections } from '../filings';
import { clientReplyTo } from '../mail-brand';
import { OpsSettingsService } from '../ops-settings';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import {
  isObjectionKind,
  isPending,
  objectionOf,
  objectionProblem,
  takenBackAt,
  untrueReason,
  endedObjections,
} from '../objections/state';
import { NOT_CHOSEN, refilingObjections } from '../filings/rejections';
import { refreshObjection } from '../objections/tasks';
import { StaffRolesService } from '../staff-roles';
import { StaffTaskError } from '../staff-tasks';
import {
  RejectionsService,
  STUCK_AFTER_MS,
  conflict,
  invalid,
  openRequestsOf,
  mustBeAble,
  type RejectionView,
} from './index';
import { syncHeldMessages } from './held-message';
import { lockRejection, logEvent } from './tasks';
import {
  BUTTON_LABEL,
  MESSAGE_TEXTS,
  TEXT_VERSION,
  kindFits,
  messageKind,
  saysNothingToDo,
  writeMessage,
  type MessageKind,
} from './texts';

export interface MessageEdit {
  version: number;
  subject: string;
  body: string;
  accountHeading: string;
  accountBody: string;
  promisedDate: IsoDate | null;
}

export interface SendResult {
  rejection: RejectionView;
  sent: boolean;
  /** What to correct, or what failed after the sending. */
  problems: string[];
}

async function recorded(id: string, exec: any = db): Promise<DrvRejectionRow> {
  const [row] = await exec
    .select()
    .from(drvRejections)
    .where(eq(drvRejections.id, id))
    .limit(1);
  if (!row) throw new StaffTaskError('Rejection not found', 404);
  if (row.state !== 'recorded' || !row.claimId)
    throw conflict('Record the rejection first', 'not_recorded');
  return row;
}

async function current(
  id: string,
  exec: any = db
): Promise<DrvRejectionMessageRow | null> {
  const [row] = await exec
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.rejectionId, id),
        inArray(messages.status, ['draft', 'sending'])
      )
    )
    .limit(1);
  return row ?? null;
}

/** Once the objection ended without a decision, the rest decides. */
const kindOf = async (r: DrvRejectionRow): Promise<MessageKind> =>
  messageKind({
    reason: r.reason!,
    nextAction: r.nextAction!,
    disposition: (await endedObjections([r.id])).size ? null : r.disposition,
  });

async function claimOf(claimId: string) {
  const [row] = await db
    .select({ claim: claimsTable, email: users.email })
    .from(claimsTable)
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!row) throw new StaffTaskError('Claim not found', 404);
  return row as {
    claim: typeof claimsTable.$inferSelect;
    email: string | null;
  };
}

const written = (d: IsoDate | null) => (d ? formatLongDate(d) : null);

/**
 * While something is asked of the client, the text has to name it. A person
 * confirms that for the requests they saw; a newer one needs a new look.
 */
async function unnamedRequest(
  claimId: string,
  named: string[],
  exec: any = db
): Promise<string | null> {
  const open = openRequestsOf(await activeRequests(claimId, exec));
  return open.some((r) => !named.includes(r.key))
    ? 'A request to the client is open: read it below, and confirm that the text names what the client still has to do'
    : null;
}

/** What has to be right before the client reads it. */
async function problemsOf(
  row: DrvRejectionRow,
  m: DrvRejectionMessageRow,
  to: string | null,
  expectedTo: string | null
): Promise<string[]> {
  const out: string[] = [];
  const kind = m.kind as MessageKind;
  const today = todayBerlin();
  if ((await answeredRejections([row.claimId!])).has(row.id))
    out.push(
      'The application was filed again after this rejection: the text would announce what is over'
    );
  if (m.rejectionVersion !== row.version)
    out.push(
      'The record of the rejection changed since this was written: check the text and save it again'
    );
  if (!kindFits(kind, await kindOf(row)))
    out.push('The next step is another one now: write the message again');
  if (!m.documentId || m.documentId !== row.documentId)
    out.push('The file with the decision is missing or was replaced');
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to))
    out.push('The client has no valid e-mail address');
  else if (expectedTo && expectedTo.toLowerCase() !== to.toLowerCase())
    out.push(`The client's e-mail address has changed to ${to}: check it`);

  const all = [m.subject, m.body, m.accountHeading, m.accountBody];
  if (all.some((s) => !s.trim())) out.push('A text is empty');
  const busy = await clientHasSomethingToDo(row.claimId!);
  for (const [subject, body] of [
    [m.subject, m.body],
    [m.accountHeading, m.accountBody],
  ])
    out.push(
      ...checkBeforeSend({ subject, body, customerTaskOpen: busy }).problems
    );
  if (busy && all.some(saysNothingToDo))
    out.push(
      'The text says there is nothing to do while a request to the client is open: write the message again, or correct the text'
    );
  const promises = MESSAGE_TEXTS[kind].promise;
  if (promises && !m.promisedDate)
    out.push('Enter the day the client hears from us again');
  if (m.promisedDate) {
    if (m.promisedDate < today)
      out.push('The day the client hears from us again has passed');
    if (!m.body.includes(formatLongDate(m.promisedDate)))
      out.push(
        `The e-mail does not name the promised day (${formatLongDate(m.promisedDate)})`
      );
  }
  if (kind === 'waiting_period') {
    const date = formatLongDate(row.resubmitFrom!);
    if (
      !m.body.includes(date) ||
      !`${m.accountHeading}\n${m.accountBody}`.includes(date)
    )
      out.push(`E-mail and account have to name the checked date (${date})`);
    // It announces a second application, which may not go out now. That
    // nobody chose about an objection yet does not hold the explanation.
    for (const why of await refilingObjections(row.claimId!))
      if (why !== NOT_CHOSEN)
        out.push(`The text announces a new application. ${why}`);
  }
  for (const date of staleDates(m.body, today))
    out.push(`The text still announces ${date}, which has passed`);
  if (!m.body.includes(accountUrl()))
    out.push("The link to the client's account is missing");
  for (const link of invalidLinks(m.body, accountUrl()))
    out.push(`Invalid link: ${link}`);
  const objection = await objectionProblem(row, kind);
  if (objection) out.push(objection);
  return [...new Set(out)];
}

/** Once W1 is out, an objection that goes on is told with W2. */
async function nextKind(row: DrvRejectionRow): Promise<MessageKind> {
  const fitting = await kindOf(row);
  if (fitting !== 'objection_submitted') return fitting;
  const o = await objectionOf(row.id);
  if (o?.state === 'resolved')
    throw conflict(
      'The outcome of the objection is recorded: record the new decision from its letter and write from there.',
      'objection_resolved'
    );
  const untrue = await untrueReason(row, fitting);
  if (untrue) throw conflict(untrue, 'objection_decided');
  if (!isPending(o, row)) return fitting;
  const since = await takenBackAt(row.id);
  const [sent] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.rejectionId, row.id),
        eq(messages.kind, fitting),
        eq(messages.status, 'sent'),
        since ? gt(messages.sentAt, since) : undefined
      )
    )
    .limit(1);
  return sent ? 'objection_pending' : fitting;
}

/**
 * W1 or W2 that is no longer true is taken out of the way, so nobody can
 * send it. Returns why. The claim and the rejection are locked.
 */
async function outdate(
  tx: any,
  row: DrvRejectionRow,
  draft: DrvRejectionMessageRow,
  actorId: string
): Promise<string | null> {
  const why = await untrueReason(row, draft.kind, tx);
  if (!why) return null;
  const [marked] = await tx
    .update(messages)
    .set({ status: 'outdated', lastError: why, updatedAt: new Date() })
    .where(and(eq(messages.id, draft.id), eq(messages.status, 'draft')))
    .returning({ id: messages.id });
  if (marked)
    await logEvent(tx, row.id, 'message_outdated', actorId, {
      messageId: draft.id,
      kind: draft.kind,
      why,
    });
  return why;
}

/** The manager who approved the closing; the closing is theirs. */
async function closingProblem(row: DrvRejectionRow): Promise<string | null> {
  const { claim } = await claimOf(row.claimId!);
  if (claim.status === 'rejected') return null;
  if (!['submitted', 'processing'].includes(claim.status ?? ''))
    return 'The claim is not open, so it cannot be closed with this message';
  if (!claim.lawFirmSubmittedAt && !claim.submissionDispatchedAt)
    return 'The claim shows no posted application. Enter when it was posted first.';
  const role =
    row.closingApprovedBy &&
    (await StaffRolesService.staffRole(row.closingApprovedBy));
  return role && can(role, 'claims.decide')
    ? null
    : 'A manager has to approve the closing: record the rejection again';
}

export class RejectionMessagesService {
  /** Writes the draft from the record; an older draft is replaced. */
  static async write(
    id: string,
    input: { promisedDate: IsoDate | null },
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'customer.contact');
    const row = await recorded(id);
    const kind = await nextKind(row);
    if (await updatesHeld(row.claimId!))
      await syncHeldMessages(row.claimId!, actor.id, { rejectionId: id, kind });
    await this.draft(id, { ...input, kind }, actor.id, true);
    return this.view(id);
  }

  /**
   * The platform writes the draft that is due for an objection
   * (services/objections); one that is there already stays, unless it is to
   * be replaced. None while a contract withdrawal is undecided.
   */
  static async prepare(
    id: string,
    input: { kind: MessageKind; promisedDate: IsoDate },
    actorId: string | null,
    replace = false
  ): Promise<boolean> {
    const { claimId } = await recorded(id);
    if (await updatesHeld(claimId!)) {
      await syncHeldMessages(claimId!, actorId);
      return false;
    }
    return this.draft(id, input, actorId, replace);
  }

  private static async draft(
    id: string,
    input: { kind: MessageKind; promisedDate: IsoDate | null },
    actorId: string | null,
    replace: boolean
  ): Promise<boolean> {
    const shown = await recorded(id);
    const { claim } = await claimOf(shown.claimId!);
    const { caseTeamName } = await OpsSettingsService.payoutSigner();
    const somethingToDo = await clientHasSomethingToDo(claim.id);
    const { kind } = input;
    const stored = await db.transaction(async (tx: any) => {
      const row = await lockRejection(tx, { id });
      if (!row || row.version !== shown.version || row.state !== 'recorded')
        throw conflict('The record changed. Reload the page.', 'changed');
      await requireNotHeld(claim.id, tx);
      const open = await current(id, tx);
      if (!replace && (open || !isPending(await objectionOf(id, tx), row)))
        return false;
      if (open?.status === 'sending')
        throw conflict('The message is being sent.', 'being_sent');
      if (open)
        await tx
          .update(messages)
          .set({ status: 'replaced', updatedAt: new Date() })
          .where(eq(messages.id, open.id));
      await tx.insert(messages).values({
        rejectionId: id,
        claimId: claim.id,
        rejectionVersion: row.version,
        kind,
        textVersion: TEXT_VERSION,
        ...writeMessage(kind, {
          firstName: claim.firstName?.trim() || null,
          reason: row.reason!,
          resubmitFrom: written(row.resubmitFrom),
          promisedDate: written(input.promisedDate),
          objectionFiledOn: written(row.objectionFiledOn),
          needed: row.neededFromClient,
          somethingToDo,
          accountUrl: accountUrl(),
          signOff: caseTeamName,
        }),
        promisedDate: input.promisedDate,
        documentId: row.documentId,
        closesClaim: MESSAGE_TEXTS[kind].status === 'closed',
        createdBy: actorId,
      });
      await logEvent(tx, id, 'message_written', actorId, { kind });
      return true;
    });
    await refreshObjection(
      db,
      { rejectionId: id },
      { actorId, reason: 'The draft was written' }
    );
    return stored;
  }

  static async edit(
    id: string,
    input: MessageEdit,
    actor: TaskViewer
  ): Promise<RejectionView> {
    mustBeAble(actor, 'customer.contact');
    const { version, ...values } = input;
    await db.transaction(async (tx: any) => {
      const row = await lockRejection(tx, { id });
      const open = row && (await current(id, tx));
      this.refuseChanged(open, version);
      await tx
        .update(messages)
        .set({
          ...values,
          version: version + 1,
          rejectionVersion: row!.version,
          documentId: row!.documentId,
          updatedAt: new Date(),
        })
        .where(eq(messages.id, open!.id));
    });
    return this.view(id);
  }

  private static refuseChanged(
    open: DrvRejectionMessageRow | null,
    version: number
  ): void {
    if (!open) throw conflict('There is no draft. Reload the page.', 'changed');
    if (open.status === 'sending')
      throw conflict('The message is being sent.', 'being_sent');
    if (open.version !== version)
      throw conflict(
        'Somebody changed the draft in the meantime. Reload and read it again.',
        'changed'
      );
  }

  static async send(
    id: string,
    input: {
      version: number;
      expectedTo: string | null;
      /** Keys of the open requests the sender confirmed the text names. */
      namedRequests: string[];
    },
    actor: TaskViewer
  ): Promise<SendResult> {
    mustBeAble(actor, 'customer.contact');
    const row = await recorded(id);
    const draft = await current(id);
    this.refuseChanged(draft, input.version);
    const refused = async (why: string[]): Promise<SendResult> => ({
      rejection: await this.view(id),
      sent: false,
      problems: why,
    });
    // Before anything that takes a draft out of the way.
    if (await updatesHeld(row.claimId!)) {
      await syncHeldMessages(row.claimId!, actor.id);
      return refused([WITHDRAWAL_HELD]);
    }
    const refusedAsOutdated = async (why: string): Promise<SendResult> => {
      await refreshObjection(
        db,
        { rejectionId: id },
        { actorId: actor.id, reason: 'The draft is out of date' }
      );
      return { rejection: await this.view(id), sent: false, problems: [why] };
    };
    if (isObjectionKind(draft!.kind)) {
      const why: string | null = await db.transaction(async (tx: any) => {
        await lockClaim(tx, row.claimId!);
        const now = await lockRejection(tx, { id });
        return now && outdate(tx, now, draft!, actor.id);
      });
      if (why) return refusedAsOutdated(why);
    }
    const { email: to } = await claimOf(row.claimId!);
    const problems = await problemsOf(row, draft!, to, input.expectedTo);
    const closing = draft!.closesClaim ? await closingProblem(row) : null;
    if (closing) problems.push(closing);
    const unnamed = await unnamedRequest(row.claimId!, input.namedRequests);
    if (unnamed) problems.push(unnamed);
    if (problems.length) return refused(problems);

    const { senderName } = await OpsSettingsService.payoutSigner();
    // Taken by one sender, from exactly the text and record checked above.
    let outdated = null as string | null;
    const taken: DrvRejectionMessageRow | string | null = await db.transaction(
      async (tx: any) => {
        // Requests are opened under this lock, so none slips in between.
        await lockClaim(tx, row.claimId!);
        const late = await unnamedRequest(
          row.claimId!,
          input.namedRequests,
          tx
        );
        if (late) return late;
        const now = await lockRejection(tx, { id });
        if (now?.version !== row.version) return null;
        // A decision or a letter may have come in since the check above.
        outdated = await outdate(tx, now, draft!, actor.id);
        if (outdated) return outdated;
        const problem = await objectionProblem(now, draft!.kind, tx);
        if (problem) return problem;
        const [m] = await tx
          .update(messages)
          .set({
            status: 'sending',
            sendingAt: new Date(),
            sentTo: to,
            sentBy: actor.id,
            lastError: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(messages.id, draft!.id),
              eq(messages.status, 'draft'),
              eq(messages.version, input.version)
            )
          )
          .returning();
        return m ?? null;
      }
    );
    if (outdated) return refusedAsOutdated(outdated);
    if (typeof taken === 'string') return refused([taken]);
    if (!taken)
      throw conflict(
        'This changed while it was being sent. Reload and check again.',
        'changed'
      );
    const { sent: ok, held } = await mailClientUpdate(row.claimId!, {
      to: to!,
      subject: taken.subject,
      paragraphs: taken.body.split(/\n\n/),
      button: { label: BUTTON_LABEL, url: accountUrl() },
      fromName: senderName,
      replyTo: clientReplyTo(null, 'gpr'),
    });
    if (held) {
      await this.backToDraft(taken, WITHDRAWAL_HELD);
      await syncHeldMessages(row.claimId!, actor.id);
      return refused([WITHDRAWAL_HELD]);
    }
    if (!ok) {
      await this.backToDraft(taken, 'The e-mail could not be sent');
      return {
        rejection: await this.view(id),
        sent: false,
        problems: [
          'The e-mail could not be sent. The client sees nothing yet; try again.',
        ],
      };
    }
    return this.publish(row, taken, actor);
  }

  /** A send that was interrupted: a person checked whether it went out. */
  static async settle(
    id: string,
    input: { delivered: boolean },
    actor: TaskViewer
  ): Promise<SendResult> {
    mustBeAble(actor, 'customer.contact');
    const row = await recorded(id);
    const open = await current(id);
    if (open?.status !== 'sending')
      throw conflict('No message is waiting for this answer.', 'changed');
    if (Date.now() - (open.sendingAt?.getTime() ?? 0) < STUCK_AFTER_MS)
      throw conflict('It is still being sent. Wait two minutes.', 'being_sent');
    if (input.delivered) return this.publish(row, open, actor);
    await this.backToDraft(
      open,
      'It was checked that the e-mail did not go out'
    );
    return { rejection: await this.view(id), sent: false, problems: [] };
  }

  private static async backToDraft(
    m: DrvRejectionMessageRow,
    lastError: string
  ): Promise<void> {
    await db
      .update(messages)
      .set({
        status: 'draft',
        lastError,
        sendingAt: null,
        sentTo: null,
        sentBy: null,
        updatedAt: new Date(),
      })
      .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')));
  }

  /** The e-mail is out: everything becomes visible in one step, once. */
  private static async publish(
    row: DrvRejectionRow,
    m: DrvRejectionMessageRow,
    actor: TaskViewer
  ): Promise<SendResult> {
    const claimId = row.claimId!;
    const problems: string[] = [];
    await db.transaction(async (tx: any) => {
      const sentAt = m.sendingAt ?? new Date();
      const [mine] = await tx
        .update(messages)
        .set({ status: 'sent', sentAt, updatedAt: new Date() })
        .where(and(eq(messages.id, m.id), eq(messages.status, 'sending')))
        .returning({ id: messages.id });
      if (!mine) return;
      const { teamName } = await OpsSettingsService.payoutSigner();
      const [copy] = await tx
        .insert(clientUpdateTasks)
        .values({
          claimId,
          kind: 'client_update_draft',
          trigger: 'rejection',
          assignedTo: teamName,
          dueDate: todayBerlin(sentAt),
          draftSubject: m.subject,
          draftBody: m.body,
          status: 'sent',
          sentAt,
          sentBy: m.sentBy,
          sentSubject: m.subject,
          sentBody: m.body,
          promisedUpdateDate: m.promisedDate,
        })
        .returning({ id: clientUpdateTasks.id });
      await tx
        .update(messages)
        .set({ clientUpdateTaskId: copy.id })
        .where(eq(messages.id, m.id));
      await tx
        .update(claimCase)
        .set({
          lastClientUpdateSent: todayBerlin(sentAt),
          nextClientUpdateDue: m.promisedDate,
          updatedAt: new Date(),
        })
        .where(eq(claimCase.id, claimId));
      const [claim] = await tx
        .select({ workflowState: claimsTable.workflowState })
        .from(claimsTable)
        .where(eq(claimsTable.id, claimId));
      await tx.insert(claimWorkflowStates).values({
        claimId,
        state: claim?.workflowState ?? 'submitted',
        previousState: claim?.workflowState ?? null,
        triggeredBy: 'admin',
        metadata: {
          type: 'client_update',
          taskId: copy.id,
          template: 'rejection',
          subject: m.subject,
          to: m.sentTo,
          promisedUpdateDate: m.promisedDate,
          adminUserId: m.sentBy,
        },
        createdAt: new Date(),
      });
      const details = {
        messageId: m.id,
        kind: m.kind,
        textVersion: m.textVersion,
      };
      await logEvent(tx, row.id, 'message_sent', actor.id, details);
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'drv_rejection_message_sent',
        resource: 'claim',
        resourceId: claimId,
        details: { rejectionId: row.id, ...details },
      });
    });
    await refreshObjection(
      db,
      { rejectionId: row.id },
      { actorId: actor.id, reason: 'The client was told' }
    );
    await syncHeldMessages(claimId, actor.id);
    if (m.closesClaim) {
      const problem = await this.close(row);
      if (problem) problems.push(problem);
    }
    return { rejection: await this.view(row.id), sent: true, problems };
  }

  /** The approved closing, in the name of the manager who approved it. */
  private static async close(row: DrvRejectionRow): Promise<string | null> {
    const failed = (why: string) =>
      `The client was told, but the claim is still open: ${why}. A manager can close it under Eligibility.`;
    const problem = await closingProblem(row);
    if (problem) return failed(problem);
    const { claim } = await claimOf(row.claimId!);
    if (claim.status === 'rejected') return null;
    const id = row.closingApprovedBy!;
    const role = (await StaffRolesService.staffRole(id))!;
    try {
      await EligibilityDecisionsService.decide(
        claim.id,
        {
          outcome: 'closed_office_rejection',
          reason: [`${REASON_LABELS[row.reason!]}.`, row.reasonNote]
            .filter(Boolean)
            .join(' '),
          confirmed: true,
        },
        { id, role }
      );
      return null;
    } catch (error) {
      logger.error('Closing after the rejection message failed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
      return failed(
        error instanceof StaffTaskError ? error.message : 'the closing failed'
      );
    }
  }

  private static async view(id: string): Promise<RejectionView> {
    const rows = await db
      .select()
      .from(drvRejections)
      .where(eq(drvRejections.id, id));
    const [view] = await RejectionsService.views(rows);
    if (!view) throw invalid('Rejection not found');
    return view;
  }
}
