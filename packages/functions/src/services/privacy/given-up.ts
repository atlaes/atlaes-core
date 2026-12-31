/**
 * "Given up": a manager records that a second application is not pursued
 * any more, so that it does not protect its claim from the retention rules
 * for ever (open-matters.ts, `refiling_open`). It changes nothing else: not
 * the claim, not the application, and nobody is written to. Working on the
 * second application again afterwards protects the claim again.
 */

import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimFilings } from '../../drizzle/schema/claim-filings';
import { claimRefilings } from '../../drizzle/schema/claim-refilings';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  retentionGivenUp,
  type RetentionGivenUpRow,
} from '../../drizzle/schema/retention-deletion';
import { auditLogs } from '../../drizzle/schema/shared';
import type { TaskViewer } from '../../utils/staff-tasks';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { openMatters } from './open-matters';

export interface GivenUpView {
  id: string;
  on: IsoDate;
  evidence: string;
  by: TaskPerson | null;
  at: string;
  withdrawn: { at: string; by: TaskPerson | null; reason: string } | null;
}

const invalid = (message: string) => new StaffTaskError(message, 400);
const conflict = (message: string, code: string) =>
  new StaffTaskError(message, 409, code);

/** Newest first. */
export async function givenUpOf(claimId: string): Promise<GivenUpView[]> {
  const rows: RetentionGivenUpRow[] = await db
    .select()
    .from(retentionGivenUp)
    .where(eq(retentionGivenUp.claimId, claimId))
    .orderBy(desc(retentionGivenUp.createdAt), asc(retentionGivenUp.id));
  const who = await people(rows.flatMap((r) => [r.recordedBy, r.withdrawnBy]));
  return rows.map((r) => ({
    id: r.id,
    on: r.givenUpOn,
    evidence: r.evidence,
    by: (r.recordedBy && who.get(r.recordedBy)) || null,
    at: r.createdAt.toISOString(),
    withdrawn: r.withdrawnAt
      ? {
          at: r.withdrawnAt.toISOString(),
          by: (r.withdrawnBy && who.get(r.withdrawnBy)) || null,
          reason: r.withdrawReason ?? '',
        }
      : null,
  }));
}

export async function recordGivenUp(
  claimId: string,
  input: { on: IsoDate; evidence: string },
  actor: TaskViewer
): Promise<void> {
  if (!isIsoDate(input.on)) throw invalid('Date: use YYYY-MM-DD');
  if (input.on > todayBerlin())
    throw invalid('It cannot be given up in the future');
  const evidence = input.evidence.trim();
  if (!evidence)
    throw invalid('Say what shows that the application was given up');
  await db.transaction(async (tx: any) => {
    const [claim] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    if (!claim) throw new StaffTaskError('Claim not found', 404);
    if (resolveCaseType(claim) !== 'drv_refund')
      throw new StaffTaskError('This is for GPR claims only', 400, 'not_gpr');
    const isOpen = async () =>
      !!(await openMatters(tx, claimId))
        .get(claimId)
        ?.includes('refiling_open');
    if (!(await isOpen()))
      throw conflict('No second application is open on this claim', 'none');
    const [released] = await tx
      .select({ id: claimRefilings.id })
      .from(claimRefilings)
      .where(
        and(
          eq(claimRefilings.claimId, claimId),
          eq(claimRefilings.state, 'released')
        )
      );
    if (released)
      throw conflict(
        'The second application is with the law firm, which may still post it. Take the file back first.',
        'released'
      );
    const [last] = await tx
      .select({ on: claimFilings.filedOn })
      .from(claimFilings)
      .where(eq(claimFilings.claimId, claimId))
      .orderBy(desc(claimFilings.filedOn))
      .limit(1);
    if (last && input.on < last.on)
      throw invalid(`The last application was posted on ${last.on}`);
    const [row] = await tx
      .insert(retentionGivenUp)
      .values({
        claimId,
        givenUpOn: input.on,
        evidence,
        recordedBy: actor.id,
      })
      .returning();
    if (await isOpen())
      throw conflict(
        'The case changed at the same moment. Reload the page.',
        'changed'
      );
    await tx.insert(auditLogs).values({
      userId: actor.id,
      action: 'refiling_given_up',
      resource: 'claim',
      resourceId: claimId,
      details: { entryId: row.id, givenUpOn: input.on },
    });
  });
}

/** Made by mistake: the claim is protected again. The entry stays. */
export async function withdrawGivenUp(
  entryId: string,
  reason: string,
  actor: TaskViewer
): Promise<string> {
  const text = reason.trim();
  if (!text) throw invalid('Say why this entry is withdrawn');
  return db.transaction(async (tx: any) => {
    const [row] = await tx
      .update(retentionGivenUp)
      .set({
        withdrawnAt: new Date(),
        withdrawnBy: actor.id,
        withdrawReason: text,
      })
      .where(
        and(
          eq(retentionGivenUp.id, entryId),
          isNull(retentionGivenUp.withdrawnAt)
        )
      )
      .returning();
    if (!row)
      throw new StaffTaskError('Entry not found or already withdrawn', 404);
    await tx.insert(auditLogs).values({
      userId: actor.id,
      action: 'refiling_given_up_withdrawn',
      resource: 'claim',
      resourceId: row.claimId,
      details: { entryId },
    });
    return row.claimId as string;
  });
}
