/**
 * The identity step of an order that waits for its filing date (handover
 * v1.2 ch. 03, 03-10 to 03-13): the one invitation, the client's answer to
 * "Has anything changed?", the check of a reported change by staff, and the
 * link the client can have sent again.
 *
 *   When is the step open?   utils/identity-window-rules.ts, ./state.ts
 *   What does it say?        ./copy.ts
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  anyChange,
  berlinDay,
  invitationDue,
  manualInvitation,
  opensOn,
  type IdentityChanges,
  type IdentityPhase,
} from '../../utils/identity-window-rules';
import { logger, toErrorMeta } from '../../utils/logger';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimUrl, sendGprMail } from '../client-mails/gpr-mail';
import { OpsSettingsService } from '../ops-settings';
import { ORDER_FIRST } from '../orders';
import { isContactPaused } from '../payout-flow/readiness';
import type { IsoDate } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import {
  IDENTITY_WINDOW_COPY_VERSION,
  invitationMail,
  returnLinkMail,
} from './copy';
import {
  identityFacts,
  identityStepState,
  invitationAddress,
  type IdentityStepState,
} from './state';

export class IdentityWindowError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 429 | 502 = 409,
    readonly code?: string
  ) {
    super(message);
  }
}

type ClaimRow = typeof claimsTable.$inferSelect;
const ONGOING = ['submitted', 'processing'];

async function ownClaim(claimId: string, userId: string): Promise<ClaimRow> {
  const [row] = await db
    .select()
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
    .limit(1);
  if (!row) throw new IdentityWindowError('Claim not found', 404);
  return row;
}

/** A line in the claim's history and the audit log. */
async function record(
  tx: any,
  claim: Pick<ClaimRow, 'id' | 'workflowState' | 'status'>,
  by: { kind: 'user' | 'admin' | 'system'; userId: string | null },
  action: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  const state = claim.workflowState ?? claim.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId: claim.id,
    state,
    previousState: state,
    triggeredBy: by.kind,
    metadata: { action, ...details },
  });
  await tx.insert(auditLogs).values({
    userId: by.userId,
    action: `claim_${action}`,
    resource: 'claim',
    resourceId: claim.id,
    details,
  });
}

// ------------------------------------------------------- the staff task

const taskKey = (claimId: string) => `identity_change:${claimId}`;

/** The task for the missing certificate rests while a change is checked. */
async function syncReminders(
  tx: Executor,
  claimId: string,
  actorId: string | null,
  reason: string
): Promise<void> {
  // Loaded on use: that folder imports this file.
  const { syncReminderTasks } = await import('../client-reminders/follow-up');
  await syncReminderTasks(tx, claimId, { actorId, reason });
}

/** Open while a change the client reported is not checked. */
export function syncIdentityTask(
  exec: Executor,
  claimId: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  return guarded(exec, 'identity changes', { claimId }, async (tx) => {
    const [row] = await tx
      .select({ status: claimsTable.status, window: identityWindows })
      .from(claimsTable)
      .innerJoin(identityWindows, eq(identityWindows.claimId, claimsTable.id))
      .where(eq(claimsTable.id, claimId))
      .limit(1);
    const w = row?.window;
    if (
      !w?.changes ||
      w.checkedAt ||
      !w.answeredAt ||
      !ONGOING.includes(row.status ?? '')
    ) {
      await closeForSource(tx, { dedupeKeys: [taskKey(claimId)] }, by, 'done');
      return;
    }
    const what = [
      w.changes.residence && 'where they live',
      w.changes.citizenship && 'citizenship',
      w.changes.work && 'work',
    ].filter(Boolean);
    await openForSource(tx, {
      type: 'identity_change_review',
      dedupeKey: taskKey(claimId),
      source: { type: 'claim_identity', id: claimId },
      claimId,
      detail: `The client says something changed since the order: ${what.join(', ')}. The certificate is held back until this is checked.`,
      receivedAt: w.answeredAt,
      rule: 'identity_change_reported',
      actorId: by.actorId,
      reopenReason: by.reason,
    });
  });
}

// ------------------------------------------------------- the client

