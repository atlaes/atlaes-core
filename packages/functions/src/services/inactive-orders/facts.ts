/**
 * What the platform knows about an order the client left unanswered. Read
 * only. Everything comes from where it is recorded, so orders older than
 * the reminders and than this check are counted from their real days:
 *
 *   owed since     day zero of the reminder sequences (order, invitation or
 *                  request), and the day any other open request was made
 *   last answer    claims.last_customer_activity_at, what the client did on
 *                  a request, and the client's steps of the payout
 *   restarts       the claim was reopened: closed time does not count
 *   stops          holds, pauses, objections, eligibility checks, the wait
 *                  for the filing day, a call for help not yet answered
 *   reminders      e-mails of the sequences the mail service accepted, each
 *                  for the items it named
 */
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  max,
  ne,
  notInArray,
  sql,
} from 'drizzle-orm';
import {
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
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
import { payoutReleases } from '../../drizzle/schema/payout';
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
  Reminder,
  Stop,
} from '../../utils/inactive-order-rules';
import { addMonthsIso } from '../../utils/retention-rules';
import { endedState } from '../claim-ended';
import { a1002Kind } from '../client-reminders/a1002';
import { labelOf, subjectOf } from '../client-reminders/evidence';
import { REMINDER_KINDS } from '../client-reminders/kinds';
import { objectionPending } from '../client-reminders/stops';
import type {
  ClaimRow,
  OwedItem,
  ReminderKind,
} from '../client-reminders/types';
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
): Promise<ClaimRow[]> {
  // A few days more: 31 January and one month is 28 February.
  const before = addDaysIso(addMonthsIso(today, -months), 4);
  return db
    .select()
    .from(claimsTable)
    .where(
      and(
        ongoing,
        sql`coalesce(${claimsTable.lastCustomerActivityAt}, ${claimsTable.submittedAt}, ${claimsTable.createdAt}) < ${`${before}T00:00:00Z`}::timestamptz`
      )
    )
    .orderBy(asc(claimsTable.createdAt), asc(claimsTable.id));
}

/** Left out: not ordered, ended, another service, or a deleted account. */
export async function ongoingClaims(claimIds: string[]): Promise<ClaimRow[]> {
  if (!claimIds.length) return [];
  return db
    .select()
    .from(claimsTable)
    .where(and(inArray(claimsTable.id, claimIds), ongoing));
}
export const ongoingClaim = async (claimId: string) =>
  (await ongoingClaims([claimId]))[0] ?? null;

type Skip = (claimId: string, error: unknown) => void;

/**
 * The certificate's sequence reads claim by claim, so only these claims are
 * asked; the others read all requests at once.
 */
async function collected(
  kind: ReminderKind,
  claimIds: string[],
  now: Date,
  skip?: Skip
): Promise<OwedItem[]> {
  if (claimIds.length === 1) return kind.collect(now, claimIds[0], skip);
  if (kind.key !== a1002Kind.key) return kind.collect(now, undefined, skip);
  const items: OwedItem[] = [];
  for (const id of claimIds) items.push(...(await kind.collect(now, id, skip)));
  return items;
}

