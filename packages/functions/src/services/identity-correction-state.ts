/**
 * Papers the client signed before an identity correction. One rule for all
 * routes: an online signature older than the last correction of a paper is
 * never put on it, and no pack is released while its new paper is missing.
 * Read from the corrections themselves, so a later change of route or of
 * the stage cannot bring an old signature back. Asked by the release gates
 * and the pack builders; imports nothing of the service.
 *
 * Next to the corrections it compares each document with the version the
 * client authorised (document-signing): whatever changed it since, only
 * that document needs a new signature.
 */

import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  identityCorrections,
  type IdentityCorrectionRow,
  type SignedDocument,
} from '../drizzle/schema/identity-corrections';
import type { DocumentAuthorisationRow } from '../drizzle/schema/document-authorisations';
import { documents, signatures } from '../drizzle/schema/shared';
import { papersOnRoute, sameContent } from './document-signing/rules';
import {
  packByHand,
  withSurvivorPacks,
  type SurvivorPackFlag,
} from './survivor-pack';
import { contentOf, versionsOf, versionsOfAll } from './document-signing/store';
import { hasReply, signedPapers } from './identity-correction-rules';
import { postedPapersOf } from './paper-originals/state';

export interface PaperToRenew {
  /** The last correction that changed the paper; null: another change. */
  correctionId: string | null;
  /** The file that replaces it; null while it is missing. */
  evidenceDocumentId: string | null;
}

type Renewals = Map<SignedDocument['key'], PaperToRenew>;

/**
 * Per paper what replaces it. An online signature made after the correction
 * covers its papers; the certified A1002 always needs its own new original.
 */
export const papersToRenew = async (
  claimId: string,
  exec: any = db
): Promise<Renewals> =>
  (await papersToRenewOfAll([claimId], exec)).get(claimId)!;

/** The same for many claims; the number of queries does not grow. */
async function papersToRenewOfAll(
  claimIds: string[],
  exec: any
): Promise<Map<string, Renewals>> {
  const all = new Map<string, Renewals>(claimIds.map((id) => [id, new Map()]));
  if (!claimIds.length) return all;
  const corrections = await whenTableExists<IdentityCorrectionRow[]>(
    () =>
      exec.transaction((tx: any) =>
        tx
          .select()
          .from(identityCorrections)
          .where(
            and(
              inArray(identityCorrections.claimId, claimIds),
              eq(identityCorrections.person, 'applicant')
            )
          )
          .orderBy(asc(identityCorrections.createdAt))
      ),
    []
  );
  const versions = await versionsOfAll(claimIds, exec);
  const ids = claimIds.filter((id) =>
    [...corrections, ...versions].some((r) => r.claimId === id)
  );
  if (!ids.length) return all;
  const claims: Signed['claim'][] = await exec
    .select({ row: claimsTable, signedAt: signatures.createdAt })
    .from(claimsTable)
    .leftJoin(signatures, eq(signatures.id, claimsTable.signatureId))
    .where(inArray(claimsTable.id, ids));
  const certified: { claimId: string; at: Date | null }[] = await exec
    .select({ claimId: claimDocuments.claimId, at: documents.createdAt })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(
      and(
        inArray(claimDocuments.claimId, ids),
        eq(claimDocuments.documentRole, 'certified_id_form')
      )
    );
  const rows = await withSurvivorPacks(
    claims.map((c) => c.row),
    exec
  );
  for (const [i, { signedAt }] of claims.entries()) {
    const claim = { row: rows[i], signedAt };
    const own = (r: { claimId: string | null }) => r.claimId === claim.row.id;
    all.set(
      claim.row.id,
      await renewals({
        claim,
        rows: corrections.filter(own),
        versions: versions.filter(own),
        certified: certified.filter(own),
      })
    );
  }
  return all;
}

interface Signed {
  claim: {
    row: typeof claimsTable.$inferSelect & SurvivorPackFlag;
    signedAt: Date | null;
  };
  rows: IdentityCorrectionRow[];
  versions: DocumentAuthorisationRow[];
  certified: { at: Date | null }[];
}

