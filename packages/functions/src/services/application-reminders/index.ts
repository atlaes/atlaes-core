/**
 * Reminders for GPR applications without an order (handover v1.2 ch. 03,
 * 03-9; to-do 43). When one is due: utils/application-reminder-rules.ts.
 * Here: whom we may write to, sending each e-mail once, the client's stop
 * link, the staff pause and the figures. Off until a manager sets a start
 * date (setting application_reminders).
 */
import { randomBytes } from 'crypto';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  nextReminder,
  REMINDER_KINDS,
  reminderDue,
  reminderOutcome,
  type ReminderFacts,
  type ReminderKind,
  type ReminderTimes,
} from '../../utils/application-reminder-rules';
import { berlinDay } from '../../utils/identity-window-rules';
import { whenTableExists } from '../../utils/missing-table';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  clientReminderPauses,
  clientReminderSends,
  clientReminderStops,
} from '../../drizzle/schema/client-reminders';
import { leads } from '../../drizzle/schema/leads';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimUrl, pageUrl, sendGprMail } from '../client-mails/gpr-mail';
import { hasPrivacyStop } from '../client-mails/privacy-stop';
import { optionalOptOutAt } from '../contact-history/permission';
import { hasEffectiveWithdrawal } from '../contract-withdrawal';
import { GPR_ELIG_LEAD_TYPES } from '../leads/gpr-eligibility';
import { OpsSettingsService } from '../ops-settings';
import { orderedCondition, personHasOrdered } from '../orders';
import { isContactPaused } from '../payout-flow/readiness';
import { SURVIVOR_CLAIM_TYPE } from '../survivor-claim';
import { APPLICATION_REMINDER_COPY_VERSION, reminderMail } from './copy';

export class ReminderError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409
  ) {
    super(message);
  }
}

type ClaimRow = typeof claimsTable.$inferSelect;
type Pause = typeof clientReminderPauses.$inferSelect;
type Send = typeof clientReminderSends.$inferSelect;
interface Application {
  claim: ClaimRow;
  email: string;
  pause: Pause | null;
}

const HOUR = 3_600_000;

/** Drafts without an order whose account can be written to. */
async function applications(where: any): Promise<Application[]> {
  return db
    .select({
      claim: claimsTable,
      email: users.email,
      pause: clientReminderPauses,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .leftJoin(
      clientReminderPauses,
      eq(clientReminderPauses.claimId, claimsTable.id)
    )
    .where(
      and(
        eq(claimsTable.caseType, 'drv_refund'),
        eq(claimsTable.status, 'draft'),
        sql`not ${orderedCondition(claimsTable)}`,
        eq(users.emailVerified, true),
        isNull(users.deletedAt),
        where
      )
    );
}

const sendsOf = (claimIds: string[]): Promise<Send[]> =>
  claimIds.length
    ? db
        .select()
        .from(clientReminderSends)
        .where(
          and(
            inArray(clientReminderSends.claimId, claimIds),
            inArray(clientReminderSends.kind, [...REMINDER_KINDS])
          )
        )
    : Promise.resolve([]);

/** Kept on the person, so it outlives the application it came from. */
async function stoppedAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: clientReminderStops.stoppedAt })
    .from(clientReminderStops)
    .where(eq(clientReminderStops.userId, userId))
    .limit(1);
  // Who wants no optional e-mails at all wants no reminders either.
  return row?.at ?? (await optionalOptOutAt(userId));
}

const factsOf = (
  times: ReminderTimes,
  a: { claim: ClaimRow; pause: Pause | null },
  sends: Send[],
  stopped: Date | null
): ReminderFacts => ({
  ...times,
  activityAt: a.claim.lastCustomerActivityAt,
  sent: Object.fromEntries(sends.map((s) => [s.kind, s.sentAt])),
  stoppedAt: stopped,
  pausedAt: a.pause?.pausedAt ?? null,
  resumedAt: a.pause?.resumedAt ?? null,
});

/** The person's newest eligibility answer says they cannot apply. */
async function notEligible(claim: ClaimRow, email: string): Promise<boolean> {
  const [lead] = await db
    .select({ result: leads.result })
    .from(leads)
    .where(
      and(
        inArray(leads.type, Object.values(GPR_ELIG_LEAD_TYPES)),
        or(
          eq(leads.userId, claim.userId),
          sql`lower(${leads.email}) = ${email.toLowerCase()}`
        )
      )
    )
    .orderBy(desc(leads.createdAt))
    .limit(1);
  return lead?.result === 'NOT_NOW';
}