/** What each claim owes. Nothing: the claim is left out. */
async function owedBy(
  claimIds: string[],
  now: Date,
  skip?: Skip
): Promise<Map<string, Owed[]>> {
  const byClaim = new Map(claimIds.map((id) => [id, new Map<string, Owed>()]));
  for (const kind of REMINDER_KINDS)
    for (const i of await collected(kind, claimIds, now, skip))
      byClaim.get(i.claimId)?.set(i.subjectKey, {
        subjectKey: i.subjectKey,
        label: i.label,
        since: i.dayZero,
        dueDate: i.dueDate ?? null,
        expectedDate: i.expectedDate ?? null,
      });
  // The client's date for the certificate is kept with its reminders.
  const dates: { claimId: string; key: string; on: IsoDate | null }[] = await db
    .select({
      claimId: clientReminderItems.claimId,
      key: clientReminderItems.subjectKey,
      on: clientReminderItems.expectedDate,
    })
    .from(clientReminderItems)
    .where(
      and(
        inArray(clientReminderItems.claimId, claimIds),
        isNotNull(clientReminderItems.expectedDate)
      )
    );
  for (const { claimId, key, on } of dates) {
    const item = byClaim.get(claimId)?.get(key);
    if (item && !item.expectedDate) item.expectedDate = on;
  }
  // Requests without reminders: corrections of the ATLAES check.
  const requests: (typeof clientRequests.$inferSelect)[] = (
    await db
      .select()
      .from(clientRequests)
      .where(
        and(
          inArray(clientRequests.claimId, claimIds),
          eq(clientRequests.state, 'open')
        )
      )
  ).filter(
    (r: typeof clientRequests.$inferSelect) =>
      !byClaim.get(r.claimId)?.has(subjectOf(r))
  );
  const asked: { id: string; round: number; at: Date | null }[] =
    requests.length
      ? await db
          .select({
            id: clientRequestEvents.requestId,
            round: clientRequestEvents.round,
            at: max(clientRequestEvents.createdAt),
          })
          .from(clientRequestEvents)
          .where(
            and(
              inArray(
                clientRequestEvents.requestId,
                requests.map((r) => r.id)
              ),
              inArray(clientRequestEvents.action, ['opened', 'reopened'])
            )
          )
          .groupBy(clientRequestEvents.requestId, clientRequestEvents.round)
      : [];
  for (const r of requests)
    byClaim.get(r.claimId)?.set(subjectOf(r), {
      subjectKey: subjectOf(r),
      label: labelOf(r),
      since: berlinDay(
        asked.find((a) => a.id === r.id && a.round === r.round)?.at ??
          r.createdAt
      ),
      dueDate: r.dueDate,
      expectedDate: r.expectedDate,
    });
  return new Map(
    [...byClaim].flatMap(([id, owed]) =>
      owed.size
        ? [
            [
              id,
              [...owed.values()].sort((a, b) => a.since.localeCompare(b.since)),
            ] as const,
          ]
        : []
    )
  );
}

/**
 * Steps of the payout by the client; they do not touch the claim's last
 * activity. Staff write some of the same entries, under their own id.
 */
const PAYOUT_STEPS = [
  'payout_bescheid_confirmed',
  'payout_bescheid_disputed',
  'payout_report_documents_added',
  'payout_decision_recorded',
  'payout_decision_not_received',
  'payout_destination_chosen',
  'payout_bank_details_confirmed',
  'payout_ze_signed',
  'payout_receipt_confirmed',
  'payout_not_received',
  'claim_identity_link_resent',
];

/** The latest day per claim. */
class Latest extends Map<string, IsoDate> {
  add(claimId: string, at: Date | null) {
    const day = at && berlinDay(at);
    if (day && day > (this.get(claimId) ?? '')) this.set(claimId, day);
  }
}

async function lastAnswers(claims: ClaimRow[]): Promise<Latest> {
  const ids = claims.map((c) => c.id);
  const latest = new Latest();
  for (const c of claims) latest.add(c.id, c.lastCustomerActivityAt);
  const events: { claimId: string; at: Date | null }[] = await db
    .select({
      claimId: clientRequests.claimId,
      at: max(clientRequestEvents.createdAt),
    })
    .from(clientRequestEvents)
    .innerJoin(
      clientRequests,
      eq(clientRequests.id, clientRequestEvents.requestId)
    )
    .where(
      and(
        inArray(clientRequests.claimId, ids),
        eq(clientRequestEvents.byClient, true)
      )
    )
    .groupBy(clientRequests.claimId);
  for (const e of events) latest.add(e.claimId, e.at);
  const steps: {
    claimId: string | null;
    by: string | null;
    at: Date | null;
  }[] = await db
    .select({
      claimId: auditLogs.resourceId,
      by: auditLogs.userId,
      at: max(auditLogs.createdAt),
    })
    .from(auditLogs)
    .where(
      and(
        inArray(auditLogs.resourceId, ids),
        inArray(auditLogs.action, PAYOUT_STEPS)
      )
    )
    .groupBy(auditLogs.resourceId, auditLogs.userId);
  const owner = new Map(claims.map((c) => [c.id, c.userId]));
  for (const s of steps)
    if (s.claimId && s.by && s.by === owner.get(s.claimId))
      latest.add(s.claimId, s.at);
  return latest;
}

