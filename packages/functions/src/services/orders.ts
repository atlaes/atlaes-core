/**
 * The order of a GPR refund service (handover v1.2 ch. 03, "Keep the order
 * boundary"). One row per claim in claims.refund_orders, written with the
 * client's "Order refund service with obligation to pay".
 *
 *   Has this person ordered?   personHasOrdered({ userId, email })
 *   Has this claim an order?   getOrder(claimId), or orderedCondition(…)
 *                              inside a query
 *
 * Order first, then identity: a claim with order_flow 'order_first' is
 * ordered without the certified A1002 (PAPERS_AFTER_ORDER). It arrives
 * afterwards; until then the ATLAES check does not start and nothing goes
 * to the firm. Drafts from before migration 0082 have order_flow NULL and
 * keep the old step order.
 */

import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../utils/db';
import {
  claimDocuments,
  claimsTable,
  type ClaimCaseType,
  type ClaimDocumentRole,
  type ClaimStepName,
} from '../drizzle/schema/claims';
import {
  refundOrders,
  type RefundOrder,
} from '../drizzle/schema/refund-orders';
import { users } from '../drizzle/schema/shared';
import { SURVIVOR_CLAIM_TYPE } from './survivor-claim';

export const ORDER_FIRST = 'order_first';

/**
 * The step order of claims started from now on. NULL would give new claims
 * the old order again; claims already started keep what they have.
 */
export function orderFlowForNewClaim(caseType: ClaimCaseType): string | null {
  return caseType === 'drv_refund' ? ORDER_FIRST : null;
}

export function isOrderFirst(claim: { orderFlow?: string | null }): boolean {
  return claim.orderFlow === ORDER_FIRST;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The id names a GPR claim of this client. */
export async function isOwnGprClaim(
  claimId: unknown,
  userId: string
): Promise<boolean> {
  if (typeof claimId !== 'string' || !UUID.test(claimId)) return false;
  const [row] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.id, claimId),
        eq(claimsTable.userId, userId),
        eq(claimsTable.caseType, 'drv_refund')
      )
    )
    .limit(1);
  return !!row;
}

/** What may still be missing when the order is placed (open client question). */
export const PAPERS_AFTER_ORDER: readonly ClaimDocumentRole[] = [
  'certified_id_form',
];
/** The intake steps those papers belong to. */
export const STEPS_AFTER_ORDER: readonly ClaimStepName[] = [
  'identityConfirmationForm',
];

/** Papers an ordered claim still waits for, from the roles on file. */
export function missingPapers(
  claim: { orderFlow?: string | null },
  rolesOnFile: readonly string[]
): ClaimDocumentRole[] {
  if (!isOrderFirst(claim)) return [];
  return PAPERS_AFTER_ORDER.filter((role) => !rolesOnFile.includes(role));
}

export async function missingPapersOf(
  claim: { id: string; orderFlow?: string | null },
  exec: any = db
): Promise<ClaimDocumentRole[]> {
  if (!isOrderFirst(claim)) return [];
  const rows: { role: string }[] = await exec
    .select({ role: claimDocuments.documentRole })
    .from(claimDocuments)
    .where(eq(claimDocuments.claimId, claim.id));
  return missingPapers(
    claim,
    rows.map((r) => r.role)
  );
}

export interface OrderInput {
  claimId: string;
  userId: string;
  placedAt: Date;
  terms: { version: string; ip: string | null } | null;
  /** NULL when the page did not ask (older app versions). */
  earlyStart: boolean | null;
  /** Wording of the tick and of the consequences sentence, as shown. */
  termsTextVersion?: string | null;
  consequencesTextVersion?: string | null;
}

/** Writes the order; a second call for the same claim changes nothing. */
export async function placeOrder(tx: any, input: OrderInput): Promise<void> {
  await tx
    .insert(refundOrders)
    .values({
      claimId: input.claimId,
      userId: input.userId,
      placedAt: input.placedAt,
      termsVersion: input.terms?.version ?? null,
      termsAcceptedAt: input.terms ? input.placedAt : null,
      termsAcceptedIp: input.terms?.ip ?? null,
      earlyStart: input.earlyStart,
      termsTextVersion: input.termsTextVersion ?? null,
      consequencesTextVersion: input.consequencesTextVersion ?? null,
    })
    .onConflictDoNothing({ target: refundOrders.claimId });
}

export async function getOrder(claimId: string): Promise<RefundOrder | null> {
  const [row] = await db
    .select()
    .from(refundOrders)
    .where(eq(refundOrders.claimId, claimId))
    .limit(1);
  return row ?? null;
}

/**
 * True for a GPR claim with an order. `claim` is claimsTable, or the alias
 * of claims.claims in the query (sql.raw('c')). The submission counts as
 * well: a claim submitted while a deploy is under way has no order row.
 */
export function orderedCondition(
  claim: SQL | typeof claimsTable
): SQL<boolean> {
  return sql<boolean>`(${claim}.submitted_at is not null
    or ${claim}.status in ('submitted', 'processing', 'completed')
    or exists (select 1 from claims.refund_orders o where o.claim_id = ${claim}.id))`;
}

/** The former address in one e-mail change (client-details-admin.ts). */
const formerEmail = sql`lower(h.metadata->'before'->>'email')`;
const emailChanges = (userId: SQL | typeof users.id) => sql`
  claims.claim_workflow_states h
  join claims.claims hc on hc.id = h.claim_id
  where hc.user_id = ${userId}
    and h.metadata->>'action' = 'client_details_update'
    and h.metadata->'before'->>'email' is not null`;

/** Nobody else signs in with this address today. */
const unused = (email: SQL) =>
  sql`not exists (select 1 from shared.users other where lower(other.email) = ${email})`;

/**
 * Every address of an account, lower case: today's and the former ones. A
 * former address another account uses by now belongs to that person.
 */
export async function emailsOfAccount(userId: string): Promise<string[]> {
  const rows = await db.execute(sql`
    select lower(u.email) as email from shared.users u where u.id = ${userId}
    union
    select ${formerEmail} from ${emailChanges(sql`${userId}`)}
      and ${unused(formerEmail)}`);
  return (rows as unknown as { email: string | null }[]).flatMap((r) =>
    r.email ? [r.email.trim()] : []
  );
}

/**
 * Whether this person has ordered the refund of their own contributions:
 * by account, or by any address the account has or had. An order stays an
 * order when the case is closed later. A surviving-spouse claim is another
 * refund and does not count.
 */
export async function personHasOrdered(person: {
  userId?: string | null;
  email?: string | null;
}): Promise<boolean> {
  const email = person.email?.trim().toLowerCase();
  if (!person.userId && !email) return false;
  const [row] = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(
      and(
        eq(claimsTable.caseType, 'drv_refund'),
        sql`${claimsTable.claimType} is distinct from ${SURVIVOR_CLAIM_TYPE}`,
        or(
          person.userId ? eq(users.id, person.userId) : undefined,
          email ? sql`lower(${users.email}) = ${email}` : undefined,
          email
            ? sql`(${unused(sql`${email}`)} and exists (
                select 1 from ${emailChanges(users.id)}
                  and ${formerEmail} = ${email}))`
            : undefined
        ),
        orderedCondition(claimsTable)
      )
    )
    .limit(1);
  return !!row;
}
