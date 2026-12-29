/**
 * A client's own upload is stored without a check; staff cannot publish it
 * as a refund decision when it was not read as one (PostgreSQL).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { PayoutFlowService } from '.';
import { todayBerlin } from './deadlines';

const tag = Math.random().toString(36).slice(2, 8);
const ids: string[] = [];
let adminId = '';

async function uploaded(name: string, isRefundDecision: boolean | null) {
  const [u] = await db
    .insert(users)
    .values({ email: `type-${name}-${tag}@example.com`, emailVerified: true })
    .returning();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'submitted',
      caseType: 'drv_refund',
      firstName: 'Mei',
      lastName: 'Tanaka',
    })
    .returning();
  ids.push(c.id);
  const d = await PayoutFlowService.recordDecision(
    c.id,
    {
      file: new File([Buffer.from('%PDF-1.4\n%%EOF')], 'upload.pdf', {
        type: 'application/pdf',
      }),
      receivedAt: todayBerlin(),
      runExtraction: false,
      publish: false,
      source: 'client_upload',
    },
    { id: u.id }
  );
  await db
    .update(payoutDecisions)
    .set({ extraction: { details: { isRefundDecision } } })
    .where(eq(payoutDecisions.id, d.id));
  return (confirmRefundDecision?: boolean) =>
    PayoutFlowService.publishDecision(
      c.id,
      d.id,
      {
        receivedAt: todayBerlin(),
        atlaesReceivedAt: todayBerlin(),
        recipient: 'client',
        confirmRefundDecision,
      },
      { id: adminId }
    );
}

beforeAll(async () => {
  const [a] = await db
    .insert(users)
    .values({
      email: `type-admin-${tag}@example.com`,
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  adminId = a.id;
});

afterAll(async () => {
  for (const id of ids)
    await db.delete(claimsTable).where(eq(claimsTable.id, id));
});

describe('publishing a client upload (db)', () => {
  it('read as something else → refused, confirmed or not', async () => {
    const publish = await uploaded('other', false);
    await expect(publish(true)).rejects.toMatchObject({
      status: 409,
      code: 'not_a_refund_decision',
    });
  });

  it('not readable → staff have to confirm', async () => {
    const publish = await uploaded('unclear', null);
    await expect(publish()).rejects.toMatchObject({
      status: 409,
      code: 'decision_type_unconfirmed',
    });
    expect((await publish(true)).id).toBeTruthy();
  });

  it('read as a refund decision → published', async () => {
    const publish = await uploaded('decision', true);
    expect((await publish()).id).toBeTruthy();
  });
});
