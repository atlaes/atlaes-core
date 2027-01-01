/**
 * Whether a client allows optional e-mails (rules.ts, `permissionOf`): one
 * record per person, for all claims and services. No record means no.
 * The opt-outs from review requests and from reminders are read where they
 * are kept, never copied.
 */
import { desc, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { reviewOptOuts } from '../../drizzle/schema/after-payout';
import { clientReminderStops } from '../../drizzle/schema/client-reminders';
import { optionalContactChoices } from '../../drizzle/schema/optional-contact';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { userOfOptionalToken } from './opt-out-link';
import { permissionOf, type ContactChoice, type Permission } from './rules';

type Executor = Pick<typeof db, 'select' | 'insert'>;

const newestChoice = (userId: string, exec: Executor) =>
  exec
    .select({
      id: optionalContactChoices.id,
      choice: optionalContactChoices.choice,
      byStaff: sql<boolean>`${optionalContactChoices.source} = 'staff'`,
      at: optionalContactChoices.createdAt,
    })
    .from(optionalContactChoices)
    .where(eq(optionalContactChoices.userId, userId))
    .orderBy(desc(optionalContactChoices.createdAt))
    .limit(1);

/**
 * Later than what it follows, also within one millisecond: of two words the
 * newer one counts, and only the time tells which that is.
 */
const timeAfter = (...earlier: (Date | null | undefined)[]): Date =>
  new Date(
    Math.max(Date.now(), ...earlier.flatMap((d) => (d ? [+d + 1] : [])))
  );

export async function optionalPermission(
  userId: string,
  exec: Executor = db
): Promise<Permission> {
  const [review] = await exec
    .select({ at: reviewOptOuts.createdAt })
    .from(reviewOptOuts)
    .where(eq(reviewOptOuts.userId, userId))
    .limit(1);
  const [stop] = await exec
    .select({ at: clientReminderStops.stoppedAt })
    .from(clientReminderStops)
    .where(eq(clientReminderStops.userId, userId))
    .limit(1);
  return permissionOf({
    choices: await newestChoice(userId, exec),
    reviewOptOutAt: review?.at ?? null,
    remindersStoppedAt: stop?.at ?? null,
  });
}

/**
 * When the client refused all optional e-mails; null: they did not. For the
 * review request and the reminders, which end with it. "Not asked" does not
 * stop those two. Also answers before migration 0135 ran.
 */
export async function optionalOptOutAt(userId: string): Promise<Date | null> {
  const [last] = await whenTableExists(() => newestChoice(userId, db), []);
  return last?.choice === 'opted_out' ? last.at : null;
}

/** `client_only`: the client opted out themselves, so only they undo it. */
export type RecordResult = 'ok' | 'no_client' | 'client_only';

async function record(
  userId: string,
  choice: ContactChoice,
  entry: {
    source: string;
    textVersion?: string;
    note?: string;
    staffId?: string | null;
    claimId?: string | null;
  }
): Promise<RecordResult> {
  return db.transaction(async (tx: any): Promise<RecordResult> => {
    // One at a time per person, so that a repeated click adds nothing.
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!person) return 'no_client';
    const [last] = await newestChoice(userId, tx);
    const optedOut = last?.choice === 'opted_out';
    if (choice === 'cleared' && optedOut && !last.byStaff) return 'client_only';
    // The client's own word is kept beside an entry of staff.
    const same =
      choice === 'cleared'
        ? !optedOut
        : choice === 'opted_out' &&
          optedOut &&
          (!last.byStaff || entry.source === 'staff');
    if (same) return 'ok';
    // A permission also follows an opt-out from reviews or reminders.
    const [review] = await tx
      .select({ at: reviewOptOuts.createdAt })
      .from(reviewOptOuts)
      .where(eq(reviewOptOuts.userId, userId));
    const [stop] = await tx
      .select({ at: clientReminderStops.stoppedAt })
      .from(clientReminderStops)
      .where(eq(clientReminderStops.userId, userId));
    const now = timeAfter(last?.at, review?.at, stop?.at);
    await tx.insert(optionalContactChoices).values({
      userId,
      choice,
      source: entry.source,
      textVersion: entry.textVersion ?? null,
      note: entry.note ?? null,
      createdBy: entry.staffId ?? null,
      createdAt: now,
    });
    await tx.insert(auditLogs).values({
      userId: entry.staffId ?? null,
      action: `optional_emails_${choice}`,
      resource: entry.claimId ? 'claim' : 'user',
      resourceId: entry.claimId ?? userId,
      details: { source: entry.source, note: entry.note ?? null },
    });
    return 'ok';
  });
}

/**
 * The client allowed optional e-mails, in a text they read (`textVersion`).
 * Nothing calls this yet: where and with which text is not decided.
 */
export const recordPermission = (
  userId: string,
  entry: { source: string; textVersion: string }
): Promise<RecordResult> => record(userId, 'given', entry);

/** Staff: the client said so, or an entry of staff was a mistake. */
export const setOptOutByStaff = (
  userId: string,
  input: { optedOut: boolean; note: string },
  by: { staffId: string; claimId: string }
): Promise<RecordResult> =>
  record(userId, input.optedOut ? 'opted_out' : 'cleared', {
    source: 'staff',
    note: input.note,
    ...by,
  });

/** The link in an optional e-mail; false: not one of ours. */
export async function optOutByLink(token: string): Promise<boolean> {
  const userId = userOfOptionalToken(token);
  if (!userId) return false;
  return (await record(userId, 'opted_out', { source: 'email_link' })) === 'ok';
}

/** The source of the entry `endPermission` writes. */
export const REVIEW_TAKEN_BACK = 'review_opt_out_removed';

/** Since when a permission stands. Also answers before migration 0135 ran. */
export async function permissionGivenAt(userId: string): Promise<Date | null> {
  const [last] = await whenTableExists(() => newestChoice(userId, db), []);
  return last?.choice === 'given' ? last.at : null;
}

/**
 * Staff took back an opt-out from review requests: the permission from
 * before it does not come back, the client has to be asked again.
 */
export async function endPermission(
  tx: Executor,
  userId: string,
  by: { staffId: string | null; note: string }
): Promise<void> {
  const [last] = await newestChoice(userId, tx);
  await tx.insert(optionalContactChoices).values({
    userId,
    choice: 'cleared',
    source: REVIEW_TAKEN_BACK,
    note: by.note,
    createdBy: by.staffId,
    createdAt: timeAfter(last?.at),
  });
}
