/**
 * Is a new signature or certified form still missing after an identity
 * correction? Asked by the release gates; imports nothing of the service.
 */

import { eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { identityCorrections } from '../drizzle/schema/identity-corrections';

export async function signaturesMissing(claimId: string): Promise<boolean> {
  const rows = await whenTableExists(
    () =>
      db
        .select({ signed: identityCorrections.signedDocuments })
        .from(identityCorrections)
        .where(eq(identityCorrections.claimId, claimId)),
    []
  );
  return rows.some((r) => r.signed.some((d) => !d.settledAt));
}
