/**
 * The payout right of a law firm belongs to a person of the firm: "Internal
 * authority does not extend to Katja's firm actions" (launch handover v1.2).
 * ATLAES staff can be firm members to look at the portal, without that right.
 */

import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { isNamedAdmin } from '../utils/admin-allowlist';
import { lawFirmMembers, lawFirms, users } from '../drizzle/schema/shared';

export const STAFF_WITHOUT_PAYOUT_RIGHT =
  'Invalid rights: this person is ATLAES staff. Only a person who works at the law firm can have the payout right.';

/** A named admin counts before the first sign-in, too. */
export const isAtlaesStaff = (user: {
  role: string | null;
  email: string | null;
}): boolean => user.role === 'admin' || isNamedAdmin(user.email);

export async function refusePayoutRightForStaff(
  tx: any,
  userId: string
): Promise<void> {
  const [user] = await tx
    .select({ role: users.role, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (user && isAtlaesStaff(user)) throw new Error(STAFF_WITHOUT_PAYOUT_RIGHT);
}

/** Staff who were given the right before it was refused, for a manager. */
export async function staffWithPayoutRight(): Promise<
  { email: string; firm: string }[]
> {
  const rows = await db
    .select({ role: users.role, email: users.email, firm: lawFirms.name })
    .from(lawFirmMembers)
    .innerJoin(users, eq(users.id, lawFirmMembers.userId))
    .innerJoin(lawFirms, eq(lawFirms.id, lawFirmMembers.lawFirmId))
    .where(
      and(
        eq(lawFirmMembers.active, true),
        eq(lawFirmMembers.rightPayouts, true)
      )
    )
    .orderBy(lawFirms.name, users.email);
  return rows
    .filter(isAtlaesStaff)
    .map(({ email, firm }: { email: string; firm: string }) => ({
      email,
      firm,
    }));
}
