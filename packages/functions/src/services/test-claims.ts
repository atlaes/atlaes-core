/**
 * Claims of the automatic tests (utils/e2e.ts), left out of the management
 * and law firm figures. Test clients made by hand cannot be told apart.
 */

import { eq, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { E2E_EMAIL_DOMAIN, isE2eTestAddress } from '../utils/e2e';
import { claimsTable } from '../drizzle/schema/claims';
import { users } from '../drizzle/schema/shared';

export async function testClaimIds(): Promise<Set<string>> {
  const rows: { id: string; email: string }[] = await db
    .select({ id: claimsTable.id, email: users.email })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(sql`lower(${users.email}) like ${`%@${E2E_EMAIL_DOMAIN}%`}`);
  return new Set(
    rows.filter((r) => isE2eTestAddress(r.email)).map((r) => r.id)
  );
}
