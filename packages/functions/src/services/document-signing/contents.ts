/**
 * Since when a signed document prints what it prints now. Noted with every
 * change of a claim (identity-signature-task.ts), so that a scan from
 * before the last change is never taken for the new details, whichever
 * way it is confirmed.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  documentAuthorisations,
  documentContents as table,
} from '../../drizzle/schema/document-authorisations';
import { auditLogs } from '../../drizzle/schema/shared';
import { whenTableExists } from '../../utils/missing-table';
import {
  completedSince,
  papersOnRoute,
  sameContent,
  type PaperDetails,
  type SignablePaper,
} from './rules';
import { contentKey, contentOf, versionsOf } from './store';

/** Audit entries of staff changes to what the documents print. */
export const DETAIL_CHANGES = [
  'claim_client_details_updated',
  'claim_drv_pack_data_updated',
  'claim_v0901_answers_updated',
  'client_identity_corrected',
];

/** Called in the transaction of the change, after it. */
export async function noteContents(
  tx: any,
  claimId: string,
  /** When nothing was noted yet and the change is known to be older. */
  changedAt: Date = new Date()
): Promise<void> {
  const [row] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!row) return;
  const claim = await contentOf<typeof row>(row, tx);
  const current = (await versionsOf(claimId, tx)).filter(
    (v) => v.state === 'authorised'
  );
  await whenTableExists(
    () =>
      tx.transaction(async (sp: any) => {
        for (const paper of papersOnRoute(claim)) {
          const v = current.find((x) => x.paper === paper);
          const completed = v && completedSince(v, claim);
          if (completed)
            await sp
              .update(documentAuthorisations)
              .set({ completed })
              .where(eq(documentAuthorisations.id, v.id));
          const same =
            v && sameContent(paper, v.details, claim, completed ?? v.completed);
          const key = contentKey(paper, claim);
          await sp
            .insert(table)
            .values({
              claimId,
              paper,
              contentKey: key,
              since: same ? v.authorisedAt! : changedAt,
            })
            .onConflictDoUpdate({
              target: [table.claimId, table.paper],
              set: { contentKey: key, since: new Date() },
              setWhere: sql`${table.contentKey} <> ${key}`,
            });
        }
      }),
    undefined
  );
}

/** The last change staff made to what the documents print. */
export async function lastDetailChange(
  tx: any,
  claimId: string
): Promise<Date | undefined> {
  const [last] = await tx
    .select({ at: auditLogs.createdAt })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        inArray(auditLogs.action, DETAIL_CHANGES)
      )
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  return last?.at ?? undefined;
}

/**
 * Was the file added after the document last changed? Asked by both ways to
 * confirm a scan. A change nobody noted counts from now.
 */
export async function isNewerThanChange(
  tx: any,
  claim: PaperDetails & { id: string; handlingRoute?: string | null },
  paper: SignablePaper,
  addedAt: Date | null
): Promise<boolean> {
  const [noted] = await tx
    .select()
    .from(table)
    .where(and(eq(table.claimId, claim.id), eq(table.paper, paper)));
  return (
    !!addedAt &&
    noted?.contentKey === contentKey(paper, await contentOf(claim, tx)) &&
    addedAt > noted.since
  );
}

/** Before a scan is judged: note a change that nobody reported. */
export const catchUp = (tx: any, claimId: string): Promise<void> =>
  lastDetailChange(tx, claimId).then((at) => noteContents(tx, claimId, at));