const CLOSED = ['rejected', 'completed'];

/** The last time a closed or withdrawn claim went on again. */
async function restarts(claimIds: string[]): Promise<Latest> {
  const latest = new Latest();
  const reopened: { claimId: string; at: Date | null }[] = await db
    .select({
      claimId: claimWorkflowStates.claimId,
      at: max(claimWorkflowStates.createdAt),
    })
    .from(claimWorkflowStates)
    .where(
      and(
        inArray(claimWorkflowStates.claimId, claimIds),
        inArray(claimWorkflowStates.previousState, CLOSED),
        notInArray(claimWorkflowStates.state, CLOSED)
      )
    )
    .groupBy(claimWorkflowStates.claimId);
  const withdrawals: { claimId: string; at: Date | null }[] = await db
    .select({
      claimId: contractWithdrawals.claimId,
      at: contractWithdrawals.notEffectiveAt,
    })
    .from(contractWithdrawals)
    .where(inArray(contractWithdrawals.claimId, claimIds));
  for (const r of [...reopened, ...withdrawals]) latest.add(r.claimId, r.at);
  return latest;
}

export type Basics = Pick<
  InactiveFacts,
  'owed' | 'lastAnswerOn' | 'restartsOn'
>;

/**
 * Enough to see that a period is not over. A few queries for all claims, and
 * those of the certificate; a claim that owes nothing is left out.
 */
export async function basicsOf(
  claims: ClaimRow[],
  now: Date,
  skip?: Skip
): Promise<Map<string, Basics>> {
  if (!claims.length) return new Map();
  const owed = await owedBy(
    claims.map((c) => c.id),
    now,
    skip
  );
  const owing = claims.filter((c) => owed.has(c.id));
  if (!owing.length) return new Map();
  const answers = await lastAnswers(owing);
  const again = await restarts([...owed.keys()]);
  return new Map(
    [...owed].map(([id, items]) => [
      id,
      {
        owed: items,
        lastAnswerOn: answers.get(id) ?? null,
        restartsOn: again.get(id) ?? null,
      },
    ])
  );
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

/** The client asked for help with something still owed: since when. */
async function helpWaits(claimId: string, owed: Owed[]): Promise<Date[]> {
  const keys = new Set(owed.map((o) => o.subjectKey));
  const items: { key: string; at: Date | null }[] = await db
    .select({
      key: clientReminderItems.subjectKey,
      at: clientReminderItems.helpAskedAt,
    })
    .from(clientReminderItems)
    .where(
      and(
        eq(clientReminderItems.claimId, claimId),
        isNotNull(clientReminderItems.helpAskedAt)
      )
    );
  const requests: (typeof clientRequests.$inferSelect)[] = await db
    .select()
    .from(clientRequests)
    .where(
      and(
        eq(clientRequests.claimId, claimId),
        isNotNull(clientRequests.helpAskedAt)
      )
    );
  return [
    ...items,
    ...requests.map((r) => ({ key: subjectOf(r), at: r.helpAskedAt })),
  ].flatMap((w) => (w.at && keys.has(w.key) ? [w.at] : []));
}

/** Calls for help that staff have settled. */
async function helpStops(claimId: string): Promise<Stop[]> {
  const logged: { action: string; details: unknown; at: Date | null }[] =
    await db
      .select({
        action: auditLogs.action,
        details: auditLogs.details,
        at: auditLogs.createdAt,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, claimId),
          inArray(auditLogs.action, [
            'client_form_help_asked',
            'document_reminder_help_done',
          ])
        )
      );
  const events: { key: string; action: string; at: Date }[] = await db
    .select({
      key: clientRequestEvents.requestId,
      action: clientRequestEvents.action,
      at: clientRequestEvents.createdAt,
    })
    .from(clientRequestEvents)
    .innerJoin(
      clientRequests,
      eq(clientRequests.id, clientRequestEvents.requestId)
    )
    .where(
      and(
        eq(clientRequests.claimId, claimId),
        inArray(clientRequestEvents.action, [
          'help_asked',
          'help_done',
          'accepted',
          'closed',
          'reopened',
        ])
      )
    );
  const marks = new Map<string, { at: Date; on: boolean }[]>();
  const add = (key: string, at: Date, on: boolean) =>
    marks.set(key, [...(marks.get(key) ?? []), { at, on }]);
  for (const { action, at, ...row } of logged) {
    const d = row.details as Record<string, unknown> | null;
    if (at)
      add(
        String(d?.subjectKey ?? d?.item),
        at,
        action === 'client_form_help_asked'
      );
  }
  for (const e of events) add(e.key, e.at, e.action === 'help_asked');
  return [...marks.values()].flatMap((m) =>
    // Without an end: see helpWaits, or the client's answer settled it.
    stretches(m.sort((a, b) => a.at.getTime() - b.at.getTime())).filter(
      (s) => s.to
    )
  );
}