/** "Has anything changed?" Answered once per claim. */
export async function answerIdentityQuestions(
  claimId: string,
  userId: string,
  answer: IdentityChanges,
  now = new Date()
): Promise<void> {
  const claim = await ownClaim(claimId, userId);
  const state = await identityStepState(claim, now);
  if (state?.phase !== 'questions')
    throw new IdentityWindowError(
      'This question is not open any more. Please reload the page.',
      409,
      'not_open'
    );
  const changes = anyChange(answer)
    ? {
        residence: answer.residence,
        citizenship: answer.citizenship,
        work: answer.work,
        note: answer.note?.trim() || null,
      }
    : null;
  await db.transaction(async (tx: any) => {
    // Before anything is written: an approval or a release holds this lock
    // while it looks for an unchecked change.
    await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    // The second of two clicks changes nothing.
    const [saved] = await tx
      .update(identityWindows)
      .set({
        answeredAt: now,
        answeredFileFrom: state.facts.fileFrom,
        answersVersion: IDENTITY_WINDOW_COPY_VERSION,
        changes,
        checkedAt: null,
        checkedBy: null,
        checkNote: null,
      })
      .where(
        and(
          eq(identityWindows.claimId, claimId),
          isNull(identityWindows.answeredAt)
        )
      )
      .returning({ id: identityWindows.claimId });
    if (!saved) return;
    await tx
      .update(claimsTable)
      .set({
        lastCustomerActivityAt: now,
        // A form downloaded before the waiting is out of date.
        identityFormDownloadedAt: null,
      })
      .where(eq(claimsTable.id, claimId));
    await record(
      tx,
      claim,
      { kind: 'user', userId },
      changes ? 'identity_change_reported' : 'identity_no_change',
      changes
        ? {
            residence: changes.residence,
            citizenship: changes.citizenship,
            work: changes.work,
          }
        : {}
    );
    await syncIdentityTask(tx, claimId, {
      actorId: null,
      reason: 'The client reported another change',
    });
    await syncReminders(tx, claimId, null, 'The client answered');
  });
}

export const RESEND_WAIT_MINUTES = 10;
export const RESEND_MAX_PER_DAY = 3;
const HOUR = 3_600_000;

/** Null: may be sent now. */
export function resendRefusal(sentAt: string[], now: Date): string | null {
  const ages = sentAt.map((s) => now.getTime() - Date.parse(s));
  if (ages.some((ms) => ms < RESEND_WAIT_MINUTES * 60_000))
    return `We have just sent you this email. Please check your inbox and your spam folder, and try again in ${RESEND_WAIT_MINUTES} minutes.`;
  if (ages.filter((ms) => ms < 24 * HOUR).length >= RESEND_MAX_PER_DAY)
    return 'We have sent you this email several times today. Please check your spam folder or contact us.';
  return null;
}

async function clientOf(userId: string): Promise<string | null> {
  const [u] = await db
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);
  return u?.email ?? null;
}

/** "Resend email": the link to the step; signing in is still needed. */
export async function resendIdentityLink(
  claimId: string,
  userId: string,
  now = new Date()
): Promise<{ sentTo: string }> {
  const claim = await ownClaim(claimId, userId);
  const state = await identityStepState(claim, now);
  if (state?.phase !== 'open')
    throw new IdentityWindowError(
      'There is nothing to send for this claim right now.',
      409,
      'not_open'
    );
  const to = await clientOf(userId);
  if (!to) throw new IdentityWindowError('No email address on file', 409);
  const reserved = await reserveResend(claim, now);
  const sent = await sendGprMail(
    to,
    returnLinkMail({ firstName: claim.firstName, url: claimUrl(claimId) })
  ).catch(() => false);
  if (!sent) {
    await reserved.undo();
    throw new IdentityWindowError(
      'We could not send the email. Please try again later.',
      502
    );
  }
  await record(db, claim, { kind: 'user', userId }, 'identity_link_resent');
  return { sentTo: to };
}

/** Counted in the claim's history, so no order needs a new row for it. */
async function reserveResend(
  claim: ClaimRow,
  now: Date
): Promise<{ undo: () => Promise<void> }> {
  return db.transaction(async (tx: any) => {
    // One at a time per claim.
    await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claim.id))
      .for('update');
    const rows: { id: string; at: Date }[] = await tx
      .select({ id: claimWorkflowStates.id, at: claimWorkflowStates.createdAt })
      .from(claimWorkflowStates)
      .where(
        and(
          eq(claimWorkflowStates.claimId, claim.id),
          sql`${claimWorkflowStates.metadata}->>'action' = 'identity_link_requested'`
        )
      )
      .orderBy(desc(claimWorkflowStates.createdAt))
      .limit(10);
    const refusal = resendRefusal(
      rows.map((r) => r.at.toISOString()),
      now
    );
    if (refusal) throw new IdentityWindowError(refusal, 429, 'too_many');
    const state = claim.workflowState ?? claim.status ?? 'submitted';
    const [row] = await tx
      .insert(claimWorkflowStates)
      .values({
        claimId: claim.id,
        state,
        previousState: state,
        triggeredBy: 'user',
        metadata: { action: 'identity_link_requested' },
        createdAt: now,
      })
      .returning({ id: claimWorkflowStates.id });
    return {
      undo: async () => {
        await db
          .delete(claimWorkflowStates)
          .where(eq(claimWorkflowStates.id, row.id));
      },
    };
  });
}

