/**
 * Tester run 21 Dec 2026, 7.2: the signature drawn in the claim is listed
 * under Documents, and only the client's own.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { signatures, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { ClientUpdatesService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const userIds: string[] = [];

afterAll(async () => {
  await db.delete(claimsTable).where(inArray(claimsTable.userId, userIds));
  await db.delete(signatures).where(inArray(signatures.userId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('account documents', () => {
  it('lists the claim signature as a signed document', async () => {
    const [u, other] = await db
      .insert(users)
      .values([
        { email: `sig-client-${tag}@example.com`, emailVerified: true },
        { email: `sig-other-${tag}@example.com`, emailVerified: true },
      ])
      .returning();
    userIds.push(u.id, other.id);
    const png = Buffer.from('signature').toString('base64');
    const [sig] = await db
      .insert(signatures)
      .values({
        userId: u.id,
        signatureData: png,
        s3Key: `signatures/${u.id}/x.png`,
      })
      .returning();
    const [c] = await db
      .insert(claimsTable)
      .values({ userId: u.id, status: 'submitted', signatureId: sig.id })
      .returning();

    const panel = await ClientUpdatesService.getAccountCase(u.id);
    expect(panel?.documents).toContainEqual(
      expect.objectContaining({
        id: sig.id,
        role: 'signature',
        fileType: 'image/png',
        fileSize: 9,
      })
    );

    // Somebody else's signature on the claim is never shown.
    const [foreign] = await db
      .insert(signatures)
      .values({
        userId: other.id,
        signatureData: png,
        s3Key: 'signatures/o.png',
      })
      .returning();
    await db
      .update(claimsTable)
      .set({ signatureId: foreign.id })
      .where(eq(claimsTable.id, c.id));
    const again = await ClientUpdatesService.getAccountCase(u.id);
    expect(again?.documents.some((d) => d.role === 'signature')).toBe(false);
  });
});
