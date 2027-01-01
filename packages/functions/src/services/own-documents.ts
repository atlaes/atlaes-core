import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  notExists,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../utils/db';
import { documents } from '../drizzle/schema/shared';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import { payoutDecisions } from '../drizzle/schema/payout';
import type { SiteService } from '../utils/site-service';
import { uninvitedCases } from './payout-flow/client-cases';
import { KIND_COLUMNS, onSite } from './service-scope';

/** Stored under a person's id, but shown elsewhere under other rules. */
const NOT_IN_OWN_LIST = [
  // Transfer evidence: on the payout once staff published it.
  'payment_confirmation',
  // Uploaded by the law firm: only in its portal, by rights.
  'drv_letter',
  'correspondence',
  // Of a check of another pension: listed there.
  'service_check',
  // The application form staff prepared (services/manual-application).
  'manual_application',
];

/** On a client site: not the documents of the other service's claims only. */
async function ofThisSite(userId: string, site: SiteService | null) {
  if (!site) return undefined;
  const claims = await db
    .select({ id: claimsTable.id, ...KIND_COLUMNS })
    .from(claimsTable)
    .where(eq(claimsTable.userId, userId));
  const ids = (own: boolean) =>
    claims
      .filter((c: (typeof claims)[number]) => onSite(site, c) === own)
      .map((c: (typeof claims)[number]) => c.id as string);
  const [own, others] = [ids(true), ids(false)];
  if (!others.length) return undefined;
  const attachedTo = (claimIds: string[]) =>
    db
      .select({ id: claimDocuments.id })
      .from(claimDocuments)
      .where(
        and(
          eq(claimDocuments.documentId, documents.id),
          inArray(claimDocuments.claimId, claimIds)
        )
      );
  return and(
    // Letters and payout files are stored under their claim.
    notInArray(sql`split_part(${documents.s3Key}, '/', 2)`, others),
    or(
      notExists(attachedTo(others)),
      own.length ? exists(attachedTo(own)) : undefined
    )
  );
}

/**
 * The documents a person uploaded for their own case, oldest first. `site`:
 * the client site that asks.
 */
export async function listOwnDocuments(
  userId: string,
  site: SiteService | null = null
) {
  // Nor the decision of a payout nobody has invited the client to yet.
  const hidden = [
    ...(await uninvitedCases(
      await db
        .select({ id: claimsTable.id, payoutOnly: claimsTable.payoutOnly })
        .from(claimsTable)
        .where(
          and(eq(claimsTable.userId, userId), eq(claimsTable.payoutOnly, true))
        )
    )),
  ];
  return db
    .select({
      id: documents.id,
      fileName: documents.fileName,
      fileType: documents.fileType,
      fileSize: documents.fileSize,
      documentType: documents.documentType,
      status: documents.status,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.userId, userId),
        await ofThisSite(userId, site),
        // A decision staff recorded is internal until it is published.
        sql`not exists (select 1 from ${payoutDecisions} where ${payoutDecisions.documentId} = ${documents.id} and ${payoutDecisions.publishedAt} is null and ${payoutDecisions.createdBy} is distinct from ${documents.userId} and ${documents.documentType} = 'drv_refund_decision')`,
        hidden.length
          ? notExists(
              db
                .select({ id: payoutDecisions.id })
                .from(payoutDecisions)
                .where(
                  and(
                    eq(payoutDecisions.documentId, documents.id),
                    inArray(payoutDecisions.claimId, hidden)
                  )
                )
            )
          : undefined,
        or(
          isNull(documents.documentType),
          notInArray(documents.documentType, NOT_IN_OWN_LIST)
        )
      )
    )
    .orderBy(documents.createdAt);
}
