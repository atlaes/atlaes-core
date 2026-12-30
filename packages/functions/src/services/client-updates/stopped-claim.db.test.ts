/**
 * A client who stopped at the confirm step sees a stopped application, not
 * one that is being prepared.
 */
import { afterAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { ClientUpdatesService } from '.';
import { claimCase } from './case-columns';

const tag = Math.random().toString(36).slice(2, 8);
let userId = '';

afterAll(async () => {
  await db.delete(claimsTable).where(eq(claimsTable.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

it('the panel says the client stopped it, staff rejections do not', async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `stopped-${tag}@example.com`, emailVerified: true })
    .returning();
  userId = u.id;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      status: 'submitted',
      caseType: 'drv_refund',
      reviewStatus: 'pending',
    })
    .returning();
  const panel = () => ClientUpdatesService.getAccountCase(userId);
  expect(await panel()).toMatchObject({ stopped: false });
  expect((await panel())?.preparingNote).toBeTruthy();

  const reject = (clientUpdateStopReason: string) =>
    db
      .update(claimsTable)
      .set({ status: 'rejected' })
      .where(eq(claimsTable.id, c.id))
      .then(() =>
        ClientUpdatesService.onCaseClosed(c.id, clientUpdateStopReason as never)
      );
  await reject('client_stopped');
  expect(await panel()).toMatchObject({
    stopped: true,
    preparingNote: null,
    nextUpdate: { date: null },
  });
  await db
    .update(claimCase)
    .set({ clientUpdateStopReason: 'rejected' })
    .where(eq(claimCase.id, c.id));
  expect(await panel()).toMatchObject({ stopped: false });
});
