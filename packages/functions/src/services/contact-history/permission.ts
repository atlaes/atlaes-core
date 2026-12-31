/**
 * Whether a client allows optional e-mails (rules.ts, `permissionOf`): one
 * record per person, for all claims and services. No record means no.
 * The opt-outs from review requests and from reminders are read where they
 * are kept, never copied.
 */
import { desc, eq } from 'drizzle-orm';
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
      at: optionalContactChoices.createdAt,
    })
    .from(optionalContactChoices)
    .where(eq(optionalContactChoices.userId, userId))
    .orderBy(desc(optionalContactChoices.createdAt))
    .limit(1);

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
): Promise<boolean> {
  return db.transaction(async (tx: any) => {
    // One at a time per person, so that a repeated click adds nothing.
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    if (!person) return false;
    const [last] = await newestChoice(userId, tx);
    const same =
      choice === 'cleared'
        ? last?.choice !== 'opted_out'
        : choice === 'opted_out' && last?.choice === 'opted_out';
    if (same) return true;
    const now = new Date();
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
    return true;
  });
}

/**
 * The client allowed optional e-mails, in a text they read (`textVersion`).
 * Nothing calls this yet: where and with which text is not decided.
 */
export const recordPermission = (
  userId: string,
  entry: { source: string; textVersion: string }
): Promise<boolean> => record(userId, 'given', entry);

/** Staff: the client said so, or an entry was a mistake. */
export const setOptOutByStaff = (
  userId: string,
  input: { optedOut: boolean; note: string },
  by: { staffId: string; claimId: string }
): Promise<boolean> =>
  record(userId, input.optedOut ? 'opted_out' : 'cleared', {
    source: 'staff',
    note: input.note,
    ...by,
  });

/** The link in an optional e-mail; false: not one of ours. */
export async function optOutByLink(token: string): Promise<boolean> {
  const userId = userOfOptionalToken(token);
  return !!userId && record(userId, 'opted_out', { source: 'email_link' });
}
