/**
 * Papers the client signed before an identity correction. The old signature
 * is never put under the new data: the pack takes the new paper, or shows
 * an empty line while it is missing, and the release waits for it. Asked by
 * the release gates and the pack builders; imports nothing of the service.
 */

import { asc, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { claimsTable } from '../drizzle/schema/claims';
import {
  identityCorrections,
  type SignedDocument,
} from '../drizzle/schema/identity-corrections';
import { signatures } from '../drizzle/schema/shared';

/**
 * Per paper the file that replaces it; null while it is missing. The last
 * correction counts. An online signature made after it covers its papers;
 * the certified A1002 always needs its own new original.
 */
export async function renewedPapers(
  claimId: string
): Promise<Map<SignedDocument['key'], string | null>> {
  const rows = await whenTableExists(
    () =>
      db
        .select({
          signed: identityCorrections.signedDocuments,
          at: identityCorrections.createdAt,
          signedAt: signatures.createdAt,
        })
        .from(identityCorrections)
        .innerJoin(claimsTable, eq(claimsTable.id, identityCorrections.claimId))
        .leftJoin(signatures, eq(signatures.id, claimsTable.signatureId))
        .where(eq(identityCorrections.claimId, claimId))
        .orderBy(asc(identityCorrections.createdAt)),
    []
  );
  const out = new Map<SignedDocument['key'], string | null>();
  for (const r of rows)
    for (const d of r.signed) {
      if (d.key !== 'a1002' && r.signedAt && r.signedAt > r.at) continue;
      out.set(d.key, d.settledAt ? d.evidenceDocumentId : null);
    }
  return out;
}

export async function signaturesMissing(claimId: string): Promise<boolean> {
  return [...(await renewedPapers(claimId)).values()].includes(null);
}
