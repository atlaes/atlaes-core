/**
 * Johannes, 24 Dec 2026: personal updates are signed by the team, also when
 * a case manager is assigned to the case.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { clientUpdateTasks } from '../../drizzle/schema/client-updates';
import { claimCase } from './case-columns';
import { ClientUpdatesService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];
const claimIds: string[] = [];

afterAll(async () => {
  await db
    .delete(clientUpdateTasks)
    .where(inArray(clientUpdateTasks.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('signature of client updates', () => {
  it('uses the case team, not the assigned case manager', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `team-sig-${tag}@example.com`, emailVerified: true })
      .returning();
    userIds.push(u.id);
    const [c] = await db
      .insert(claimsTable)
      .values({
        userId: u.id,
        status: 'submitted',
        caseType: 'drv_refund',
        firstName: 'Ana',
      })
      .returning();
    claimIds.push(c.id);
    await db
      .update(claimCase)
      .set({
        communicationOwner: 'Trixie',
        communicationOwnerEmail: 'trixie@example.com',
      })
      .where(eq(claimCase.id, c.id));

    const result = await ClientUpdatesService.onHandedToLawFirm(c.id);
    const task = await ClientUpdatesService.getTask(result!.taskId);
    expect(task?.draftBody).toContain(
      'Best regards,\nYour Case Management Team'
    );
    expect(task?.draftBody).not.toContain('Trixie');
  });
});
