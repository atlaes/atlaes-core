/** Reads for other services; loads nothing else of this folder. */

import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { documentDispatches } from '../../drizzle/schema/document-dispatches';
import { whenTableExists } from '../../utils/missing-table';

/** This contact is the event of a recorded dispatch: it is changed there. */
export async function contactOfDispatch(contactId: string): Promise<boolean> {
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      db
        .select({ id: documentDispatches.id })
        .from(documentDispatches)
        .where(eq(documentDispatches.contactLogId, contactId))
        .limit(1),
    []
  );
  return rows.length > 0;
}
