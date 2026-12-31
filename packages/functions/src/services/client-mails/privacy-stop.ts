/**
 * No automatic e-mail to somebody with a privacy request: while any request
 * is open, and for good after a deletion or a withdrawal of consent, unless
 * the person took it back.
 */
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import type { RequestKind } from '../../utils/privacy-requests';
import { privacyRequests } from '../../drizzle/schema/privacy';

const FOR_GOOD: RequestKind[] = ['deletion', 'consent_withdrawal'];

export async function hasPrivacyStop(person: {
  userId: string;
  /** Null: ask for the person only. */
  claimId: string | null;
  email: string;
}): Promise<boolean> {
  const rows = await whenTableExists(
    () =>
      db
        .select({ id: privacyRequests.id })
        .from(privacyRequests)
        .where(
          and(
            or(
              eq(privacyRequests.userId, person.userId),
              person.claimId
                ? eq(privacyRequests.claimId, person.claimId)
                : undefined,
              // Recorded for somebody not linked to an account.
              sql`lower(${privacyRequests.personEmail}) = ${person.email.trim().toLowerCase()}`
            ),
            or(
              ne(privacyRequests.status, 'completed'),
              inArray(privacyRequests.kind, FOR_GOOD)
            ),
            sql`${privacyRequests.outcome} is distinct from 'withdrawn'`
          )
        )
        .limit(1),
    []
  );
  return rows.length > 0;
}