/** One application per person: the one used last. */
async function hasNewerDraft(claim: ClaimRow): Promise<boolean> {
  const [row] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.userId, claim.userId),
        eq(claimsTable.caseType, 'drv_refund'),
        eq(claimsTable.status, 'draft'),
        sql`${claimsTable.lastCustomerActivityAt} > (select c.last_customer_activity_at from claims.claims c where c.id = ${claim.id})`
      )
    )
    .limit(1);
  return !!row;
}

/** Read again for every e-mail: the reminder that may go out now. */
async function dueFor(
  claimId: string,
  times: ReminderTimes,
  now: Date
): Promise<{ app: Application; kind: ReminderKind } | null> {
  const [app] = await applications(eq(claimsTable.id, claimId));
  if (!app) return null;
  const kind = reminderDue(
    factsOf(
      times,
      app,
      await sendsOf([claimId]),
      await stoppedAt(app.claim.userId)
    ),
    now
  );
  if (!kind) return null;
  const { claim, email } = app;
  // An own order does not finish the application for a late spouse.
  const ordered =
    claim.claimType !== SURVIVOR_CLAIM_TYPE &&
    (await personHasOrdered({ userId: claim.userId, email }));
  if (
    ordered ||
    isContactPaused(claim, berlinDay(now)) ||
    (await hasNewerDraft(claim)) ||
    (await notEligible(claim, email)) ||
    (await hasEffectiveWithdrawal(claim.id)) ||
    (await hasPrivacyStop({ userId: claim.userId, claimId, email }))
  )
    return null;
  return { app, kind };
}

/** The token of the person's stop link; made with the first e-mail. */
async function stopTokenOf(userId: string): Promise<string> {
  await db
    .insert(clientReminderStops)
    .values({ userId, stopToken: randomBytes(24).toString('hex') })
    .onConflictDoNothing({ target: clientReminderStops.userId });
  const [row] = await db
    .select({ token: clientReminderStops.stopToken })
    .from(clientReminderStops)
    .where(eq(clientReminderStops.userId, userId))
    .limit(1);
  return row.token;
}

/**
 * Every hour. Each e-mail is written down before it is sent, so two runs at
 * once send it once; a failed one is taken back and tried an hour later.
 */
export async function sendApplicationReminders(
  now = new Date()
): Promise<{ due: number; sent: number; failed: number }> {
  const result = { due: 0, sent: 0, failed: 0 };
  const times = await OpsSettingsService.applicationReminders();
  if (!times.startsOn) return result;
  const since = new Date(now.getTime() - (times.secondDays + 2) * 24 * HOUR);
  const until = new Date(now.getTime() - times.firstHours * HOUR);
  const candidates = await applications(
    sql`${claimsTable.lastCustomerActivityAt} between ${since.toISOString()}::timestamptz and ${until.toISOString()}::timestamptz`
  );
  for (const { claim } of candidates) {
    try {
      const due = await dueFor(claim.id, times, now);
      if (!due) continue;
      result.due++;
      const { app, kind } = due;
      const stopToken = await stopTokenOf(claim.userId);
      const [mine] = await db
        .insert(clientReminderSends)
        .values({
          claimId: claim.id,
          kind,
          activityAt: app.claim.lastCustomerActivityAt,
          copyVersion: APPLICATION_REMINDER_COPY_VERSION,
          sentAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: clientReminderSends.id });
      if (!mine) {
        result.due--;
        continue;
      }
      const ok = await sendGprMail(
        app.email,
        reminderMail(kind, {
          firstName: app.claim.firstName,
          url: claimUrl(claim.id),
          stopUrl: pageUrl(`/stop-reminders?token=${stopToken}`),
        })
      ).catch(() => false);
      if (ok) {
        result.sent++;
        continue;
      }
      result.failed++;
      await db
        .delete(clientReminderSends)
        .where(eq(clientReminderSends.id, mine.id));
    } catch (error) {
      result.failed++;
      logger.error('Application reminder failed', {
        claimId: claim.id,
        ...toErrorMeta(error),
      });
    }
  }
  return result;
}

// ------------------------------------------------------- the client

/** The link in the e-mail. False: unknown token. Safe to repeat. */
export async function stopReminders(
  token: string,
  now = new Date()
): Promise<boolean> {
  const [row] = await db
    .update(clientReminderStops)
    .set({
      stoppedAt: sql`coalesce(${clientReminderStops.stoppedAt}, ${now.toISOString()}::timestamptz)`,
    })
    .where(eq(clientReminderStops.stopToken, token))
    .returning({ userId: clientReminderStops.userId });
  return !!row;
}

// ------------------------------------------------------- staff

export interface ReminderStatus {
  sent: { kind: ReminderKind; sentAt: string }[];
  stoppedAt: string | null;
  pausedAt: string | null;
  /** Null: no further reminder is planned. */
  next: { kind: ReminderKind; dueAt: string } | null;
}