// ------------------------------------------------------- staff

export interface IdentityAdminState {
  /** Null: no identity step to show (not ordered, ended, or done). */
  phase: IdentityPhase | null;
  fileFrom: IsoDate | null;
  opensOn: IsoDate | null;
  invitedAt: string | null;
  /** "Send the invitation again": now, once the step opens, or not at all. */
  sendAgain: 'now' | 'later' | null;
  answeredAt: string | null;
  changes: IdentityChanges | null;
  checkedAt: string | null;
  checkedBy: string | null;
  checkNote: string | null;
}

export async function identityAdminState(
  claimId: string
): Promise<IdentityAdminState> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new IdentityWindowError('Claim not found', 404);
  const state = await identityStepState(claim);
  const facts = await identityFacts(claimId);
  const w = facts?.window
    ? (
        await db
          .select()
          .from(identityWindows)
          .where(eq(identityWindows.claimId, claimId))
          .limit(1)
      )[0]
    : null;
  const [who] = w?.checkedBy
    ? await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, w.checkedBy))
        .limit(1)
    : [];
  return {
    phase: state?.phase ?? null,
    fileFrom: claim.fileFrom,
    opensOn:
      state && facts?.window?.waited && facts.fileFrom
        ? opensOn(facts.fileFrom, facts.windowDays)
        : null,
    invitedAt: w?.invitedAt?.toISOString() ?? null,
    sendAgain: state && manualInvitation(state.facts),
    answeredAt: w?.answeredAt?.toISOString() ?? null,
    changes: w?.changes ?? null,
    checkedAt: w?.checkedAt?.toISOString() ?? null,
    checkedBy: who?.email ?? null,
    checkNote: w?.checkNote ?? null,
  };
}

/**
 * Staff checked the reported change and corrected the claim and its filing
 * date where needed: the client gets a current certificate. With `notify`
 * they are told by e-mail, if the step is open now.
 */
export async function resolveIdentityChange(
  claimId: string,
  staffId: string,
  input: { note: string; notify: boolean },
  now = new Date()
): Promise<{ notified: boolean }> {
  const note = input.note.trim();
  if (!note) throw new IdentityWindowError('Write what you checked', 400);
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new IdentityWindowError('Claim not found', 404);
  await db.transaction(async (tx: any) => {
    // The claim before the window, as everywhere: a new filing date does the
    // same at the same time.
    await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    const [saved] = await tx
      .update(identityWindows)
      .set({ checkedAt: now, checkedBy: staffId, checkNote: note })
      .where(
        and(
          eq(identityWindows.claimId, claimId),
          isNotNull(identityWindows.changes),
          isNull(identityWindows.checkedAt)
        )
      )
      .returning({ id: identityWindows.claimId });
    if (!saved)
      throw new IdentityWindowError(
        'No reported change is waiting for a check. Reload the page.'
      );
    await tx
      .update(claimsTable)
      .set({ identityFormDownloadedAt: null })
      .where(eq(claimsTable.id, claimId));
    await record(
      tx,
      claim,
      { kind: 'admin', userId: staffId },
      'identity_change_checked',
      { note }
    );
    await syncIdentityTask(tx, claimId, {
      actorId: staffId,
      reason: 'Reported changes checked',
    });
    await syncReminders(tx, claimId, staffId, 'Reported changes checked');
  });
  if (!input.notify) return { notified: false };
  const state = await identityStepState(claim, now);
  const to = await clientOf(claim.userId);
  if (state?.phase !== 'open' || !to) return { notified: false };
  return {
    notified: await sendGprMail(
      to,
      returnLinkMail({ firstName: claim.firstName, url: claimUrl(claimId) })
    ).catch(() => false),
  };
}

// ------------------------------------------------------- the invitation

/** An open request to a manager whether the claim is eligible at all. */
async function eligibilityAsked(
  claimId: string,
  exec: Pick<typeof db, 'select'>
): Promise<boolean> {
  const [last] = await exec
    .select({ kind: eligibilityDecisions.kind })
    .from(eligibilityDecisions)
    .where(eq(eligibilityDecisions.claimId, claimId))
    .orderBy(desc(eligibilityDecisions.createdAt))
    .limit(1);
  return last?.kind === 'requested';
}

/** Not while the claim is held or staff paused contact: a later run asks again. */
export async function onHold(
  claim: ClaimRow,
  today: IsoDate,
  exec: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  return (
    !!claim.submissionHold ||
    isContactPaused(claim, today) ||
    (await eligibilityAsked(claim.id, exec))
  );
}

/**
 * The sending is written down first, so two at once send one e-mail; a
 * failed one is taken back.
 */
