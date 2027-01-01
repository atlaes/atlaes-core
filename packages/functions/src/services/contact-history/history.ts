/**
 * One contact history per customer (launch handover ch. 10): what went out
 * to them and what they answered, over all their claims and services, and
 * the calls and letters about them. Read from where each is recorded;
 * nothing is copied. Only what really went out is listed, never a draft or
 * a plan. What nobody records is named under the list on the claim page
 * (apps/admin, ContactHistoryCard).
 */
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import {
  caseTypeLabel,
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { reviewOptOuts } from '../../drizzle/schema/after-payout';
import {
  clientReminderSends,
  clientReminderStops,
} from '../../drizzle/schema/client-reminders';
import {
  clientRequestEvents,
  clientRequests,
} from '../../drizzle/schema/client-requests';
import {
  clientContactLog,
  clientLetters,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import { leads } from '../../drizzle/schema/leads';
import {
  optionalContactChoices,
  optionalEmails,
} from '../../drizzle/schema/optional-contact';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { mailBrandForClaim } from '../mail-brand';
import { checkContacts } from '../service-checks';
import { optionalContactStop, optionalEmailsOf } from './optional-emails';
import { optionalPermission, REVIEW_TAKEN_BACK } from './permission';
import { RECORDED_MAILS } from './sent-mail';

export interface ContactEntry {
  /** Unique in the list. */
  id: string;
  /** Null for a day without a time (`on`). */
  at: string | null;
  on: string | null;
  /** to_client, from_client, or about the case with somebody else. */
  direction: 'out' | 'in' | 'office';
  channel: 'email' | 'phone' | 'written' | 'portal';
  /** The screen has the words for it. */
  kind:
    | 'client_update'
    | 'message'
    | 'payout'
    | 'reminder'
    | 'identity'
    | 'guide'
    | 'optional'
    | 'office_contact'
    | 'request'
    | 'answer'
    /** The client stopped the application or withdrew from the contract. */
    | 'ended'
    | 'letter'
    | 'choice';
  /** Template, type or choice as the source calls it. */
  code: string | null;
  /** Subject or what was noted. */
  text: string | null;
  claimId: string | null;
}

export const CONTACT_HISTORY_LIMIT = 300;

type Draft = Partial<ContactEntry> &
  Pick<ContactEntry, 'id' | 'direction' | 'channel' | 'kind'> & {
    time?: Date | null;
  };
const entry = ({ time, ...d }: Draft): ContactEntry => ({
  at: time?.toISOString() ?? null,
  on: null,
  code: null,
  text: null,
  claimId: null,
  ...d,
});
const sortKey = (e: ContactEntry) => e.at ?? `${e.on}T00:00:00.000Z`;

/** E-mails recorded only on the timeline of the claim. */
const TIMELINE_MAILS = [
  'identity_invitation_sent',
  'identity_invitation_sent_again',
  'identity_link_resent',
  'review_file_from_confirm_sent',
];
/** The client stopped the application on the last page before sending it. */
const STOPPED = 'confirm_stop';
const ASKED = ['opened', 'reopened'] as const;
const newest = CONTACT_HISTORY_LIMIT + 1;

type ClaimOf = Pick<
  typeof claimsTable.$inferSelect,
  'id' | 'caseType' | 'pensionType' | 'applicationId'
>;

async function claimEntries(claims: ClaimOf[]): Promise<ContactEntry[]> {
  const ids = claims.map((c) => c.id);
  if (!ids.length) return [];
  // Only these clients have an account where they see a request.
  const account = new Set(
    claims.filter((c) => mailBrandForClaim(c) === 'gpr').map((c) => c.id)
  );
  const action = sql<string>`${claimWorkflowStates.metadata}->>'action'`;
  const type = sql<string>`${claimWorkflowStates.metadata}->>'type'`;
  const [
    updates,
    timeline,
    payouts,
    reminders,
    contacts,
    asked,
    letters,
    withdrawn,
    sent,
  ] = await Promise.all([
    db
      .select()
      .from(clientUpdateTasks)
      .where(
        and(
          inArray(clientUpdateTasks.claimId, ids),
          eq(clientUpdateTasks.status, 'sent'),
          isNotNull(clientUpdateTasks.sentAt)
        )
      )
      .orderBy(desc(clientUpdateTasks.sentAt))
      .limit(newest),
    db
      .select({
        id: claimWorkflowStates.id,
        claimId: claimWorkflowStates.claimId,
        at: claimWorkflowStates.createdAt,
        action,
        subject: sql<
          string | null
        >`${claimWorkflowStates.metadata}->>'subject'`,
      })
      .from(claimWorkflowStates)
      .where(
        and(
          inArray(claimWorkflowStates.claimId, ids),
          or(
            eq(type, 'client_message'),
            inArray(action, [...TIMELINE_MAILS, STOPPED])
          )
        )
      )
      .orderBy(desc(claimWorkflowStates.createdAt))
      .limit(newest),
    db
      .select()
      .from(payoutEmailLog)
      .where(
        and(
          inArray(payoutEmailLog.claimId, ids),
          eq(payoutEmailLog.status, 'sent')
        )
      )
      .orderBy(desc(payoutEmailLog.sentAt))
      .limit(newest),
    whenTableExists(
      () =>
        db
          .select()
          .from(clientReminderSends)
          .where(inArray(clientReminderSends.claimId, ids))
          .orderBy(desc(clientReminderSends.sentAt))
          .limit(newest),
      []
    ),
    db
      .select()
      .from(clientContactLog)
      .where(inArray(clientContactLog.claimId, ids))
      .orderBy(desc(clientContactLog.contactDate))
      .limit(newest),
    db
      .select({
        event: clientRequestEvents,
        claimId: clientRequests.claimId,
        title: clientRequests.title,
        round: clientRequests.round,
        emailedRound: clientRequests.emailedRound,
      })
      .from(clientRequestEvents)
      .innerJoin(
        clientRequests,
        eq(clientRequests.id, clientRequestEvents.requestId)
      )
      .where(
        and(
          inArray(clientRequests.claimId, ids),
          or(
            eq(clientRequestEvents.byClient, true),
            inArray(clientRequestEvents.action, [...ASKED])
          )
        )
      )
      .orderBy(desc(clientRequestEvents.createdAt))
      .limit(newest),
    db
      .select()
      .from(clientLetters)
      .where(inArray(clientLetters.claimId, ids))
      .orderBy(desc(clientLetters.createdAt))
      .limit(newest),
    db
      .select({
        id: contractWithdrawals.id,
        claimId: contractWithdrawals.claimId,
        at: contractWithdrawals.receivedAt,
      })
      .from(contractWithdrawals)
      .where(inArray(contractWithdrawals.claimId, ids)),
    db
      .select({
        id: auditLogs.id,
        claimId: auditLogs.resourceId,
        action: auditLogs.action,
        at: auditLogs.createdAt,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resource, 'claim'),
          inArray(auditLogs.resourceId, ids),
          inArray(auditLogs.action, [...RECORDED_MAILS])
        )
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(newest),
  ]);
  const mail = { direction: 'out', channel: 'email' } as const;
  type Asked = (typeof asked)[number];
  // A request counts when the client could read it: in the account, or by an
  // e-mail that is certain, which is known for the present round only.
  const reached = (a: Asked) =>
    account.has(a.claimId) ||
    (a.event.round === a.round && a.emailedRound === a.round);
  return [
    ...updates.map((u: (typeof updates)[number]) =>
      entry({
        ...mail,
        id: `update:${u.id}`,
        time: u.sentAt,
        kind: 'client_update',
        code: u.templateKey,
        text: u.sentSubject ?? u.draftSubject,
        claimId: u.claimId,
      })
    ),
    ...timeline.map((t: (typeof timeline)[number]) =>
      entry({
        ...mail,
        ...(t.action === STOPPED
          ? { direction: 'in' as const, channel: 'portal' as const }
          : {}),
        id: `timeline:${t.id}`,
        time: t.at,
        kind: !t.action
          ? 'message'
          : t.action === STOPPED
            ? 'ended'
            : 'identity',
        code: t.action,
        text: t.subject,
        claimId: t.claimId,
      })
    ),
    ...payouts.map((p: (typeof payouts)[number]) =>
      entry({
        ...mail,
        id: `payout:${p.id}`,
        time: p.sentAt ?? p.createdAt,
        kind: 'payout',
        code: p.template,
        claimId: p.claimId,
      })
    ),
    ...reminders.map((r: (typeof reminders)[number]) =>
      entry({
        ...mail,
        id: `reminder:${r.id}`,
        time: r.sentAt,
        kind: 'reminder',
        code: r.kind,
        claimId: r.claimId,
      })
    ),
    ...contacts.map((c: (typeof contacts)[number]) =>
      entry({
        id: `contact:${c.id}`,
        on: c.contactDate,
        direction: 'office',
        channel: c.channel as ContactEntry['channel'],
        kind: 'office_contact',
        code: c.type,
        text: c.outcome,
        claimId: c.claimId,
      })
    ),
    ...sent.map((m: (typeof sent)[number]) =>
      entry({
        ...mail,
        id: `mail:${m.id}`,
        time: m.at,
        kind: m.action === 'correction_request_emailed' ? 'request' : 'message',
        code: m.action,
        claimId: m.claimId,
      })
    ),
    ...withdrawn.map((w: (typeof withdrawn)[number]) =>
      entry({
        id: `withdrawal:${w.id}`,
        time: w.at,
        direction: 'in',
        channel: 'portal',
        kind: 'ended',
        code: 'contract_withdrawal',
        claimId: w.claimId,
      })
    ),
    ...asked
      .filter((a: Asked) => !a.event.byClient && reached(a))
      .map((a: Asked) =>
        entry({
          id: `request:${a.event.id}`,
          time: a.event.createdAt,
          direction: 'out',
          channel: account.has(a.claimId) ? 'portal' : 'email',
          kind: 'request',
          code: `request_${a.event.action}`,
          text: [a.title, a.event.text].filter(Boolean).join(': ') || null,
          claimId: a.claimId,
        })
      ),
    ...asked
      .filter((a: Asked) => a.event.byClient)
      .map((a: Asked) =>
        entry({
          id: `answer:${a.event.id}`,
          time: a.event.createdAt,
          direction: 'in',
          channel: 'portal',
          kind: 'answer',
          code: a.event.action,
          text: [a.title, a.event.text].filter(Boolean).join(': ') || null,
          claimId: a.claimId,
        })
      ),
    ...letters.map((l: (typeof letters)[number]) =>
      entry({
        id: `letter:${l.id}`,
        time: l.createdAt,
        direction: 'in',
        channel: 'portal',
        kind: 'letter',
        text: l.note,
        claimId: l.claimId,
      })
    ),
  ];
}

/** "Other refunds from Germany": asked there, and results shown there. */
async function checkEntries(claimIds: string[]): Promise<ContactEntry[]> {
  if (!claimIds.length) return [];
  const rows = await whenTableExists(() => checkContacts(claimIds), []);
  return rows.map((r) =>
    entry({
      id: `service-check:${r.id}`,
      time: r.at,
      direction: r.byClient ? 'in' : 'out',
      channel: 'portal',
      kind: r.byClient ? 'answer' : 'message',
      code: `check_${r.action}`,
      text: r.action === 'files_added' ? null : r.note,
      claimId: r.claimId,
    })
  );
}

async function personEntries(
  userId: string,
  email: string
): Promise<ContactEntry[]> {
  const [requests, optional, choices, reviews, stops] = await Promise.all([
    db
      .select({
        id: leads.id,
        type: leads.type,
        delivered: leads.deliveryEmailSentAt,
        reminded: leads.reminderSentAt,
      })
      .from(leads)
      .where(
        and(
          or(
            eq(leads.userId, userId),
            // Another account's request may carry the same address.
            and(
              isNull(leads.userId),
              sql`lower(${leads.email}) = ${email.toLowerCase()}`
            )
          ),
          or(
            isNotNull(leads.deliveryEmailSentAt),
            isNotNull(leads.reminderSentAt)
          )
        )
      )
      .orderBy(desc(leads.createdAt))
      .limit(newest),
    db
      .select()
      .from(optionalEmails)
      .where(
        and(
          eq(optionalEmails.userId, userId),
          eq(optionalEmails.status, 'sent')
        )
      ),
    db
      .select()
      .from(optionalContactChoices)
      .where(eq(optionalContactChoices.userId, userId))
      .orderBy(desc(optionalContactChoices.createdAt))
      .limit(newest),
    db.select().from(reviewOptOuts).where(eq(reviewOptOuts.userId, userId)),
    db
      .select()
      .from(clientReminderStops)
      .where(
        and(
          eq(clientReminderStops.userId, userId),
          isNotNull(clientReminderStops.stoppedAt)
        )
      ),
  ]);
  const mail = { direction: 'out', channel: 'email' } as const;
  const said = { direction: 'in', channel: 'email', kind: 'choice' } as const;
  return [
    ...requests.flatMap((l: (typeof requests)[number]) => [
      ...(l.delivered
        ? [
            entry({
              ...mail,
              id: `lead:${l.id}`,
              time: l.delivered,
              kind: 'guide',
              code: l.type,
            }),
          ]
        : []),
      ...(l.reminded
        ? [
            entry({
              ...mail,
              id: `lead-reminder:${l.id}`,
              time: l.reminded,
              kind: 'reminder',
              code: l.type,
            }),
          ]
        : []),
    ]),
    ...optional.map((o: (typeof optional)[number]) =>
      entry({
        ...mail,
        id: `optional:${o.id}`,
        time: o.sentAt,
        kind: 'optional',
        code: o.kind,
        claimId: o.claimId,
      })
    ),
    ...choices.map((c: (typeof choices)[number]) =>
      entry({
        ...said,
        id: `choice:${c.id}`,
        time: c.createdAt,
        code:
          c.source === REVIEW_TAKEN_BACK
            ? 'optional_ask_again'
            : `optional_${c.choice}`,
        text: c.note,
      })
    ),
    ...reviews.map((r: (typeof reviews)[number]) =>
      entry({
        ...said,
        id: `review-opt-out:${r.userId}`,
        time: r.createdAt,
        code: 'review_opted_out',
        text: r.note,
      })
    ),
    ...stops.map((s: (typeof stops)[number]) =>
      entry({
        ...said,
        id: `reminder-stop:${s.userId}`,
        time: s.stoppedAt,
        code: 'reminders_stopped',
      })
    ),
  ];
}

/** Everything the claim page shows about the client behind this claim. */
export async function contactHistoryOf(userId: string, now = new Date()) {
  const [person] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (!person) return null;
  const claims = await db
    .select({
      id: claimsTable.id,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      createdAt: claimsTable.createdAt,
    })
    .from(claimsTable)
    .where(eq(claimsTable.userId, userId))
    .orderBy(desc(claimsTable.createdAt));
  const entries = [
    ...(await claimEntries(claims)),
    ...(await checkEntries(claims.map((c: { id: string }) => c.id))),
    ...(await personEntries(userId, person.email)),
  ].sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
  const permission = await optionalPermission(userId);
  return {
    permission: {
      state: permission.state,
      from: permission.state === 'opted_out' ? permission.from : null,
      /** Staff may take the opt-out back: they entered it themselves. */
      byStaff: permission.state === 'opted_out' && permission.byStaff,
      since:
        permission.state === 'not_given'
          ? null
          : permission.since.toISOString(),
    },
    /** Why no optional e-mail goes out today, whichever it is. */
    stop: await optionalContactStop(userId, now),
    optional: (await optionalEmailsOf(userId, now)).map((o) => ({
      id: o.id,
      kind: o.kind,
      status: o.status,
      dueOn: o.dueOn,
      plannedOn: o.plannedOn,
      movedReason: o.movedReason,
      cancelReason: o.cancelReason,
      sentAt: o.sentAt?.toISOString() ?? null,
    })),
    claims: claims.map((c: (typeof claims)[number]) => ({
      claimId: c.id,
      label: caseTypeLabel(resolveCaseType(c)),
    })),
    entries: entries.slice(0, CONTACT_HISTORY_LIMIT),
    more: entries.length > CONTACT_HISTORY_LIMIT,
  };
}
export type ContactHistory = NonNullable<
  Awaited<ReturnType<typeof contactHistoryOf>>
>;
