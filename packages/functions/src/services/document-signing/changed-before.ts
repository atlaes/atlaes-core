/**
 * Migration 0124 took the details of its day as the signed ones, so that no
 * client had to do anything. Where staff changed them between the signature
 * and that day, a person should look: this is the list. It asks no client
 * and blocks nothing. A claim leaves it when it is posted, signed again or
 * marked as checked.
 */

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { documentAuthorisations as table } from '../../drizzle/schema/document-authorisations';
import { auditLogs } from '../../drizzle/schema/shared';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import { ClientRequestError } from '../client-requests/store';
import { paperLabel } from '../identity-correction-rules';
import { postedByDate } from './pack-current';
import { sameContent, type PaperDetails } from './rules';

const CHECKED = 'signed_details_checked';
const ROUTE = 'claim_handling_route_updated';
const ANSWERS = 'claim_v0901_answers_updated';

export interface ChangedClaim {
  claimId: string;
  name: string;
  /** 'route': its forms were never signed; 'details': other details. */
  reason: 'details' | 'route';
  documents: string[];
  signedAt: string;
  changedAt: string;
}

export async function changedAfterSigning(): Promise<ChangedClaim[]> {
  const rows = await whenTableExists(
    () =>
      db
        .select({
          v: table,
          firstName: claimsTable.firstName,
          lastName: claimsTable.lastName,
          route: claimsTable.handlingRoute,
        })
        .from(table)
        .innerJoin(claimsTable, eq(claimsTable.id, table.claimId))
        .where(
          and(
            eq(table.source, 'existing'),
            eq(table.state, 'authorised'),
            inArray(claimsTable.status, ['submitted', 'processing']),
            isNull(claimsTable.lawFirmSubmittedAt),
            isNull(claimsTable.submissionDispatchedAt)
          )
        )
        .orderBy(asc(table.authorisedAt), asc(table.paper)),
    []
  );
  if (!rows.length) return [];
  const posted = await postedByDate([...new Set(rows.map((r) => r.v.claimId))]);
  const entries = await db
    .select({
      claimId: auditLogs.resourceId,
      action: auditLogs.action,
      details: auditLogs.details,
      at: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(
      and(
        inArray(auditLogs.resourceId, [
          ...new Set(rows.map((r) => r.v.claimId)),
        ]),
        inArray(auditLogs.action, [
          'claim_client_details_updated',
          'claim_drv_pack_data_updated',
          ANSWERS,
          ROUTE,
          CHECKED,
        ])
      )
    )
    .orderBy(asc(auditLogs.createdAt));
  const out = new Map<string, ChangedClaim>();
  for (const { v, ...claim } of rows) {
    if (posted.has(v.claimId)) continue;
    const own = entries.filter((e) => e.claimId === v.claimId);
    if (own.some((e) => e.action === CHECKED)) continue;
    const changes = own.filter(
      (e) => e.at && e.at > v.authorisedAt! && e.at < v.createdAt
    );
    if (!changes.length) continue;
    // What it said on the day of the signature: the first "before" of each.
    let signed: PaperDetails = v.details;
    let route = claim.route ?? 'law_firm';
    for (const { action, details } of [...changes].reverse()) {
      const d = (details ?? {}) as {
        before?: PaperDetails | null;
        previousRoute?: string | null;
      };
      if (action === ROUTE) route = d.previousRoute ?? 'law_firm';
      else if (action === ANSWERS)
        signed = { ...signed, v0901Answers: d.before };
      else signed = { ...signed, ...d.before };
    }
    const reason =
      route !== (claim.route ?? 'law_firm')
        ? 'route'
        : sameContent(v.paper, signed, v.details)
          ? null
          : 'details';
    if (!reason) continue;
    const listed = out.get(v.claimId);
    if (listed) listed.documents.push(paperLabel(v.paper));
    else
      out.set(v.claimId, {
        claimId: v.claimId,
        name: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
        reason,
        documents: [paperLabel(v.paper)],
        signedAt: v.authorisedAt!.toISOString(),
        changedAt: changes.at(-1)!.at!.toISOString(),
      });
  }
  return [...out.values()];
}

/** A person looked at it; the note is kept in the audit log. */
export async function markChecked(
  claimId: string,
  note: string,
  actorId: string
): Promise<void> {
  if (!(await changedAfterSigning()).some((c) => c.claimId === claimId))
    throw new ClientRequestError('This claim is not on the list. Reload.', 409);
  await db.insert(auditLogs).values({
    userId: actorId,
    action: CHECKED,
    resource: 'claim',
    resourceId: claimId,
    details: { note },
  });
}
