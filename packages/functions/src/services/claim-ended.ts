import { sql } from 'drizzle-orm';
import { claimsTable, contractWithdrawals } from '../drizzle/schema/claims';

export type EndedState = 'withdrawn' | 'rejected' | 'completed';

/**
 * Withdrawn, rejected or completed; null while the claim goes on. A
 * withdrawal recorded as not effective counts until its hold is resolved.
 * For queries on claimsTable; select it nested (sql`${endedState}`), or
 * drizzle drops the table names inside.
 */
export const endedState = sql`(case when exists (select 1 from ${contractWithdrawals} where ${contractWithdrawals.claimId} = ${claimsTable.id} and (${contractWithdrawals.notEffectiveAt} is null or ${claimsTable.submissionHold} = 'withdrawal_received')) then 'withdrawn' when ${claimsTable.status} in ('rejected', 'completed') then ${claimsTable.status} end)`;
