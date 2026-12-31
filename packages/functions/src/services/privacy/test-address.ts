/**
 * The test-data tool accepts an account only if its address was a reserved
 * test address from the day it was created. Staff can change the address of
 * a client, so today's address alone shows nothing. Only reads.
 *
 * Proven when all of this is true:
 * 1. today's address is a test address;
 * 2. the entry `user_created`, which the platform writes together with the
 *    account, names a test address;
 * 3. every recorded change of the address names test addresses only, before
 *    and after: the changes on the claims of the account, and any change
 *    from or to today's address (its claim may be gone).
 * Without the entry of 2. nothing is proven and the account is refused.
 */

import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { claimWorkflowStates, claimsTable } from '../../drizzle/schema/claims';
import { auditLogs } from '../../drizzle/schema/shared';
import { isTestAddress } from '../../utils/test-data-rules';
import type { Tx } from './erase';

/** `addresses`: today's address by the id of the account. */
export async function withoutProof(
  tx: Tx,
  addresses: Map<string, string>
): Promise<string[]> {
  const ids = [...addresses.keys()];
  if (!ids.length) return [];
  const created: { id: string; email: string | null }[] = await tx
    .select({
      id: sql<string>`${auditLogs.resourceId}::text`,
      email: sql<string | null>`${auditLogs.details}->>'email'`,
    })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, 'user_created'),
        inArray(sql`${auditLogs.resourceId}::text`, ids)
      )
    );
  const claims: { id: string; userId: string }[] = await tx
    .select({ id: claimsTable.id, userId: claimsTable.userId })
    .from(claimsTable)
    .where(inArray(claimsTable.userId, ids));
  const claimIds = claims.map((c) => c.id);
  const none = sql`false`;
  const emails = [...addresses.values()].map((e) => e.trim().toLowerCase());
  // The same change is written in both places; one of them may be gone.
  const changesIn = async (
    claimId: any,
    facts: any,
    table: any,
    action: any
  ): Promise<{ claimId: string; before: string; after: string }[]> => {
    const before = sql<string>`${facts}->'before'->>'email'`;
    const after = sql<string>`${facts}->'after'->>'email'`;
    return tx
      .select({ claimId: sql<string>`${claimId}::text`, before, after })
      .from(table)
      .where(
        and(
          action,
          sql`coalesce(${before}, ${after}) is not null`,
          or(
            claimIds.length ? inArray(sql`${claimId}::text`, claimIds) : none,
            inArray(sql`lower(${before})`, emails),
            inArray(sql`lower(${after})`, emails)
          )
        )
      );
  };
  const changes = [
    ...(await changesIn(
      auditLogs.resourceId,
      auditLogs.details,
      auditLogs,
      eq(auditLogs.action, 'claim_client_details_updated')
    )),
    ...(await changesIn(
      claimWorkflowStates.claimId,
      claimWorkflowStates.metadata,
      claimWorkflowStates,
      sql`${claimWorkflowStates.metadata}->>'action' = 'client_details_update'`
    )),
  ];
  return ids.filter((id) => {
    const email = addresses.get(id)!;
    const address = email.trim().toLowerCase();
    const first = created.filter((c) => c.id === id);
    const own = changes.filter(
      (c) =>
        claims.some((k) => k.id === c.claimId && k.userId === id) ||
        [c.before, c.after].some((e) => e?.trim().toLowerCase() === address)
    );
    return !(
      isTestAddress(email) &&
      first.length &&
      first.every((c) => isTestAddress(c.email)) &&
      own.every((c) => isTestAddress(c.before) && isTestAddress(c.after))
    );
  });
}
