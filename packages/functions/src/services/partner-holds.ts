/**
 * A disputed introduction (launch handover ch. 12, tasks 138/139). While a
 * hold is open the claim does not count for its partner; the claim itself
 * goes on as before. Anyone who works on cases can flag a conflict, without
 * seeing rates or figures; only a manager decides, through one staff task
 * per claim.
 */

import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  partnerHolds,
  type ConflictWinner,
  type PartnerHoldRow,
  type PartnerHoldSource,
} from '../drizzle/schema/partners';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { db } from '../utils/db';
import { whenTableExists } from '../utils/missing-table';
import { guarded } from './staff-tasks/guarded';
import { closeForSource, openForSource } from './staff-tasks/store';

export const partnerConflictKey = (claimId: string) =>
  `partner_conflict:${claimId}`;

export const holdsOf = (
  claimId: string,
  exec: any = db
): Promise<PartnerHoldRow[]> =>
  whenTableExists<PartnerHoldRow[]>(
    () =>
      exec
        .select()
        .from(partnerHolds)
        .where(eq(partnerHolds.claimId, claimId))
        .orderBy(desc(partnerHolds.openedAt)),
    []
  );

/**
 * Opens a hold, or adds the cause to the open one. The platform reports a
 * cause once: a replayed import does not reopen what a manager settled.
 */
export async function openPartnerHold(
  exec: any,
  hold: {
    claimId: string;
    reason: string;
    source: PartnerHoldSource;
    actorId: string | null;
    /** The caller knows that this cause is new, whatever was decided. */
    again?: boolean;
  }
): Promise<'opened' | 'added' | 'known' | 'not_found'> {
  return exec.transaction(async (tx: any) => {
    // One at a time per claim.
    const [claim] = await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, hold.claimId))
      .for('update');
    if (!claim) return 'not_found';
    const reason = hold.reason.replace(/\s+/g, ' ').trim();
    const all: PartnerHoldRow[] = await tx
      .select()
      .from(partnerHolds)
      .where(eq(partnerHolds.claimId, hold.claimId));
    const open = all.find((h) => !h.resolvedAt);
    const seen =
      hold.source === 'system' && !hold.again ? all : open ? [open] : [];
    if (seen.some((h) => h.reason.split('\n').includes(reason))) return 'known';
    const now = new Date();
    if (open)
      await tx
        .update(partnerHolds)
        .set({ reason: `${open.reason}\n${reason}` })
        .where(eq(partnerHolds.id, open.id));
    else
      await tx.insert(partnerHolds).values({
        claimId: hold.claimId,
        reason,
        source: hold.source,
        openedBy: hold.actorId,
        openedAt: now,
      });
    await tx.insert(auditLogs).values({
      userId: hold.actorId,
      action: 'partner_conflict_flagged',
      resource: 'claim',
      resourceId: hold.claimId,
      details: { reason, source: hold.source },
    });
    await guarded(tx, 'partner conflict', { claimId: hold.claimId }, (t) =>
      openForSource(t, {
        type: 'partner_conflict',
        dedupeKey: partnerConflictKey(hold.claimId),
        source: { type: 'partner_hold', id: hold.claimId },
        claimId: hold.claimId,
        detail: open ? `${open.reason}\n${reason}` : reason,
        receivedAt: open?.openedAt ?? now,
        rule: 'partner_conflict_flagged',
        actorId: hold.actorId,
        reopenReason: 'A new conflict was reported',
      })
    );
    return open ? 'added' : 'opened';
  });
}

/**
 * A manager's decision; false: no open hold. The route goes through
 * ./partner-friend-decision.ts.
 */
export async function resolvePartnerHold(
  claimId: string,
  resolution: string,
  actorId: string,
  counts: ConflictWinner | null = null,
  exec: any = db
): Promise<boolean> {
  return exec.transaction(async (tx: any) => {
    const rows = await tx
      .update(partnerHolds)
      .set({ resolvedAt: new Date(), resolvedBy: actorId, resolution, counts })
      .where(
        and(eq(partnerHolds.claimId, claimId), isNull(partnerHolds.resolvedAt))
      )
      .returning({ id: partnerHolds.id });
    if (!rows.length) return false;
    await tx.insert(auditLogs).values({
      userId: actorId,
      action: 'partner_conflict_decided',
      resource: 'claim',
      resourceId: claimId,
      details: { resolution, counts },
    });
    await closeTask(tx, claimId, actorId, resolution);
    return true;
  });
}

const closeTask = (
  exec: any,
  claimId: string,
  actorId: string | null,
  reason: string
) =>
  guarded(exec, 'partner conflict decided', { claimId }, async (tx) => {
    await closeForSource(
      tx,
      { dedupeKeys: [partnerConflictKey(claimId)] },
      { actorId, reason }
    );
  });

/** Closes the task when no hold is open (staff task check). */
export async function syncPartnerConflictTask(
  exec: any,
  claimId: string
): Promise<void> {
  const holds = await holdsOf(claimId, exec);
  if (holds.some((h) => !h.resolvedAt)) return;
  await closeTask(exec, claimId, null, 'No longer open');
}
