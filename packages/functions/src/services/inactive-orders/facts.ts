/**
 * What the platform knows about an order the client left unanswered. Read
 * only. Everything comes from where it is recorded, so orders older than
 * the reminders and than this check are counted from their real days:
 *
 *   owed since     day zero of the reminder sequences (order, invitation or
 *                  request), and the day any other open request was made
 *   last answer    claims.last_customer_activity_at and what the client did
 *                  on a request
 *   stops          holds, pauses, objections, eligibility checks, the wait
 *                  for the filing day
 *   reminders      e-mails of the sequences the mail service accepted
 */
import { and, asc, eq, inArray, isNotNull, max, or, sql } from 'drizzle-orm';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import {
  clientRequestEvents,
  clientRequests,
} from '../../drizzle/schema/client-requests';
import { correctionHolds } from '../../drizzle/schema/correction-holds';
import {
  clientReminderItems,
  clientReminderMessageItems,
  clientReminderMessages,
} from '../../drizzle/schema/document-reminders';
import { drvObjections } from '../../drizzle/schema/drv-objections';
import { drvRejections } from '../../drizzle/schema/drv-rejections';
import { eligibilityDecisions } from '../../drizzle/schema/eligibility-decisions';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  berlinDay,
  identityPhase,
  opensOn,
} from '../../utils/identity-window-rules';
import type {
  InactiveFacts,
  Owed,
  Stop,
} from '../../utils/inactive-order-rules';
import { addMonthsIso } from '../../utils/retention-rules';
import { endedState } from '../claim-ended';
import { labelOf, subjectOf } from '../client-reminders/evidence';
import { REMINDER_KINDS } from '../client-reminders/kinds';
import { objectionPending } from '../client-reminders/stops';
import type { ClaimRow } from '../client-reminders/types';
import { openCorrectionHold } from '../correction-hold-state';
import { onHold } from '../identity-window';
import { identityFacts } from '../identity-window/state';
import { addDaysIso, type IsoDate } from '../payout-flow/deadlines';

/** An ordered GPR claim that goes on. */
const ongoing = and(
  eq(claimsTable.caseType, 'drv_refund'),
  sql`coalesce(${claimsTable.status}, 'draft') <> 'draft'`,
  sql`${endedState} is null`,
  sql`not exists (select 1 from ${users} where ${users.id} = ${claimsTable.userId} and ${users.deletedAt} is not null)`
);

/** Orders without a sign of life for so long; the rest needs no look. */
export async function quietClaims(
  months: number,
  today: IsoDate
): Promise<string[]> {
  // A few days more: 31 January and one month is 28 February.
  const before = addDaysIso(addMonthsIso(today, -months), 4);
  const rows: { id: string }[] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(
      and(
        ongoing,
        sql`coalesce(${claimsTable.lastCustomerActivityAt}, ${claimsTable.submittedAt}, ${claimsTable.createdAt}) < ${`${before}T00:00:00Z`}::timestamptz`
      )
    )
    .orderBy(asc(claimsTable.createdAt), asc(claimsTable.id));
  return rows.map((r) => r.id);
}

/** Null: not ordered, ended, another service, or the account is deleted. */
export async function ongoingClaim(claimId: string): Promise<ClaimRow | null> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), ongoing))
    .limit(1);
  return claim ?? null;
}

async function owedBy(claimId: string, now: Date): Promise<Owed[]> {
  const owed = new Map<string, Owed>();
  for (const kind of REMINDER_KINDS)
    for (const i of await kind.collect(now, claimId))
      owed.set(i.subjectKey, {
        subjectKey: i.subjectKey,
        label: i.label,
        since: i.dayZero,
        dueDate: i.dueDate ?? null,
        expectedDate: i.expectedDate ?? null,
      });
  // The client's date for the certificate is kept with its reminders.
  const dates: { key: string; on: IsoDate | null }[] = await db
    .select({
      key: clientReminderItems.subjectKey,
      on: clientReminderItems.expectedDate,
    })
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.claimId, claimId),
        isNotNull(clientReminderItems.expectedDate)
      )
    );
  for (const { key, on } of dates) {
    const item = owed.get(key);
    if (item && !item.expectedDate) item.expectedDate = on;
  }
  // Requests without reminders: corrections of the ATLAES check.
  const requests = await db
    .select()
    .from(clientRequests)
    .where(
      and(eq(clientRequests.claimId, claimId), eq(clientRequests.state, 'open'))
    );
  for (const r of requests) {
    if (owed.has(subjectOf(r))) continue;
    const [asked] = await db
      .select({ at: max(clientRequestEvents.createdAt) })
      .from(clientRequestEvents)
      .where(
        and(
          eq(clientRequestEvents.requestId, r.id),
          eq(clientRequestEvents.round, r.round),
          inArray(clientRequestEvents.action, ['opened', 'reopened'])
        )
      );
    owed.set(subjectOf(r), {
      subjectKey: subjectOf(r),
      label: labelOf(r),
      since: berlinDay(asked?.at ?? r.createdAt),
      dueDate: r.dueDate,
      expectedDate: r.expectedDate,
    });
  }
  return [...owed.values()].sort((a, b) => a.since.localeCompare(b.since));
}

