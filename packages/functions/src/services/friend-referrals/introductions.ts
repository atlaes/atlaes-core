/**
 * Who introduced whom. A page visit records nothing: an introduction needs
 * the friend's e-mail address or account, given together with the code.
 */
import { randomBytes } from 'crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  friendCodes,
  friendReferrals,
  type FriendReferral,
} from '../../drizzle/schema/friend-referrals';
import { leads } from '../../drizzle/schema/leads';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import {
  codeFromBytes,
  normaliseFriendCode,
  type FriendEntry,
} from '../../utils/friend-referral-rules';
import { logger, toErrorMeta } from '../../utils/logger';
import { recordServiceEvent } from '../service-events';
import type { Executor } from '../staff-tasks/store';
import { firstOrderAt, gprClaimsOf } from './facts';

export class FriendReferralError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 409
  ) {
    super(message);
  }
}

/** In a request body: anything that is no code is left out, never an error. */
export const friendCodeField = z.unknown().transform(normaliseFriendCode);

export const audit = (
  tx: Executor,
  actorId: string,
  action: string,
  resource: 'friend_referral' | 'friend_reward' | 'friend_code',
  resourceId: string,
  details: Record<string, unknown>
) =>
  tx
    .insert(auditLogs)
    .values({ userId: actorId, action, resource, resourceId, details });

export type Outcome =
  | 'recorded'
  | 'already_recorded'
  | 'unknown_code'
  | 'self'
  | 'existing_client';

export interface NewIntroduction {
  referrerId: string;
  email: string;
  entry: FriendEntry;
  introducedAt: Date;
  dayOnly?: boolean;
  note?: string | null;
  createdBy?: string | null;
}

/** Checks and records one introduction; the first date stands. */
export async function addIntroduction(
  tx: Executor,
  i: NewIntroduction
): Promise<{ outcome: Outcome; row: FriendReferral | null }> {
  const email = i.email.trim().toLowerCase();
  const [referrer] = await tx
    .select({
      email: sql<string>`lower(${users.email})`,
      role: users.role,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, i.referrerId));
  if (!referrer || referrer.deletedAt || referrer.role !== 'user')
    return { outcome: 'unknown_code', row: null };
  const [friend] = await tx
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email));
  // Also under an address they used for the eligibility check.
  const [ownLead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(
      and(eq(leads.userId, i.referrerId), eq(sql`lower(${leads.email})`, email))
    )
    .limit(1);
  if (referrer.email === email || friend?.id === i.referrerId || ownLead)
    return { outcome: 'self', row: null };
  if (friend) {
    const ordered = firstOrderAt(await gprClaimsOf(tx, friend.id));
    if (friend.role !== 'user' || (ordered && ordered <= i.introducedAt))
      return { outcome: 'existing_client', row: null };
  }
  const [row] = await tx
    .insert(friendReferrals)
    .values({
      referrerId: i.referrerId,
      friendEmail: email,
      friendUserId: friend?.id ?? null,
      entry: i.entry,
      introducedAt: i.introducedAt,
      dayOnly: i.dayOnly ?? false,
      note: i.note ?? null,
      createdBy: i.createdBy ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const [known] = await tx
      .select()
      .from(friendReferrals)
      .where(
        and(
          eq(friendReferrals.referrerId, i.referrerId),
          eq(friendReferrals.friendEmail, email)
        )
      );
    return { outcome: 'already_recorded', row: known ?? null };
  }
  await recordServiceEvent(
    {
      event: 'referral_made',
      key: `friend:${row.id}`,
      userId: i.referrerId,
      source: i.entry === 'staff' ? 'staff_entry' : 'friend_code',
      route: i.entry === 'staff' ? 'staff' : 'unknown',
      reference: row.id,
      occurredAt: i.introducedAt,
      actorId: i.createdBy ?? null,
    },
    tx as typeof db
  );
  return { outcome: 'recorded', row };
}

/**
 * The friend gave their address together with a code. Never throws and
 * answers nothing the visitor could see: it must not hold up the form, nor
 * tell whether the address has an account.
 */
export async function introduceByCode(i: {
  code: unknown;
  email: string;
  entry: Exclude<FriendEntry, 'staff'>;
}): Promise<Outcome | null> {
  const code = normaliseFriendCode(i.code);
  if (!code) return null;
  try {
    const [owner] = await db
      .select({ userId: friendCodes.userId })
      .from(friendCodes)
      .where(eq(friendCodes.code, code));
    if (!owner) return 'unknown_code';
    const { outcome } = await db.transaction((tx) =>
      addIntroduction(tx, {
        referrerId: owner.userId,
        email: i.email,
        entry: i.entry,
        introducedAt: new Date(),
      })
    );
    return outcome;
  } catch (error) {
    logger.error('Friend referral not recorded', toErrorMeta(error));
    return null;
  }
}

/** The personal code of a client, made the first time it is needed. */
export async function codeFor(
  tx: Executor,
  userId: string
): Promise<{ code: string; created: boolean }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [made] = await tx
      .insert(friendCodes)
      .values({ userId, code: codeFromBytes(randomBytes(16)) })
      .onConflictDoNothing()
      .returning({ code: friendCodes.code });
    if (made) return { code: made.code, created: true };
    const [known] = await tx
      .select({ code: friendCodes.code })
      .from(friendCodes)
      .where(eq(friendCodes.userId, userId));
    if (known) return { code: known.code, created: false };
    // The code belongs to somebody else: try another one.
  }
  throw new Error('No free friend code found');
}

/**
 * Connects introductions with the accounts opened since: by the address, or
 * by the eligibility record of that address. Returns how many.
 */
export async function linkFriends(): Promise<number> {
  const open: { id: string; referrerId: string; friend: string | null }[] =
    await db
      .select({
        id: friendReferrals.id,
        referrerId: friendReferrals.referrerId,
        friend: sql<string | null>`coalesce(
          (select u.id from ${users} u where lower(u.email) = "friend_referrals"."friend_email" limit 1),
          (select l.user_id from ${leads} l where lower(l.email) = "friend_referrals"."friend_email" and l.user_id is not null order by l.created_at limit 1)
        )`,
      })
      .from(friendReferrals)
      .where(isNull(friendReferrals.friendUserId));
  let linked = 0;
  for (const r of open) {
    if (!r.friend) continue;
    const self = r.friend === r.referrerId;
    await db
      .update(friendReferrals)
      .set({
        friendUserId: r.friend,
        ...(self
          ? {
              voidedAt: new Date(),
              voidReason: 'The address belongs to the referrer',
            }
          : {}),
      })
      .where(
        and(eq(friendReferrals.id, r.id), isNull(friendReferrals.friendUserId))
      );
    linked += 1;
  }
  return linked;
}
