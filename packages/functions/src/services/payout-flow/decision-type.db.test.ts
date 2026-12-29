/**
 * A client's own upload is stored without a check; staff cannot publish it
 * as a refund decision when it was not read as one (PostgreSQL).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { claimsTable, claimWorkflowStates } from '../../drizzle/schema/claims';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { PayoutFlowService } from '.';
import { ClaimsApplicationService } from '../claims-application';
import { PayoutEscrowService } from './escrow';
import { todayBerlin } from './deadlines';

const tag = Math.random().toString(36).slice(2, 8);
const ids: string[] = [];
let adminId = '';
const last = { claimId: '', decisionId: '', userId: '' };
const pdf = () =>
  new File([Buffer.from('%PDF-1.4\n%%EOF')], 'upload.pdf', {
    type: 'application/pdf',
  });
const auditOf = async (claimId: string, action: string) => {
  const rows = await db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.resourceId, claimId), eq(auditLogs.action, action))
    );
  return rows as { userId: string; details: Record<string, unknown> }[];
};
const timelineOf = (claimId: string) =>
  db
    .select()
    .from(claimWorkflowStates)
    .where(eq(claimWorkflowStates.claimId, claimId));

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
  Object.assign(last, { claimId: c.id, decisionId: d.id, userId: u.id });
  return (confirmRefundDecision?: boolean, decisionTypeOverride?: string) =>
    PayoutFlowService.publishDecision(
      c.id,
      d.id,
      {
        receivedAt: todayBerlin(),
        atlaesReceivedAt: todayBerlin(),
        recipient: 'client',
        confirmRefundDecision,
        decisionTypeOverride,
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

  it('an override needs a reason; it is on the timeline and audited', async () => {
    const publish = await uploaded('override', false);
    await expect(publish(true, '  ')).rejects.toMatchObject({
      code: 'not_a_refund_decision',
    });
    const reason = 'Partial award: only the employer share is refused';
    expect((await publish(false, reason)).id).toBeTruthy();
    const [entry] = await auditOf(last.claimId, 'decision_type_overridden');
    expect(entry).toMatchObject({
      userId: adminId,
      details: {
        reason,
        decisionId: last.decisionId,
        isRefundDecision: false,
        letterType: null,
      },
    });
    expect((await timelineOf(last.claimId)).map((t) => t.metadata)).toEqual([
      expect.objectContaining({
        action: 'decision_type_overridden',
        note: reason,
      }),
    ]);
  });

  it('a reason nobody needed is not logged as an override', async () => {
    const publish = await uploaded('needless', true);
    await publish(false, 'It is one');
    expect(await auditOf(last.claimId, 'decision_type_overridden')).toEqual([]);
    // Unclear text: the written reason also covers the confirmation.
    const unclear = await uploaded('needless-2', null);
    expect((await unclear(false, 'It is one')).id).toBeTruthy();
    expect(await auditOf(last.claimId, 'decision_type_overridden')).toEqual([]);
  });

  it('a rejected upload is kept, and the client can upload again', async () => {
    const publish = await uploaded('reject', false);
    const { claimId, decisionId, userId } = { ...last };
    const again = () =>
      PayoutEscrowService.clientUploadDecision(userId, [pdf()]);
    await expect(again()).rejects.toMatchObject({ status: 409 });

    const reason = 'This is a letter about the health insurance';
    await PayoutFlowService.rejectUpload(claimId, decisionId, reason, {
      id: adminId,
    });
    const [row] = await db
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.id, decisionId));
    expect(row.documentId).toBeTruthy();
    expect(
      (await auditOf(claimId, 'decision_upload_rejected'))[0]
    ).toMatchObject({ userId: adminId, details: { reason, decisionId } });
    await expect(publish(true)).rejects.toMatchObject({ status: 409 });
    await expect(
      PayoutFlowService.rejectUpload(claimId, decisionId, reason, {
        id: adminId,
      })
    ).rejects.toMatchObject({ status: 409 });

    let st = await PayoutFlowService.getClientState(userId);
    expect(st.decisionRequest).toMatchObject({ open: true, uploadedAt: null });
    expect(st.decisionRequest.rejectedAt).toBeTruthy();
    expect(st.tasks.map((t) => t.kind)).toContain('upload_decision');
    // The staff reason stays with staff.
    expect(JSON.stringify(st)).not.toContain('health insurance');
    expect(await timelineOf(claimId)).toHaveLength(1);
    expect(
      await ClaimsApplicationService.getWorkflowHistory(claimId, userId)
    ).toEqual([]);

    await again();
    st = await PayoutFlowService.getClientState(userId);
    expect(st.decisionRequest.rejectedAt).toBeNull();
    expect(st.decisionRequest.uploadedAt).toBeTruthy();
  });
});

describe('recording a decision as staff (db)', () => {
  const record = async (name: string, runExtraction: boolean, more = {}) => {
    await uploaded(name, null);
    return PayoutFlowService.recordDecision(
      last.claimId,
      {
        file: pdf(),
        receivedAt: todayBerlin(),
        atlaesReceivedAt: todayBerlin(),
        recipient: 'client',
        source: 'admin',
        runExtraction,
        ...more,
      },
      { id: adminId }
    );
  };

  it('read as a refund decision → no confirmation needed', async () => {
    process.env.MISTRAL_API_KEY = 'test-key';
    const json = (body: object) =>
      new Response(JSON.stringify(body), { status: 200 });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).includes('/ocr')
        ? json({ pages: [{ markdown: 'Bescheid' }] })
        : json({
            choices: [{ message: { content: '{"isRefundDecision": true}' } }],
          })
    );
    try {
      expect((await record('plain', true)).id).toBeTruthy();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      delete process.env.MISTRAL_API_KEY;
    }
    const rows = await auditOf(last.claimId, 'payout_decision_recorded');
    expect(rows.map((r) => r.details)).toContainEqual(
      expect.objectContaining({
        isRefundDecision: true,
        confirmedByStaff: false,
        extractionSkipped: false,
      })
    );
  });

  it('the audit log says that the extraction was skipped', async () => {
    await record('skipped', false, { confirmRefundDecision: true });
    const rows = await auditOf(last.claimId, 'payout_decision_recorded');
    expect(rows.map((r) => r.details)).toContainEqual(
      expect.objectContaining({
        extractionSkipped: true,
        confirmedByStaff: true,
      })
    );
  });
});