async function stopsOf(
  claim: ClaimRow,
  waiting: Date[],
  now: Date
): Promise<Stop[]> {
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
    ...(await helpStops(claimId)),
    ...waiting.map((at) => ({ from: berlinDay(at), to: null })),
    ...waits,
  ];
}

async function standsStill(
  claim: ClaimRow,
  owed: Owed[],
  waiting: Date[],
  now: Date
): Promise<string | null> {
  const today = berlinDay(now);
  if (claim.submissionHold) return 'The claim is on hold';
  if (await onHold(claim, today))
    return 'Contact is paused, or eligibility is being checked';
  if (await openCorrectionHold(claim.id)) return 'On hold for a correction';
  if (await objectionPending(claim.id)) return 'An objection is pending';
  if (waiting.length)
    return 'The client asked for help and waits for our answer';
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

/** Confirmed e-mails about what is still owed, with the item each named. */
async function remindersOf(claimId: string, owed: Owed[]): Promise<Reminder[]> {
  return db
    .selectDistinct({
      subjectKey: clientReminderItems.subjectKey,
      on: clientReminderMessages.sentOn,
    })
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
        inArray(
          clientReminderItems.subjectKey,
          owed.map((o) => o.subjectKey)
        )
      )
    )
    .orderBy(clientReminderMessages.sentOn);
}

export async function factsOf(
  claim: ClaimRow,
  basics: Basics,
  now: Date
): Promise<InactiveFacts> {
  const { owed } = basics;
  const waiting = await helpWaits(claim.id, owed);
  return {
    ...basics,
    stops: await stopsOf(claim, waiting, now),
    reminders: await remindersOf(claim.id, owed),
    standsStill: await standsStill(claim, owed, waiting, now),
  };
}

/** Claims with a payout that is not completed. */
export async function openPayouts(claimIds: string[]): Promise<Set<string>> {
  if (!claimIds.length) return new Set();
  const rows: { claimId: string }[] = await db
    .selectDistinct({ claimId: payoutReleases.claimId })
    .from(payoutReleases)
    .where(
      and(
        inArray(payoutReleases.claimId, claimIds),
        ne(payoutReleases.status, 'cancelled'),
        isNull(payoutReleases.completedAt)
      )
    );
  return new Set(rows.map((r) => r.claimId));
}