async function lastAnswer(claim: ClaimRow): Promise<IsoDate | null> {
  const [event] = await db
    .select({ at: max(clientRequestEvents.createdAt) })
    .from(clientRequestEvents)
    .innerJoin(
      clientRequests,
      eq(clientRequests.id, clientRequestEvents.requestId)
    )
    .where(
      and(
        eq(clientRequests.claimId, claim.id),
        eq(clientRequestEvents.byClient, true)
      )
    );
  const days = [claim.lastCustomerActivityAt, event?.at ?? null]
    .flatMap((at) => (at ? [berlinDay(at)] : []))
    .sort();
  return days[days.length - 1] ?? null;
}

/** Turns "set … lifted" records into stretches. */
function stretches(marks: { at: Date; on: boolean }[]): Stop[] {
  const out: Stop[] = [];
  let from: IsoDate | null = null;
  for (const m of marks) {
    if (m.on) from ??= berlinDay(m.at);
    else if (from) {
      out.push({ from, to: berlinDay(m.at) });
      from = null;
    }
  }
  if (from) out.push({ from, to: null });
  return out;
}

const PAUSED = 'document_reminder_pause';
const CONTACT_PAUSED = 'payout_contact_paused';
const CONTACT_RESUMED = 'payout_contact_resumed';

/** Pauses with an end that staff chose, and could move or end early. */
async function pauses(claimId: string): Promise<Stop[]> {
  const rows: {
    action: string;
    details: unknown;
    at: Date | null;
  }[] = await db
    .select({
      action: auditLogs.action,
      details: auditLogs.details,
      at: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        inArray(auditLogs.action, [PAUSED, CONTACT_PAUSED, CONTACT_RESUMED])
      )
    )
    .orderBy(asc(auditLogs.createdAt));
  const open = new Map<string, Stop>();
  const out: Stop[] = [];
  for (const { action, at, ...row } of rows) {
    if (!at) continue;
    const details = row.details as Record<string, unknown> | null;
    const day = berlinDay(at);
    const key = action === PAUSED ? `item:${details?.subjectKey}` : 'contact';
    // The one before ends here at the latest.
    const last = open.get(key);
    if (last && (!last.to || last.to > day)) last.to = day;
    open.delete(key);
    const until = action === PAUSED ? details?.until : details?.nextContactDate;
    if (action === CONTACT_RESUMED || (action === PAUSED && !until)) continue;
    const stop: Stop = { from: day, to: (until as IsoDate) || null };
    open.set(key, stop);
    out.push(stop);
  }
  return out;
}

