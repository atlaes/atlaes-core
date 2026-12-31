/**
 * Planning and sending optional e-mails (rules.ts). Nothing here writes an
 * e-mail: whoever builds one (to-do 151)
 *   1. plans it once per occasion with `planOptionalEmail`,
 *   2. every day goes through `optionalEmailsToTry`, in that order, and
 *      calls `sendOptionalEmail` with the check of its own conditions and
 *      the sending itself. One that is held today gives way from tomorrow.
 * There is no other way to send one: `sendOptionalEmail` asks for the
 * permission, the holds and the seven days every time, right before.
 */
import { and, desc, eq, inArray, isNotNull, lte, or } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  optionalEmails,
  type OptionalEmailRow,
} from '../../drizzle/schema/optional-contact';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { users } from '../../drizzle/schema/shared';
import { hasPrivacyStop } from '../client-mails/privacy-stop';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { isContactPaused } from '../payout-flow/readiness';
import { PAYMENT_PROBLEMS } from '../payout-emails/review-invitation';
import { optionalOptOutUrl } from './opt-out-link';
import { optionalPermission } from './permission';
import {
  compareOptional,
  scheduleOptional,
  type OptionalBlock,
  type OptionalEmailKind,
} from './rules';

type Executor = Pick<typeof db, 'select' | 'insert' | 'update'>;

/** One change at a time per client, so two e-mails cannot share a day. */
async function lockClient(tx: Executor, userId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  return !!row;
}

/** The last optional e-mail; one that may have gone out counts. */
async function lastSentOn(
  exec: Executor,
  userId: string
): Promise<IsoDate | null> {
  const rows = await exec
    .select({ sent: optionalEmails.sentAt, trying: optionalEmails.sendingAt })
    .from(optionalEmails)
    .where(
      and(
        eq(optionalEmails.userId, userId),
        inArray(optionalEmails.status, ['sent', 'sending'])
      )
    );
  const days = rows
    .map((r) => r.sent ?? r.trying)
    .filter((d): d is Date => !!d)
    .map((d) => todayBerlin(d))
    .sort();
  return days[days.length - 1] ?? null;
}

/** Everything still planned, with the days as they are now; not saved. */
async function planOf(
  exec: Executor,
  userId: string,
  now: Date
): Promise<{ rows: OptionalEmailRow[]; moved: OptionalEmailRow[] }> {
  const rows: OptionalEmailRow[] = await exec
    .select()
    .from(optionalEmails)
    .where(
      and(
        eq(optionalEmails.userId, userId),
        eq(optionalEmails.status, 'planned')
      )
    );
  const days = scheduleOptional(
    rows,
    await lastSentOn(exec, userId),
    todayBerlin(now)
  );
  const moved = rows.filter((row) => {
    const day = days.get(row.id)!;
    const same =
      row.plannedOn === day.plannedOn &&
      (row.movedReason ?? null) === day.movedReason;
    Object.assign(row, day);
    return !same;
  });
  return { rows, moved };
}

/** Works out the days of everything still planned; the due dates stay. */
async function replan(
  exec: Executor,
  userId: string,
  now: Date
): Promise<OptionalEmailRow[]> {
  const { rows, moved } = await planOf(exec, userId, now);
  for (const { id, plannedOn, movedReason } of moved)
    await exec
      .update(optionalEmails)
      .set({ plannedOn, movedReason, updatedAt: now })
      .where(eq(optionalEmails.id, id));
  return rows;
}

/**
 * Plans one e-mail for one occasion. The same key again changes nothing,
 * also after it was sent or cancelled. Null: no such client.
 */
export async function planOptionalEmail(
  input: {
    userId: string;
    claimId: string | null;
    kind: OptionalEmailKind;
    /** From ids, e.g. `referral:<claim id>`. */
    key: string;
    dueOn: IsoDate;
  },
  now = new Date()
): Promise<OptionalEmailRow | null> {
  const { key, ...values } = input;
  return db.transaction(async (tx: any) => {
    if (!(await lockClient(tx, input.userId))) return null;
    await tx
      .insert(optionalEmails)
      .values({ ...values, dedupeKey: key, plannedOn: input.dueOn })
      .onConflictDoNothing({ target: optionalEmails.dedupeKey });
    await replan(tx, input.userId, now);
    const [row] = await tx
      .select()
      .from(optionalEmails)
      .where(eq(optionalEmails.dedupeKey, key));
    return row;
  });
}

