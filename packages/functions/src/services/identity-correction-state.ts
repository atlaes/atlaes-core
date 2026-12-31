/**
 * Papers the client signed before an identity correction. One rule for all
 * routes: an online signature older than the last correction of a paper is
 * never put on it, and no pack is released while its new paper is missing.
 * Read from the corrections themselves, so a later change of route or of
 * the stage cannot bring an old signature back. Asked by the release gates
 * and the pack builders; imports nothing of the service.
 */

import { and, asc, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { claimDocuments, claimsTable } from '../drizzle/schema/claims';
import {
  identityCorrections,
  type IdentityCorrectionRow,
  type SignedDocument,
} from '../drizzle/schema/identity-corrections';
import { documents, signatures } from '../drizzle/schema/shared';
import { hasReply, signedPapers } from './identity-correction-rules';
import { signedByPost } from './paper-originals/state';

export interface PaperToRenew {
  /** The last correction that changed the paper. */
  correctionId: string;
  /** The file that replaces it; null while it is missing. */
  evidenceDocumentId: string | null;
}

/**
 * Per paper what replaces it. An online signature made after the correction
 * covers its papers; the certified A1002 always needs its own new original.
 */
export async function papersToRenew(
  claimId: string,
  exec: any = db
): Promise<Map<SignedDocument['key'], PaperToRenew>> {
  const out = new Map<SignedDocument['key'], PaperToRenew>();
  const rows = await whenTableExists<IdentityCorrectionRow[]>(
    () =>
      exec.transaction((tx: any) =>
        tx
          .select()
          .from(identityCorrections)
          .where(
            and(
              eq(identityCorrections.claimId, claimId),
              eq(identityCorrections.person, 'applicant')
            )
          )
          .orderBy(asc(identityCorrections.createdAt))
      ),
    []
  );
  if (!rows.length) return out;
  const [claim] = await exec
    .select({
      route: claimsTable.handlingRoute,
      nationality: claimsTable.nationality,
      months: claimsTable.germanContributionMonths,
      signatureId: claimsTable.signatureId,
      signedAt: signatures.createdAt,
    })
    .from(claimsTable)
    .leftJoin(signatures, eq(signatures.id, claimsTable.signatureId))
    .where(eq(claimsTable.id, claimId));
  const certified: { at: Date | null }[] = await exec
    .select({ at: documents.createdAt })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(
      and(
        eq(claimDocuments.claimId, claimId),
        eq(claimDocuments.documentRole, 'certified_id_form')
      )
    );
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
      const settled = r.signedDocuments.find(
        (d) => d.key === key && d.settledAt
      );
      out.set(key, {
        correctionId: r.id,
        evidenceDocumentId: settled?.evidenceDocumentId ?? null,
      });
    }
  }
  if (!hasReply(claim.nationality, claim.months)) out.delete('reply');
  return out;
}

/** What is still missing; not the papers the client signs by hand and posts. */
export async function papersMissing(
  claimId: string,
  exec: any = db
): Promise<[SignedDocument['key'], PaperToRenew][]> {
  const missing = [...(await papersToRenew(claimId, exec))].filter(
    ([, p]) => !p.evidenceDocumentId
  );
  if (!missing.length) return missing;
  const byPost = await signedByPost(claimId, exec);
  return missing.filter(([key]) => !byPost.has(key));
}

/** Release gate of every route. */
export async function signaturesMissing(
  claimId: string,
  exec: any = db
): Promise<boolean> {
  return (await papersMissing(claimId, exec)).length > 0;
}