/** For the sign-up rows in the admin. Claims without a row: left out. */
export async function reminderStatuses(
  claimIds: string[],
  now = new Date()
): Promise<Map<string, ReminderStatus>> {
  if (!claimIds.length) return new Map();
  return whenTableExists(async () => {
    const times = await OpsSettingsService.applicationReminders();
    const rows: { claim: ClaimRow; pause: Pause | null }[] = await db
      .select({ claim: claimsTable, pause: clientReminderPauses })
      .from(claimsTable)
      .leftJoin(
        clientReminderPauses,
        eq(clientReminderPauses.claimId, claimsTable.id)
      )
      .where(inArray(claimsTable.id, claimIds));
    const sends = await sendsOf(claimIds);
    const result = new Map<string, ReminderStatus>();
    for (const row of rows) {
      const own = sends
        .filter((s) => s.claimId === row.claim.id)
        .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
      const stopped = await stoppedAt(row.claim.userId);
      const next =
        row.claim.status === 'draft'
          ? nextReminder(factsOf(times, row, own, stopped), now)
          : null;
      result.set(row.claim.id, {
        sent: own.map((s) => ({
          kind: s.kind as ReminderKind,
          sentAt: s.sentAt.toISOString(),
        })),
        stoppedAt: stopped?.toISOString() ?? null,
        pausedAt: row.pause?.pausedAt?.toISOString() ?? null,
        next: next && { kind: next.kind, dueAt: next.dueAt.toISOString() },
      });
    }
    return result;
  }, new Map<string, ReminderStatus>());
}

/** While staff are in contact with the person. */
export async function setRemindersPaused(
  claimId: string,
  staffId: string,
  paused: boolean,
  now = new Date()
): Promise<ReminderStatus> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim || claim.caseType !== 'drv_refund')
    throw new ReminderError('Application not found', 404);
  if (claim.status !== 'draft')
    throw new ReminderError('This application is no longer open', 409);
  await db
    .insert(clientReminderPauses)
    .values({ claimId })
    .onConflictDoNothing({ target: clientReminderPauses.claimId });
  const [changed] = await db
    .update(clientReminderPauses)
    .set(
      paused
        ? { pausedAt: now, changedBy: staffId }
        : { pausedAt: null, resumedAt: now, changedBy: staffId }
    )
    .where(
      and(
        eq(clientReminderPauses.claimId, claimId),
        paused
          ? isNull(clientReminderPauses.pausedAt)
          : sql`${clientReminderPauses.pausedAt} is not null`
      )
    )
    .returning({ claimId: clientReminderPauses.claimId });
  if (changed)
    await db.insert(auditLogs).values({
      userId: staffId,
      action: paused
        ? 'application_reminders_paused'
        : 'application_reminders_resumed',
      resource: 'claim',
      resourceId: claimId,
    });
  return (await reminderStatuses([claimId], now)).get(claimId)!;
}

export type ReminderFigures = Record<
  ReminderKind,
  { sent: number; returned: number; ordered: number }
>;

/** What followed each of the two e-mails, over all applications. */
export async function reminderFigures(): Promise<ReminderFigures> {
  const total: ReminderFigures = {
    application_first: { sent: 0, returned: 0, ordered: 0 },
    application_second: { sent: 0, returned: 0, ordered: 0 },
  };
  const rows: {
    send: Send;
    lastActivityAt: Date | null;
    submittedAt: Date | null;
    placedAt: Date | null;
  }[] = await whenTableExists(
    () =>
      db
        .select({
          send: clientReminderSends,
          lastActivityAt: claimsTable.lastCustomerActivityAt,
          submittedAt: claimsTable.submittedAt,
          placedAt: refundOrders.placedAt,
        })
        .from(clientReminderSends)
        .innerJoin(claimsTable, eq(claimsTable.id, clientReminderSends.claimId))
        .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
        .where(inArray(clientReminderSends.kind, [...REMINDER_KINDS])),
    []
  );
  for (const claimId of new Set(rows.map((r) => r.send.claimId))) {
    const own = rows.filter((r) => r.send.claimId === claimId);
    const of = (kind: ReminderKind) =>
      own.find((r) => r.send.kind === kind)?.send ?? null;
    const outcome = reminderOutcome({
      first: of('application_first'),
      second: of('application_second'),
      lastActivityAt: own[0].lastActivityAt,
      orderedAt: own[0].placedAt ?? own[0].submittedAt,
    });
    for (const kind of REMINDER_KINDS)
      for (const what of ['sent', 'returned', 'ordered'] as const)
        if (outcome[kind][what]) total[kind][what]++;
  }
  return total;
}
