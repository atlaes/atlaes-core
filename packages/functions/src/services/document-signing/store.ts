/**
 * The versions of the documents a client signs (migration 0124): reads and
 * the writes other services call inside their own transaction. Imports
 * nothing of the packs' services, as the release gates ask here.
 */

import { createHash } from 'crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import {
  documentAuthorisations as table,
  type AuthorisationSource,
  type DocumentAuthorisationRow,
} from '../../drizzle/schema/document-authorisations';
import { DEFAULT_POSTAL_AGENT, OpsSettingsService } from '../ops-settings';
import { withSurvivorPack, type SurvivorPackFlag } from '../survivor-pack';
import {
  detailsOf,
  isSignable,
  printed,
  SCAN_CONFIRMATION,
  type PaperDetails,
  type SignablePaper,
} from './rules';

/**
 * The claim with what its forms print from the settings, and on a
 * surviving-spouse claim with the late spouse as the insured person.
 */
export const contentOf = async <
  T extends {
    handlingRoute?: string | null;
    claimType?: string | null;
    survivorPack?: boolean;
  },
>(
  claim: T,
  exec: any = db
): Promise<T & SurvivorPackFlag & Pick<PaperDetails, 'postalAgent'>> => ({
  ...(claim.survivorPack ? claim : await withSurvivorPack<T>(claim, exec)),
  postalAgent:
    claim.handlingRoute === 'direct'
      ? await OpsSettingsService.postalAgent()
      : null,
});

/** Names what the document prints, without saying it. */
export const contentKey = (paper: SignablePaper, d: PaperDetails): string =>
  createHash('sha256').update(printed(paper, d)).digest('hex');

/** All versions of a claim, the newest first. */
export const versionsOf = (
  claimId: string,
  exec: any = db
): Promise<DocumentAuthorisationRow[]> => versionsOfAll([claimId], exec);

/**
 * The same for many claims in one query. A savepoint: between a deploy and
 * its migration a missing table must not end the caller's transaction.
 */
export const versionsOfAll = async (
  claimIds: string[],
  exec: any = db
): Promise<DocumentAuthorisationRow[]> => {
  const rows = await whenTableExists<DocumentAuthorisationRow[]>(
    () =>
      exec.transaction((tx: any) =>
        tx
          .select()
          .from(table)
          .where(inArray(table.claimId, claimIds))
          .orderBy(desc(table.version))
      ),
    []
  );
  // Migration 0124 found no saved agent: the standard one was printed.
  return rows.map((v) =>
    v.paper === 'direct_forms' && !v.details.postalAgent
      ? { ...v, details: { ...v.details, postalAgent: DEFAULT_POSTAL_AGENT } }
      : v
  );
};

export const nextVersion = async (
  tx: any,
  claimId: string,
  paper: SignablePaper
): Promise<number> => {
  const [row] = await tx
    .select({ last: sql<number>`coalesce(max(${table.version}), 0)::int` })
    .from(table)
    .where(and(eq(table.claimId, claimId), eq(table.paper, paper)));
  return row.last + 1;
};

/** Kept as history; no signature may be put on them any more. */
export async function supersede(
  tx: any,
  ids: string[],
  reason: string
): Promise<void> {
  if (!ids.length) return;
  await tx
    .update(table)
    .set({
      state: 'superseded',
      supersededAt: new Date(),
      supersededReason: reason,
    })
    .where(and(inArray(table.id, ids), sql`${table.state} <> 'superseded'`));
}

/** A version the client authorised becomes the current one. */
async function authorised(
  tx: any,
  v: {
    claimId: string;
    paper: SignablePaper;
    source: AuthorisationSource;
    details: PaperDetails;
    signatureId: string | null;
    signerId: string | null;
    at: Date;
    documentId?: string | null;
    note?: string;
    confirmedBy?: string;
    confirmationText?: string;
  },
  reason: string
): Promise<void> {
  const old = await tx
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        eq(table.claimId, v.claimId),
        eq(table.paper, v.paper),
        sql`${table.state} <> 'superseded'`
      )
    );
  await supersede(
    tx,
    old.map((o: { id: string }) => o.id),
    reason
  );
  await tx.insert(table).values({
    claimId: v.claimId,
    paper: v.paper,
    version: await nextVersion(tx, v.claimId, v.paper),
    state: 'authorised',
    source: v.source,
    details: detailsOf(v.paper, v.details),
    signatureId: v.signatureId,
    signerId: v.signerId,
    authorisedAt: v.at,
    documentId: v.documentId ?? null,
    note: v.note ?? null,
    confirmedBy: v.confirmedBy ?? null,
    confirmationText: v.confirmationText ?? null,
  });
}

/**
 * The order carries the client's signature: it authorises the documents of
 * the claim's route as they are now. Those of another route were not part
 * of the order: after a change of route the client signs them first.
 */
export async function recordOrderSignature(
  tx: any,
  claim: PaperDetails & {
    id: string;
    userId: string | null;
    signatureId: string | null;
    handlingRoute?: string | null;
    claimType?: string | null;
  },
  at: Date
): Promise<void> {
  if (!claim.signatureId) return;
  const details = await contentOf(claim, tx);
  const papers: SignablePaper[] =
    claim.handlingRoute === 'direct'
      ? ['direct_forms']
      : ['a1310', 'poa', 'reply'];
  await whenTableExists(
    () =>
      tx.transaction(async (sp: any) => {
        for (const paper of papers)
          await authorised(
            sp,
            {
              claimId: claim.id,
              paper,
              source: 'order',
              details,
              signatureId: claim.signatureId,
              signerId: claim.userId,
              at,
            },
            'Signed again with the order'
          );
      }),
    undefined
  );
}

/** Staff confirmed a scan of the signed paper. */
export async function recordSignedPaper(
  tx: any,
  claim: PaperDetails & { id: string; userId: string | null },
  key: string,
  scan: { documentId: string; note: string; confirmedBy: string }
): Promise<void> {
  if (!isSignable(key)) return;
  await whenTableExists(
    () =>
      tx.transaction((sp: any) =>
        authorised(
          sp,
          {
            claimId: claim.id,
            paper: key,
            source: 'paper',
            details: claim,
            signatureId: null,
            signerId: claim.userId,
            at: new Date(),
            ...scan,
            confirmationText: SCAN_CONFIRMATION,
          },
          'Replaced by a signed paper'
        )
      ),
    undefined
  );
}