/** It no longer applies: for good. False: not planned (any more). */
export async function cancelOptionalEmail(
  id: string,
  reason: string,
  now = new Date()
): Promise<boolean> {
  const [found] = await db
    .select({ userId: optionalEmails.userId })
    .from(optionalEmails)
    .where(eq(optionalEmails.id, id));
  if (!found) return false;
  return db.transaction(async (tx: any) => {
    await lockClient(tx, found.userId);
    const [done] = await tx
      .update(optionalEmails)
      .set({
        status: 'cancelled',
        cancelReason: reason.slice(0, 200),
        updatedAt: now,
      })
      .where(
        and(eq(optionalEmails.id, id), eq(optionalEmails.status, 'planned'))
      )
      .returning({ id: optionalEmails.id });
    if (done) await replan(tx, found.userId, now);
    return !!done;
  });
}

type Stop = Extract<
  OptionalBlock,
  | 'not_given'
  | 'opted_out'
  | 'no_address'
  | 'privacy'
  | 'contact_paused'
  | 'payment_problem'
>;

/**
 * Whether this client may get optional e-mails today, whichever it is:
 * permission, address, privacy requests, and a pause of contact or a payment
 * problem on any of their claims. Null: yes. The seven days come on top.
 */
export async function optionalContactStop(
  userId: string,
  now = new Date()
): Promise<Stop | null> {
  const permission = await optionalPermission(userId);
  if (permission.state !== 'given') return permission.state;
  const [person] = await db
    .select({
      email: users.email,
      verified: users.emailVerified,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!person?.email || !person.verified || person.deletedAt)
    return 'no_address';
  const claims: (typeof claimsTable.$inferSelect)[] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.userId, userId));
  for (const claimId of [null, ...claims.map((c) => c.id)])
    if (await hasPrivacyStop({ userId, claimId, email: person.email }))
      return 'privacy';
  if (claims.some((c) => isContactPaused(c, todayBerlin(now))))
    return 'contact_paused';
  if (claims.some((c) => !!c.payoutHoldAt)) return 'payment_problem';
  const ids = claims.map((c) => c.id);
  if (!ids.length) return null;
  const [task] = await db
    .select({ id: payoutTasks.id })
    .from(payoutTasks)
    .where(
      and(
        inArray(payoutTasks.claimId, ids),
        eq(payoutTasks.status, 'open'),
        inArray(payoutTasks.kind, [...PAYMENT_PROBLEMS])
      )
    )
    .limit(1);
  const [release] = await db
    .select({ id: payoutReleases.id })
    .from(payoutReleases)
    .where(
      and(
        inArray(payoutReleases.claimId, ids),
        eq(payoutReleases.status, 'signed'),
        or(
          isNotNull(payoutReleases.heldAt),
          eq(payoutReleases.receiptStatus, 'not_received')
        )
      )
    )
    .limit(1);
  return task || release ? 'payment_problem' : null;
}

/** Why this e-mail does not go out now; null: it may. */
export async function optionalEmailBlock(
  id: string,
  now = new Date()
): Promise<OptionalBlock | null> {
  const [row] = await db
    .select()
    .from(optionalEmails)
    .where(eq(optionalEmails.id, id));
  if (!row) return 'unknown';
  if (row.status === 'cancelled') return 'cancelled';
  if (row.status !== 'planned') return 'already_sent';
  const stop = await optionalContactStop(row.userId, now);
  if (stop) return stop;
  const { rows } = await planOf(db, row.userId, now);
  const planned = rows.find((r) => r.id === id);
  if (!planned) return 'already_sent';
  return planned.plannedOn > todayBerlin(now) ? 'not_due' : null;
}

/**
 * What a daily run tries, in the order that decides who goes first: the
 * earlier due date, on a tie the company pension, referrals after both.
 */
