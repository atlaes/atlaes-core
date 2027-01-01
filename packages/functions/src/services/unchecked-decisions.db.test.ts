/**
 * A newer decision nobody has checked: money that comes in is not matched
 * to the older one by itself, and nothing is invoiced or sent (S1).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs, documents } from '../drizzle/schema/shared';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import { payoutDecisions } from '../drizzle/schema/payout';
import { payoutEmailLog, payoutTasks } from '../drizzle/schema/payout-emails';
import { moneyWorld } from '../test/money';
import { setInvoiceProviderForTests } from './invoicing';
import { PayoutEmailService } from './payout-emails';
import { PayoutFlowService } from './payout-flow';
import { PayoutEscrowService } from './payout-flow/escrow';
import { RefundDocumentsService } from './payout-flow/refund-documents';
import { StatementImportService } from './statement-import';
import { UNCHECKED_NOTE } from './unchecked-decisions';

const w = moneyWorld();
let invoices: string[] = [];
/** Each case its own amount: equal credits look like a duplicate. */
let amount = 10000;
const recheck = () =>
  StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
const mails = async (claimId: string) =>
  (
    await db
      .select({ t: payoutEmailLog.template })
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, claimId))
  ).map((r: { t: string }) => r.t);
const matches = (claimId: string) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, 'payout_release_matched'),
        eq(auditLogs.resourceId, claimId)
      )
    );
/** One published, a second one waits, then the first amount arrives. */
async function waiting(
  second: 'same' | 'other',
  over: Parameters<typeof w.decide>[2] = { publish: false }
) {
  const c = await w.newCase();
  amount += 10;
  const first = await w.decide(c.id, amount);
  const newer = await w.decide(
    c.id,
    second === 'same' ? amount : amount + 2000,
    over
  );
  const { lines } = await w.credits([[c.text, amount]]);
  invoices = [];
  await recheck();
  return { c, first, newer, lines };
}

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'fake',
    createInvoice: async () => {
      const id = randomUUID();
      invoices.push(id);
      return {
        status: 'created',
        providerId: id,
        invoiceNumber: `T-${id.slice(0, 8)}`,
      };
    },
  } as never);
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
});