async function stopsOf(claim: ClaimRow, now: Date): Promise<Stop[]> {
  const claimId = claim.id;
  const action = sql<string>`${claimWorkflowStates.metadata}->>'action'`;
  const holds: { action: string; at: Date | null }[] = await db
    .select({ action, at: claimWorkflowStates.createdAt })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, claimId),
        inArray(action, ['submission_hold_set', 'submission_hold_cleared'])
      )
    )
    .orderBy(asc(claimWorkflowStates.createdAt));
  const corrections: { from: Date; to: Date | null }[] = await db
    .select({ from: correctionHolds.openedAt, to: correctionHolds.endedAt })
    .from(correctionHolds)
    .where(eq(correctionHolds.claimId, claimId));
  const objections: { from: IsoDate | null; to: IsoDate | null }[] = await db
    .select({ from: drvObjections.filedOn, to: drvObjections.outcomeOn })
    .from(drvObjections)
    .innerJoin(drvRejections, eq(drvRejections.id, drvObjections.rejectionId))
    .where(
      and(eq(drvRejections.claimId, claimId), isNotNull(drvObjections.filedOn))
    );
  const checks: { kind: string; at: Date }[] = await db
    .select({
      kind: eligibilityDecisions.kind,
      at: eligibilityDecisions.createdAt,
    })
    .from(eligibilityDecisions)
    .where(eq(eligibilityDecisions.claimId, claimId))
    .orderBy(asc(eligibilityDecisions.createdAt));

  const waits: Stop[] = [];
  const facts = await identityFacts(claimId, now);
  const window = facts?.window;
  if (facts?.fileFrom && window?.waited) {
    const [order] = await db
      .select({ at: refundOrders.placedAt })
      .from(refundOrders)
      .where(eq(refundOrders.claimId, claimId))
      .limit(1);
    const from = order?.at ?? claim.submittedAt;
    if (from)
      waits.push({
        from: berlinDay(from),
        to: opensOn(facts.fileFrom, facts.windowDays),
      });
  }
  if (window?.changes && window.answeredAt)
    waits.push({
      from: berlinDay(window.answeredAt),
      to: window.checkedAt ? berlinDay(window.checkedAt) : null,
    });

  return [
    ...stretches(
      holds.flatMap((h) =>
        h.at ? [{ at: h.at, on: h.action === 'submission_hold_set' }] : []
      )
    ),
    ...corrections.map((h) => ({
      from: berlinDay(h.from),
      to: h.to && berlinDay(h.to),
    })),
    ...objections.flatMap(({ from, to }) => (from ? [{ from, to }] : [])),
    ...stretches(checks.map((c) => ({ at: c.at, on: c.kind === 'requested' }))),
    ...(await pauses(claimId)),
    ...waits,
  ];
}

async function standsStill(
  claim: ClaimRow,
  owed: Owed[],
  now: Date
): Promise<string | null> {
  const today = berlinDay(now);
  if (claim.submissionHold) return 'The claim is on hold';
  if (await onHold(claim, today))
    return 'Contact is paused, or eligibility is being checked';
  if (await openCorrectionHold(claim.id)) return 'On hold for a correction';
  if (await objectionPending(claim.id)) return 'An objection is pending';
  const facts = await identityFacts(claim.id, now);
  const phase = facts && identityPhase(facts);
  if (phase === 'waiting') return 'The order waits for its filing date';
  if (phase === 'review') return 'Staff check a change the client reported';
  // As long as anything the client owes is paused.
  const [pause] = await db
    .select({ until: max(clientReminderItems.pausedUntil) })
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.claimId, claim.id),
        inArray(
          clientReminderItems.subjectKey,
          owed.map((o) => o.subjectKey)
        )
      )
    );
  return pause?.until && pause.until > today
    ? `Reminders are paused until ${pause.until}`
    : null;
}

/** Days of confirmed e-mails about what is still owed. */
async function remindersOf(claimId: string, owed: Owed[]): Promise<IsoDate[]> {
  const rows: { on: IsoDate }[] = await db
    .selectDistinct({ on: clientReminderMessages.sentOn })
    .from(clientReminderMessages)
    .innerJoin(
      clientReminderMessageItems,
      eq(clientReminderMessageItems.messageId, clientReminderMessages.id)
    )
    .innerJoin(
      clientReminderItems,
      eq(clientReminderItems.id, clientReminderMessageItems.itemId)
    )
    .where(
      and(
        eq(clientReminderMessages.claimId, claimId),
        isNotNull(clientReminderMessages.sentAt),
        or(...owed.map((o) => eq(clientReminderItems.subjectKey, o.subjectKey)))
      )
    )
    .orderBy(clientReminderMessages.sentOn);
  return rows.map((r) => r.on);
}

export async function factsOf(
  claim: ClaimRow,
  now: Date
): Promise<InactiveFacts> {
  const owed = await owedBy(claim.id, now);
  if (!owed.length)
    return {
      owed,
      lastAnswerOn: null,
      stops: [],
      reminders: [],
      standsStill: null,
    };
  return {
    owed,
    lastAnswerOn: await lastAnswer(claim),
    stops: await stopsOf(claim, now),
    reminders: await remindersOf(claim.id, owed),
    standsStill: await standsStill(claim, owed, now),
  };
}