export async function optionalEmailsToTry(
  now = new Date()
): Promise<OptionalEmailRow[]> {
  const rows: OptionalEmailRow[] = await db
    .select()
    .from(optionalEmails)
    .where(
      and(
        eq(optionalEmails.status, 'planned'),
        lte(optionalEmails.dueOn, todayBerlin(now))
      )
    );
  return rows.sort(
    (a, b) =>
      Number(a.kind === 'referral') - Number(b.kind === 'referral') ||
      compareOptional(a, b)
  );
}

export interface OptionalMail {
  textVersion: string;
  /**
   * The conditions of this e-mail, read again right before. `cancel`: it no
   * longer applies, for good. `hold`: not now; it is tried again and the
   * ones behind it do not wait for it after today.
   */
  recheck: () => Promise<null | { cancel: string } | { hold: string }>;
  /**
   * False: it did not go out and is tried again. An error leaves open
   * whether it did, so it is not repeated.
   */
  send: (to: {
    email: string;
    userId: string;
    claimId: string | null;
    /** Has to be in the e-mail. */
    optOutUrl: string;
  }) => Promise<boolean>;
}

/** The only way an optional e-mail goes out. Safe to repeat. */
export async function sendOptionalEmail(
  id: string,
  mail: OptionalMail,
  now = new Date()
): Promise<{ sent: true } | { sent: false; block: OptionalBlock }> {
  const no = (block: OptionalBlock) => ({ sent: false as const, block });
  const first = await optionalEmailBlock(id, now);
  if (first) return no(first);
  const relevant = await mail.recheck();
  if (relevant && 'cancel' in relevant)
    await cancelOptionalEmail(id, relevant.cancel, now);
  if (relevant) return no('not_relevant');

  const [known] = await db
    .select({ userId: optionalEmails.userId })
    .from(optionalEmails)
    .where(eq(optionalEmails.id, id));
  if (!known) return no('unknown');
  // Written down before it is sent, so that two runs send it once.
  const taken = await db.transaction(
    async (tx: any): Promise<OptionalBlock | OptionalEmailRow> => {
      await lockClient(tx, known.userId);
      const row = (await replan(tx, known.userId, now)).find(
        (r) => r.id === id
      );
      if (!row) return 'already_sent';
      const permission = await optionalPermission(known.userId, tx);
      if (permission.state !== 'given') return permission.state;
      if (row.plannedOn > todayBerlin(now)) return 'not_due';
      // Two that are due today: the one that goes first moves the other,
      // so `replan` has given only one of them this day.
      const [mine] = await tx
        .update(optionalEmails)
        .set({
          status: 'sending',
          permissionId: permission.id,
          textVersion: mail.textVersion,
          attempts: row.attempts + 1,
          sendingAt: now,
          updatedAt: now,
        })
        .where(eq(optionalEmails.id, id))
        .returning();
      return mine;
    }
  );
  if (typeof taken === 'string') return no(taken);

  const [person] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, taken.userId));
  let ok = false;
  try {
    ok = await mail.send({
      email: person.email,
      userId: taken.userId,
      claimId: taken.claimId,
      optOutUrl: optionalOptOutUrl(taken.userId),
    });
  } catch (error) {
    logger.error('Optional e-mail: not certain whether it went out', {
      id,
      ...toErrorMeta(error),
    });
    return no('failed');
  }
  await db.transaction(async (tx: any) => {
    await lockClient(tx, taken.userId);
    await tx
      .update(optionalEmails)
      .set(
        ok
          ? { status: 'sent', sentAt: now, updatedAt: now }
          : { status: 'planned', sendingAt: null, updatedAt: now }
      )
      .where(eq(optionalEmails.id, id));
    // The others move on the day one really went out.
    await replan(tx, taken.userId, now);
  });
  return ok ? { sent: true } : no('failed');
}

/** For the staff screen: everything planned, sent or cancelled. */
export async function optionalEmailsOf(
  userId: string,
  now = new Date()
): Promise<OptionalEmailRow[]> {
  const rows: OptionalEmailRow[] = await db
    .select()
    .from(optionalEmails)
    .where(eq(optionalEmails.userId, userId))
    .orderBy(desc(optionalEmails.createdAt));
  const planned = new Map(
    (await planOf(db, userId, now)).rows.map((r) => [r.id, r])
  );
  return rows.map((r) => planned.get(r.id) ?? r);
}