describe('a newer decision waits for its check', () => {
  it('books the credit but matches, invoices and invites nobody', async () => {
    const { c, lines } = await waiting('other');
    expect((await w.line(lines[0])).status).toBe('matched');
    const [r] = await w.releases(c.id);
    expect(r).toMatchObject({ matchedAt: null, invitedAt: null });
    expect(invoices).toHaveLength(0);
    expect(await mails(c.id)).not.toContain('E1R');
    // Again, by every way in.
    await recheck();
    await PayoutFlowService.recheckOpenRelease(c.id);
    await PayoutEmailService.run(c.id);
    expect((await w.releases(c.id))[0].matchedAt).toBeNull();
    expect(invoices).toHaveLength(0);

    // Staff see why, and a task is open.
    expect(await PayoutFlowService.managerMatchNote(c.id)).toBe(UNCHECKED_NOTE);
    const view = await PayoutEscrowService.adminView(c.id);
    expect(view.releases[0].readiness).toMatchObject({
      matchedAt: null,
      gap: null,
      managerNote: UNCHECKED_NOTE,
    });
    const { items } = await RefundDocumentsService.list(new Date(), c.id);
    expect(items).toMatchObject([
      { kind: 'reconcile', uncheckedNewer: true, unverifiedUpload: true },
    ]);
    const [task] = await db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, c.id),
          eq(payoutTasks.kind, 'award_mismatch')
        )
      );
    expect(task).toMatchObject({ status: 'open' });
    expect(task.detail).toContain('a newer decision waits for its check');
  });

  it('only a manager matches the older one, with a reason, once', async () => {
    const { c, newer } = await waiting('other');
    const [r] = await w.releases(c.id);
    const match = (note: string | null, may: boolean) =>
      PayoutFlowService.matchRelease(
        r.id,
        { note, mayApproveDifference: may },
        w.actor()
      );
    await expect(match('Same letter', false)).rejects.toMatchObject({
      status: 403,
    });
    await expect(match(null, true)).rejects.toMatchObject({
      code: 'reason_required',
    });
    expect(invoices).toHaveLength(0);
    await match('The newer letter is about the interest only', true);
    await expect(match('Again', true)).rejects.toMatchObject({ status: 409 });
    expect(invoices).toHaveLength(1);
    expect((await w.releases(c.id))[0].invitedAt).not.toBeNull();
    expect(await matches(c.id)).toMatchObject([
      { details: { matchedBy: 'staff', uncheckedDecisionId: newer.id } },
    ]);
  });

  it('rejecting the newer one matches the older one, once', async () => {
    const { c, first, newer } = await waiting('other');
    await PayoutFlowService.rejectUpload(
      c.id,
      newer.id,
      'Not a decision',
      w.actor()
    );
    const rows = await w.releases(c.id);
    expect(rows).toMatchObject([{ decisionId: first.id, matchedBy: 'auto' }]);
    expect(rows[0].invitedAt).not.toBeNull();
    await recheck();
    expect(invoices).toHaveLength(1);
    expect((await mails(c.id)).filter((t: string) => t === 'E1R')).toHaveLength(
      1
    );
    expect(await matches(c.id)).toHaveLength(1);
  });

  it('a credit for the newer amount never goes to the older one', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 7000);
    const newer = await w.decide(c.id, 12000, { publish: false });
    const { lines } = await w.credits([[c.name, 7000]]);
    await recheck();
    // Name and amount alone: the credit itself waits.
    expect((await w.line(lines[0])).status).toBe('unmatched');
    await PayoutFlowService.rejectUpload(c.id, newer.id, 'Other', w.actor());
    expect((await w.line(lines[0])).status).toBe('matched');
    expect(await w.releases(c.id)).toHaveLength(1);
  });

  it('a copy the client uploaded counts until staff closed it', async () => {
    const { c, newer, lines } = await waiting('same', {
      publish: false,
      source: 'client_upload',
    });
    expect((await w.line(lines[0])).status).toBe('matched');
    expect((await w.releases(c.id))[0].matchedAt).toBeNull();
    const [d] = await db
      .select()
      .from(payoutDecisions)
      .where(eq(payoutDecisions.id, newer.id));
    const [doc] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, d.documentId!));
    const [letter] = await db
      .insert(lawFirmLetters)
      .values({
        lawFirmId: w.firmId(),
        claimId: c.id,
        documentId: doc.id,
        fileName: 'copy.pdf',
        fileType: 'application/pdf',
        fileSize: 10,
        fileSha256: randomUUID(),
        s3Key: doc.s3Key,
        status: 'filed',
        channel: 'client',
        sourceType: 'payout_decision',
        sourceId: newer.id,
        nextStepStatus: 'pending',
        ocrStatus: 'done',
        matchReason: 'manual',
      } as never)
      .returning();
    const res = await w.call(
      'manager',
      'POST',
      `/admin/letters/${letter.id}/duplicate`
    );
    expect(res.status).toBe(200);
    const [r] = await w.releases(c.id);
    expect(r).toMatchObject({ matchedBy: 'auto' });
    expect(invoices).toHaveLength(1);
  });

  it('two at once match once after the check', async () => {
    const { c, newer } = await waiting('other');
    await PayoutFlowService.rejectUpload(c.id, newer.id, 'No', w.actor());
    await Promise.all([
      PayoutFlowService.uncheckedSettled(c.id, w.actor()),
      PayoutFlowService.uncheckedSettled(c.id, w.actor()),
    ]);
    expect(await matches(c.id)).toHaveLength(1);
    expect(invoices).toHaveLength(1);
  });

  it('an older one that waits changes nothing', async () => {
    const c = await w.newCase();
    const older = await w.decide(c.id, 10000, { publish: false });
    await db
      .update(payoutDecisions)
      .set({ decisionDate: '2026-01-05' })
      .where(eq(payoutDecisions.id, older.id));
    await w.decide(c.id, 8000);
    await w.credits([[c.text, 8000]]);
    await recheck();
    expect((await w.releases(c.id))[0].matchedBy).toBe('auto');
  });

  it('CompanyPension is matched as before', async () => {
    const c = await w.newCase({ caseType: 'bav_cashout' });
    await w.decide(c.id, 10000);
    await w.decide(c.id, 12000, { publish: false, source: 'client_upload' });
    expect(await PayoutFlowService.managerMatchNote(c.id)).toBeNull();
  });
});

it('matched before it arrived: no invitation until it is checked', async () => {
  const c = await w.newCase({ contactPausedAt: new Date() });
  await w.decide(c.id, 9000);
  await w.credits([[c.text, 9000]]);
  await recheck();
  expect((await w.releases(c.id))[0].matchedAt).not.toBeNull();
  const newer = await w.decide(c.id, 12000, { publish: false });
  const { claimsTable } = await import('../drizzle/schema/claims');
  await db
    .update(claimsTable)
    .set({ contactPausedAt: null })
    .where(eq(claimsTable.id, c.id));
  await PayoutEmailService.run(c.id);
  expect((await w.releases(c.id))[0].invitedAt).toBeNull();
  await PayoutFlowService.rejectUpload(c.id, newer.id, 'Other', w.actor());
  expect((await w.releases(c.id))[0].invitedAt).not.toBeNull();
});