async function renewals({
  claim: { row, signedAt },
  rows,
  versions,
  certified,
}: Signed): Promise<Renewals> {
  const out: Renewals = new Map();
  const current = versions.filter((v) => v.state === 'authorised');
  const claim = {
    route: row.handlingRoute,
    nationality: row.nationality,
    months: row.germanContributionMonths,
    signatureId: row.signatureId,
    signedAt,
  };
  for (const r of rows) {
    const keys = new Set(
      signedPapers(r.changes, {
        direct: claim.route === 'direct',
        clientSigned: !!claim.signatureId,
        certifiedA1002:
          r.signedDocuments.some((d) => d.key === 'a1002') ||
          certified.some((f) => !f.at || f.at <= r.createdAt),
        contributionMonths: claim.months,
      })
    );
    for (const key of keys) {
      if (key !== 'a1002' && claim.signedAt && claim.signedAt > r.createdAt)
        continue;
      // Signed again online since.
      if (
        current.some(
          (v) =>
            v.paper === key &&
            v.source === 'online' &&
            v.authorisedAt! > r.createdAt
        )
      ) {
        out.delete(key);
        continue;
      }
      const settled = r.signedDocuments.find(
        (d) => d.key === key && d.settledAt
      );
      out.set(key, {
        correctionId: r.id,
        evidenceDocumentId: settled?.evidenceDocumentId ?? null,
      });
    }
  }
  if (!packByHand(row)) {
    const now = await contentOf<typeof row>(row);
    for (const v of current) {
      if (!papersOnRoute(row).includes(v.paper)) continue;
      const same = sameContent(v.paper, v.details, now, v.completed);
      // A signed paper stays in the pack until another version replaces it.
      if (same && (v.source !== 'paper' || out.has(v.paper))) continue;
      out.set(v.paper, {
        correctionId: out.get(v.paper)?.correctionId ?? null,
        evidenceDocumentId: same ? v.documentId : null,
      });
    }
    // Never signed by the client: the forms of another route.
    if (versions.some((v) => v.source !== 'paper' && v.state !== 'waiting'))
      for (const paper of papersOnRoute(row))
        if (!out.has(paper) && !current.some((v) => v.paper === paper))
          out.set(paper, { correctionId: null, evidenceDocumentId: null });
  }
  if (row.survivorPack || !hasReply(claim.nationality, claim.months))
    out.delete('reply');
  return out;
}

/**
 * When the client signed a document again online: the day printed on it.
 * The other documents keep the day of the order.
 */
export async function signedAgainOn(
  claimId: string
): Promise<Partial<Record<SignedDocument['key'], Date>>> {
  return Object.fromEntries(
    (await versionsOf(claimId))
      .filter((v) => v.state === 'authorised' && v.source === 'online')
      .map((v) => [v.paper, v.authorisedAt!])
  );
}

type Missing = [SignedDocument['key'], PaperToRenew][];

/** What is still missing; not the papers the client signs by hand and posts. */
export const papersMissing = async (
  claimId: string,
  exec: any = db
): Promise<Missing> => (await stillMissing([claimId], exec)).get(claimId) ?? [];

/** Asks about the post only for the claims that miss something. */
async function stillMissing(
  claimIds: string[],
  exec: any
): Promise<Map<string, Missing>> {
  const missing = [...(await papersToRenewOfAll(claimIds, exec))]
    .map(([id, papers]): [string, Missing] => [
      id,
      [...papers].filter(([, p]) => !p.evidenceDocumentId),
    ])
    .filter(([, m]) => m.length);
  const byPost = await postedPapersOf(
    missing.map(([id]) => id),
    exec
  );
  return new Map(
    missing
      .map(([id, m]): [string, Missing] => [
        id,
        m.filter(([key]) => !byPost.get(id)?.has(key)),
      ])
      .filter(([, m]) => m.length)
  );
}

/** Release gate of every route. */
export async function signaturesMissing(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  return (await papersMissing(claimId, exec)).length > 0;
}

/** The same gate for a list: which of these claims miss a signature. */
export const claimsMissingSignatures = async (
  claimIds: string[],
  exec: any = db
): Promise<Set<string>> => new Set((await stillMissing(claimIds, exec)).keys());
