/**
 * A client's own upload is stored without a check; staff cannot publish it
 * as a refund decision when it was not read as one (PostgreSQL).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger } from '../../utils/logger';
import * as s3 from '../../utils/s3';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import {
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
} from '../../drizzle/schema/claims';
import { payoutDecisions } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { PayoutFlowService } from '.';
import { ClaimsApplicationService } from '../claims-application';
import { PayoutQueueService } from '../payout-queue';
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
      decisionDate: todayBerlin(),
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
    expect(
      (await auditOf(last.claimId, 'payout_decision_published'))[0].details
    ).toMatchObject({
      typeReason: 'It is one',
      confirmedByStaff: true,
      confirmedThrough: 'written_reason',
      typeOverridden: false,
    });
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

describe('publish, reject and their records (db)', () => {
  it('of a publish and a reject at the same time only one goes through', async () => {
    for (let i = 0; i < 6; i++) {
      const publish = await uploaded(`race-${i}`, true);
      const { claimId, decisionId } = { ...last };
      const res = await Promise.allSettled([
        publish(),
        PayoutFlowService.rejectUpload(claimId, decisionId, 'Wrong letter', {
          id: adminId,
        }),
      ]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        res.find((r): r is PromiseRejectedResult => r.status === 'rejected')
          ?.reason
      ).toMatchObject({ status: 409 });
      const [row] = await db
        .select()
        .from(payoutDecisions)
        .where(eq(payoutDecisions.id, decisionId));
      expect(!!row.publishedAt).toBe(row.source === 'client_upload');
    }
  });

  it('without its record nothing is published, rejected or stored', async () => {
    const boom = `boom ${tag}`;
    const publish = await uploaded('atomic', false);
    const { claimId, decisionId } = { ...last };
    const count = async () => ({
      decisions: (
        await db
          .select()
          .from(payoutDecisions)
          .where(eq(payoutDecisions.claimId, claimId))
      ).length,
      files: (
        await db
          .select()
          .from(claimDocuments)
          .where(eq(claimDocuments.claimId, claimId))
      ).length,
      audits:
        (await auditOf(claimId, 'payout_decision_published')).length +
        (await auditOf(claimId, 'payout_decision_recorded')).length,
    });
    const before = await count();
    await db.execute(
      sql.raw(
        `ALTER TABLE claims.claim_workflow_states ADD CONSTRAINT test_boom CHECK (metadata->>'note' IS DISTINCT FROM '${boom}') NOT VALID`
      )
    );
    try {
      await expect(publish(false, boom)).rejects.toThrow();
      await expect(
        PayoutFlowService.rejectUpload(claimId, decisionId, boom, {
          id: adminId,
        })
      ).rejects.toThrow();
      await expect(
        PayoutFlowService.recordDecision(
          claimId,
          {
            file: pdf(),
            source: 'admin',
            runExtraction: false,
            letterType: 'rejection',
            decisionTypeOverride: boom,
          },
          { id: adminId }
        )
      ).rejects.toThrow();
    } finally {
      await db.execute(
        sql.raw(
          'ALTER TABLE claims.claim_workflow_states DROP CONSTRAINT test_boom'
        )
      );
    }
    expect(await count()).toEqual(before);
    // The retry works and keeps the reason.
    expect((await publish(false, 'Partial award')).id).toBeTruthy();
    expect(
      (await auditOf(claimId, 'decision_type_overridden'))[0].details.reason
    ).toBe('Partial award');
  });

  it('a file that stays linked after a failed recording is reported', async () => {
    await uploaded('unlink', null);
    const { claimId } = { ...last };
    const audit = vi
      .spyOn(PayoutFlowService, 'audit')
      .mockRejectedValueOnce(new Error('audit down'));
    const unlink = vi.spyOn(db, 'delete').mockImplementationOnce(() => {
      throw new Error('unlink down');
    });
    const log = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      await expect(
        PayoutFlowService.recordDecision(
          claimId,
          {
            file: pdf(),
            source: 'admin',
            runExtraction: false,
            confirmRefundDecision: true,
          },
          { id: adminId }
        )
      ).rejects.toThrow('audit down');
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('still linked'),
        expect.objectContaining({ claimId, documentId: expect.any(String) })
      );
    } finally {
      audit.mockRestore();
      unlink.mockRestore();
      log.mockRestore();
    }
  });

  it('a failing task clean-up does not stop the follow-up steps', async () => {
    const publish = await uploaded('followup', true);
    const spy = vi
      .spyOn(PayoutEscrowService, 'resolveTasksByKind')
      .mockRejectedValue(new Error('down'));
    try {
      expect((await publish()).id).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
    expect(await auditOf(last.claimId, 'client_updates_decision')).toHaveLength(
      1
    );
  });

  it('a rejected file is no decision: not for the claim shown, nor to download', async () => {
    await uploaded('two-claims', false);
    const { claimId, decisionId, userId } = { ...last };
    const [firm] = await db
      .insert(lawFirms)
      .values({ name: `Type firm ${tag}` })
      .returning();
    const release = await PayoutFlowService.onFundsRecorded(claimId, {
      amountEur: 5000,
      valueDate: todayBerlin(),
    });
    await db.insert(payoutLines).values({
      lawFirmId: firm.id,
      claimId,
      payoutReleaseId: release.id,
      kind: 'client',
      recipient: 'Mei',
      amount: '4000.00',
      account: 'test account',
      transferMethod: 'SEPA',
      reference: `Beitragserstattung ${tag}`,
    });
    const download = () =>
      PayoutQueueService.getDownload({
        firmId: firm.id,
        kind: 'bescheid',
        claimId,
        actorId: adminId,
      });
    const spy = vi
      .spyOn(s3, 'getPresignedUrl')
      .mockImplementation(async (key: string) => key);
    expect(await download()).not.toBeNull();
    await PayoutFlowService.rejectUpload(claimId, decisionId, 'Wrong letter', {
      id: adminId,
    });
    expect(await download()).toBeNull();
    spy.mockRestore();
    await db.delete(payoutLines).where(eq(payoutLines.claimId, claimId));
    await db.delete(lawFirms).where(eq(lawFirms.id, firm.id));

    const [newer] = await db
      .insert(claimsTable)
      .values({
        userId,
        status: 'submitted',
        caseType: 'drv_refund',
        firstName: 'Mei',
        lastName: 'Tanaka',
        updatedAt: new Date(Date.now() + 60_000),
      })
      .returning();
    ids.push(newer.id);
    expect((await PayoutFlowService.getClientState(userId)).claimId).toBe(
      newer.id
    );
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
        ? json({
            pages: [
              {
                markdown:
                  'Erstattungsbescheid. Der Arbeitgeberanteil: Ihr Antrag wird abgelehnt.',
              },
            ],
          })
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
    const stored = await db
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.claimId, last.claimId));
    expect(stored.map((d) => d.extraction)).toContainEqual(
      expect.objectContaining({ rejectionWording: true })
    );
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
