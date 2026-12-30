/**
 * Owner filter and counts of the follow-up lists against PostgreSQL: what
 * a tab counts is what it shows.
 *   pnpm vitest run src/services/follow-ups.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { users } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { claimCase } from './client-updates/case-columns';
import { addDays, todayIso } from './client-updates/schedule';
import { openRequest } from './client-requests';
import { FollowUpsService } from './follow-ups';

const tag = Math.random().toString(36).slice(2, 8);
const me = `Owner ${tag}`;
const other = `Other ${tag}`;
const today = todayIso();
const claimIds: string[] = [];
let userId = '';

async function makeCase(
  lawFirmRef: string,
  set: Partial<typeof claimCase.$inferInsert>
) {
  const [claim] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      // The same name twice: only the reference tells them apart.
      firstName: 'Priya',
      lastName: `Sharma${tag}`,
      lawFirmRef,
    })
    .returning();
  claimIds.push(claim.id);
  await db.update(claimCase).set(set).where(eq(claimCase.id, claim.id));
  return claim.id as string;
}

const call = (owner: string, dueDate: string) => ({
  id: `a-${dueDate}`,
  type: 'status_enquiry' as const,
  label: 'Call the office',
  dueDate,
  owner,
  status: 'open' as const,
});

const ownerKey = async (label: string, list: 'office' | 'client') =>
  (await FollowUpsService.list(list, 'all')).owners.find(
    (o) => o.label === label
  )?.key;

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `follow-${tag}@example.com`, emailVerified: true })
    .returning();
  userId = u.id;
  await makeCase(`A-${tag}`, {
    submissionDate: addDays(today, -28),
    communicationOwner: me,
    nextClientUpdateDue: today,
    nextOfficeAction: call(me, addDays(today, 3)),
  });
  await db.transaction((tx: any) =>
    openRequest(
      tx,
      {
        claimId: claimIds[0],
        kind: 'evidence',
        text: 'Upload the certified A1002',
        dueDate: addDays(today, -1),
      },
      { actorId: null }
    )
  );
  await makeCase(`B-${tag}`, {
    submissionDate: addDays(today, -28),
    communicationOwner: other,
    nextClientUpdateDue: addDays(today, 5),
    nextOfficeAction: call(` ${me.toUpperCase()}`, today),
  });
});

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  await db.delete(users).where(eq(users.id, userId));
});

describe('follow-ups by owner', () => {
  it('counts the rows of both lists for the owner and the range', async () => {
    const key = await ownerKey(me, 'client');
    expect(key).toBe(`name:${me.toLowerCase()}`);
    const at = async (range: 'due' | 'week' | 'all') =>
      (await FollowUpsService.list('office', range, new Date(), { owner: key }))
        .counts;
    // One client to write to, although an update and a task are due.
    expect(await at('due')).toEqual({ office: 1, client: 1 });
    expect(await at('week')).toEqual({ office: 2, client: 1 });
  });

  it('shows only the selected owner, with the reference of each case', async () => {
    const { items, counts } = await FollowUpsService.list(
      'office',
      'week',
      new Date(),
      { owner: await ownerKey(me, 'client') }
    );
    expect(items.map((i) => i.lawFirmRef)).toEqual([`B-${tag}`, `A-${tag}`]);
    expect(counts.office).toBe(items.length);
  });

  it('keeps both commitments on the one row of the claim', async () => {
    const { items } = await FollowUpsService.list('client', 'all');
    const mine = items.filter((i) => i.claimId === claimIds[0]);
    expect(mine).toHaveLength(1);
    expect(mine[0].dueDate).toBe(addDays(today, -1));
    expect(mine[0].reasons?.map((r) => r.kind)).toEqual([
      'customer_task',
      'client_update',
    ]);
  });

  it('offers an owner also when nothing of theirs is due now', async () => {
    const { owners, items } = await FollowUpsService.list('client', 'due');
    expect(owners.map((o) => o.label)).toContain(other);
    expect(items.some((i) => i.claimId === claimIds[1])).toBe(false);
  });

  it('gives a caller no client rows and no client count', async () => {
    const { counts } = await FollowUpsService.list(
      'office',
      'all',
      new Date(),
      {
        caller: true,
      }
    );
    expect(counts.client).toBe(0);
    const client = await FollowUpsService.list('client', 'all', new Date(), {
      caller: true,
    });
    expect(client.items).toEqual([]);
  });
});
