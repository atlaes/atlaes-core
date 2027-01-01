/**
 * Keeps which pension office had a claim when (migration 0158). Called where
 * the office of a claim changes: a transfer in the contact history, or the
 * office saved on the case. Changes nothing else.
 */

import { eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { claimOfficeChanges } from '../../drizzle/schema/claim-office-changes';
import type { clientContactLog } from '../../drizzle/schema/client-updates';
import {
  isClientUpdateCase,
  type ClaimCaseRow,
} from '../client-updates/case-columns';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';

type Contact = typeof clientContactLog.$inferSelect;

let migrated = false;
/** False between a deploy and migration 0158; safe inside a transaction. */
export async function historyExists(exec: Executor = db): Promise<boolean> {
  if (migrated) return true;
  const [row] = await exec
    .select({
      ready: sql<boolean>`to_regclass('claims.claim_office_changes') is not null`,
    })
    .from(sql`(select 1) one`);
  return (migrated = !!row?.ready);
}

/** The date of the transfer letter if given, else of the contact. */
const movedOn = (c: Contact) => {
  const letter = c.details?.date ?? '';
  return isIsoDate(letter)
    ? { effectiveOn: letter, datedBy: 'letter' as const }
    : { effectiveOn: c.contactDate, datedBy: 'contact' as const };
};

/** `late`: a later transfer is on record, so the case keeps its office. */
export async function keepTransfer(
  exec: Executor,
  claim: ClaimCaseRow,
  contact: Contact,
  late: boolean
): Promise<void> {
  if (!isClientUpdateCase(claim) || !(await historyExists(exec))) return;
  await exec
    .insert(claimOfficeChanges)
    .values({
      claimId: claim.id,
      kind: 'transfer',
      office: contact.newOffice!.trim(),
      previousOffice: late
        ? null
        : claim.pensionOffice || claim.drvOffice || null,
      ...movedOn(contact),
      contactId: contact.id,
      recordedBy: contact.loggedBy,
      recordedAt: contact.createdAt ?? new Date(),
    })
    .onConflictDoNothing();
}

/** An entry of the contact history was edited: its transfer follows. */
export async function transferEdited(
  before: Contact,
  after: Contact
): Promise<void> {
  if (before.type !== 'transfer' && after.type !== 'transfer') return;
  if (!(await historyExists())) return;
  if (after.type !== 'transfer' || !after.newOffice?.trim()) {
    await db
      .delete(claimOfficeChanges)
      .where(eq(claimOfficeChanges.contactId, after.id));
    return;
  }
  const facts = { office: after.newOffice.trim(), ...movedOn(after) };
  // No row yet: another service, or an entry that was no transfer before.
  // Editing the history never moved the case, so neither does this.
  await db
    .update(claimOfficeChanges)
    .set(facts)
    .where(eq(claimOfficeChanges.contactId, after.id));
}

/** A failure is logged: the claim holds the office that counts now. */
export async function keepStaffOffice(
  before: ClaimCaseRow,
  office: string | null,
  actorId: string
): Promise<void> {
  const next = office?.trim() || null;
  if (next === (before.pensionOffice?.trim() || null)) return;
  try {
    if (!isClientUpdateCase(before) || !(await historyExists())) return;
    await db.insert(claimOfficeChanges).values({
      claimId: before.id,
      kind: 'staff',
      office: next,
      previousOffice: before.pensionOffice || before.drvOffice || null,
      effectiveOn: todayBerlin(),
      datedBy: 'entry',
      recordedBy: actorId,
    });
  } catch (error) {
    logger.error('Office history not saved', {
      claimId: before.id,
      ...toErrorMeta(error),
    });
  }
}
