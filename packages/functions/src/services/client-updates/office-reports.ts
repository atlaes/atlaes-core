/**
 * "The case moved to another pension office", heard on a call and logged as
 * an ordinary contact. Only a transfer changes the case, so the report stays
 * visible to a case manager (warning and pension office list) until one is
 * logged, the office on the case is saved again (the new one, or the old one
 * if the report was wrong), or the new office is taken out of the entry.
 */

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { clientContactLog } from '../../drizzle/schema/client-updates';
import type { IsoDate } from './schedule';

export interface ReportedOffice {
  contactId: string;
  office: string;
  reportedOn: IsoDate;
}

const HANDLED = 'officeReportHandledAt';
const plain = (s: string | null) =>
  (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** The latest unhandled report per claim. */
export async function reportedOffices(
  claims: { id: string; pensionOffice: string | null }[]
): Promise<Map<string, ReportedOffice>> {
  const out = new Map<string, ReportedOffice>();
  if (!claims.length) return out;
  const rows = await db
    .select({
      id: clientContactLog.id,
      claimId: clientContactLog.claimId,
      type: clientContactLog.type,
      office: clientContactLog.newOffice,
      contactDate: clientContactLog.contactDate,
      handled: sql<
        string | null
      >`${clientContactLog.details}->>${sql.raw(`'${HANDLED}'`)}`,
    })
    .from(clientContactLog)
    .where(
      and(
        inArray(
          clientContactLog.claimId,
          claims.map((c) => c.id)
        ),
        sql`trim(coalesce(${clientContactLog.newOffice}, '')) <> ''`
      )
    )
    .orderBy(asc(clientContactLog.createdAt));
  const current = new Map(claims.map((c) => [c.id, plain(c.pensionOffice)]));
  for (const r of rows) {
    // A transfer answers every report before it.
    if (r.type === 'transfer') out.delete(r.claimId);
    else if (!r.handled && plain(r.office) !== current.get(r.claimId))
      out.set(r.claimId, {
        contactId: r.id,
        office: r.office!.trim(),
        reportedOn: r.contactDate,
      });
  }
  return out;
}

/** A case manager saved the office on the case: reports so far are settled. */
export async function settleOfficeReports(claimId: string): Promise<void> {
  await db
    .update(clientContactLog)
    .set({
      details: sql`coalesce(${clientContactLog.details}, '{}'::jsonb) || jsonb_build_object(${HANDLED}::text, ${new Date().toISOString()}::text)`,
    })
    .where(
      and(
        eq(clientContactLog.claimId, claimId),
        sql`trim(coalesce(${clientContactLog.newOffice}, '')) <> ''`,
        sql`${clientContactLog.type} <> 'transfer'`
      )
    );
}