async function sendInvitation(
  claim: ClaimRow,
  state: IdentityStepState,
  to: string,
  now: Date,
  by: Parameters<typeof record>[2],
  reason?: string
): Promise<'sent' | 'failed' | 'taken'> {
  const { fileFrom } = state.facts;
  const w = state.facts.window!;
  const [mine] = await db
    .update(identityWindows)
    .set({ invitedAt: now, invitedFileFrom: fileFrom })
    .where(
      and(
        eq(identityWindows.claimId, claim.id),
        w.invitedAt
          ? eq(identityWindows.invitedAt, w.invitedAt)
          : isNull(identityWindows.invitedAt)
      )
    )
    .returning({ id: identityWindows.claimId });
  if (!mine) return 'taken';
  const ok = await sendGprMail(
    to,
    invitationMail({
      firstName: claim.firstName,
      // Today when the date is cleared: it can be filed at once.
      fileFrom: fileFrom ?? berlinDay(now),
      url: claimUrl(claim.id),
    })
  ).catch(() => false);
  if (!ok) {
    await db
      .update(identityWindows)
      .set({ invitedAt: w.invitedAt, invitedFileFrom: w.invitedFileFrom })
      .where(eq(identityWindows.claimId, claim.id));
    return 'failed';
  }
  await record(
    db,
    claim,
    by,
    reason ? 'identity_invitation_sent_again' : 'identity_invitation_sent',
    {
      fileFrom,
      version: IDENTITY_WINDOW_COPY_VERSION,
      ...(reason && { reason }),
    }
  );
  return 'sent';
}

/** Staff send it once more, the only way to a second one; see the reason. */
export async function sendInvitationAgain(
  claimId: string,
  staffId: string,
  input: { reason: string },
  now = new Date()
): Promise<void> {
  const reason = input.reason.trim();
  if (!reason) throw new IdentityWindowError('Write why it is sent again', 400);
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw new IdentityWindowError('Claim not found', 404);
  const state = await identityStepState(claim, now);
  if (!state || manualInvitation(state.facts) !== 'now')
    throw new IdentityWindowError(
      'The invitation cannot be sent again now. Reload the page.'
    );
  const last = state.facts.window?.invitedAt?.getTime() ?? 0;
  if (now.getTime() - last < RESEND_WAIT_MINUTES * 60_000)
    throw new IdentityWindowError(
      `The invitation was sent less than ${RESEND_WAIT_MINUTES} minutes ago.`,
      429
    );
  if (await onHold(claim, berlinDay(now)))
    throw new IdentityWindowError(
      'The claim or the contact with this client is on hold.'
    );
  const to = await invitationAddress(claimId);
  if (!to)
    throw new IdentityWindowError(
      'No e-mail may be sent: the account is deleted or there is a privacy request.'
    );
  const outcome = await sendInvitation(
    claim,
    state,
    to,
    now,
    { kind: 'admin', userId: staffId },
    reason
  );
  if (outcome === 'taken')
    throw new IdentityWindowError(
      'The invitation has just been sent. Reload the page.'
    );
  if (outcome === 'failed')
    throw new IdentityWindowError(
      'The e-mail could not be sent. Try again later.',
      502
    );
}

/**
 * Daily: "It's time to prepare your claim", once per claim. A
 * failed one is tried on the next day.
 */
export async function sendIdentityInvitations(
  now = new Date()
): Promise<{ sent: number; failed: number }> {
  const result = { sent: 0, failed: 0 };
  const { invitationStartsOn } = await OpsSettingsService.identityWindow();
  if (!invitationStartsOn) return result;
  const today = berlinDay(now);
  const rows: ClaimRow[] = await whenTableExists(
    async () =>
      (
        await db
          .select({ claim: claimsTable })
          .from(claimsTable)
          .innerJoin(
            identityWindows,
            eq(identityWindows.claimId, claimsTable.id)
          )
          .where(
            and(
              eq(claimsTable.orderFlow, ORDER_FIRST),
              inArray(claimsTable.status, ONGOING),
              eq(identityWindows.waited, true)
            )
          )
      ).map((r: { claim: ClaimRow }) => r.claim),
    []
  );
  for (const claim of rows) {
    try {
      const state = await identityStepState(claim, now);
      if (!state || !invitationDue(state.facts, invitationStartsOn)) continue;
      if (await onHold(claim, today)) continue;
      const to = await invitationAddress(claim.id);
      if (!to) continue;
      const outcome = await sendInvitation(claim, state, to, now, {
        kind: 'system',
        userId: null,
      });
      if (outcome === 'sent') result.sent++;
      if (outcome === 'failed') result.failed++;
    } catch (error) {
      result.failed++;
      logger.error('Identity invitation failed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
  }
  return result;
}
