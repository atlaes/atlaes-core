/**
 * A payment on the wrong case, against PostgreSQL: stopped at once, taken
 * back by a manager before the invoice, after the client was told and after
 * the signature; never while money may be on its way; and nothing is
 * invoiced, corrected or paid twice.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutEmailLog,
  payoutTasks,
} from '../../drizzle/schema/payout-emails';
import { payoutInstructions } from '../../drizzle/schema/payout-holds';
import {
  fundsReceipts,
  invoices,
  payoutLines,
} from '../../drizzle/schema/payout-queue';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { assignmentCorrections } from '../../drizzle/schema/money-corrections';
import { moneyWorld, type MoneyCase } from '../../test/money';
import { claimCase } from '../client-updates/case-columns';
import { setInvoiceProviderForTests } from '../invoicing';
import { PayoutEmailService } from '../payout-emails';
import { PayoutQueueService } from '../payout-queue';
import { lockForTransfer } from '../payout-queue/transfer-lock';
import { reopenSmallRefund, settleSmallRefunds } from '../small-refunds';
import { StatementImportService } from '../statement-import';
import { undoUpload } from '../statement-import/bookings';
import { PayoutFlowService } from '.';
import { todayBerlin } from './deadlines';

const w = moneyWorld();
let made = 0;
let corrected = 0;
let failCorrection = false;

beforeAll(async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  setInvoiceProviderForTests({
    name: 'lexoffice',
    createInvoice: async () => {
      made++;
      return {
        status: 'issued',
        providerId: `lx-${w.tag}-${made}`,
        invoiceNumber: `RE-${w.tag}-${made}`,
      };
    },
    createCancellation: async () => {
      if (failCorrection) throw new Error('Lexware does not answer');
      corrected++;
      return {
        status: 'issued',
        providerId: `lxc-${w.tag}-${corrected}`,
        invoiceNumber: `RK-${w.tag}-${corrected}`,
      };
    },
    readInvoice: async (id: string) => ({
      status: 'issued',
      providerId: id,
      invoiceNumber: id,
    }),
    markPaid: async () => ({ synced: false }),
  } as never);
  await w.start();
});
afterAll(async () => {
  await w.stop();
  setInvoiceProviderForTests(null);
});

const base = (c: MoneyCase, id: string) =>
  `/admin/payout/claims/${c.id}/releases/${id}/assignment`;
const why = {
  reason: 'The bank letter names another person',
  evidence: 'Letter of the DRV of 3 December',
};
const view = async (c: MoneyCase, id: string) =>
  (await w.call('case_manager', 'GET', base(c, id))).body.assignment;
const undo = (
  c: MoneyCase,
  id: string,
  body: object = {},
  who: 'manager' | 'case_manager' = 'manager'
) => w.call(who, 'POST', `${base(c, id)}/undo`, { ...why, ...body });
const release = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const docs = (claimId: string) =>
  db.select().from(invoices).where(eq(invoices.claimId, claimId));
const open = (claimId: string, kind: string) =>
  db
    .select()
    .from(payoutTasks)
    .where(
      and(
        eq(payoutTasks.claimId, claimId),
        eq(payoutTasks.kind, kind),
        eq(payoutTasks.status, 'open')
      )
    );
const mails = async (claimId: string) =>
  (
    await db
      .select()
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, claimId))
  ).length;

/** A credit on a case, by hand of a case manager. */
async function booked(amount: number, decision: number | null = amount) {
  const c = await w.newCase();
  if (decision != null) await w.decide(c.id, decision);
  const { importId, lines } = await w.credits([
    [`Erstattung ${c.vsnr}`, amount],
  ]);
  await w.assign(lines[0], c.id);
  const [r] = await w.releases(c.id);
  return { c, r, lineId: lines[0], importId };
}
async function signed(amount: number) {
  const b = await booked(amount);
  await w.sign(b.c, b.r.id);
  return { ...b, r: await release(b.r.id) };
}

describe('before the invoice', () => {
  it('nothing is corrected and nobody has to be told', async () => {
    const { c, r, lineId } = await booked(2101, null);
    expect(await docs(c.id)).toHaveLength(0);
    const res = await undo(c, r.id);
    expect(res).toMatchObject({
      status: 200,
      body: { undone: true, clientTold: false, invoiceErrors: [] },
    });
    expect((await release(r.id)).status).toBe('cancelled');
    expect(await docs(c.id)).toHaveLength(0);
    expect(await open(c.id, 'wrong_payment_told')).toHaveLength(0);
    expect(await w.line(lineId)).toMatchObject({
      status: 'unmatched',
      claimId: null,
    });
    // The case does not wait for a decision about money it never had.
    const [k] = await db.select().from(claimCase).where(eq(claimCase.id, c.id));
    expect(k).toMatchObject({
      fundsReceivedAt: null,
      fundsBeforeDecision: false,
    });
    // How it came to the case stays on file.
    const [kept] = await db
      .select()
      .from(assignmentCorrections)
      .where(eq(assignmentCorrections.releaseId, r.id));
    expect(kept).toMatchObject({
      claimId: c.id,
      statementLineId: lineId,
      ...why,
      correctedBy: w.ids.manager,
      snapshot: {
        amountEur: '2101.00',
        assignment: {
          how: 'person',
          by: w.ids.case_manager,
          note: 'Name in the letter of the bank',
        },
      },
    });
  });

  it('only a manager takes back, with reason and evidence', async () => {
    const { c, r } = await booked(2102, null);
    expect((await undo(c, r.id, {}, 'case_manager')).status).toBe(403);
    expect((await undo(c, r.id, { reason: '' })).status).toBe(400);
    expect((await undo(c, r.id, { evidence: '' })).status).toBe(400);
    expect((await release(r.id)).status).toBe('open');
  });
});

describe('the note that decision and payment differ', () => {
  const differs = async (id: string) =>
    (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0]
      .payoutAmountMismatch;
  it('goes with the payment that is taken back', async () => {
    const { c, r } = await booked(3100, 3000);
    expect(await differs(c.id)).toBe(true);
    expect((await undo(c, r.id)).status).toBe(200);
    expect(await differs(c.id)).toBe(false);
  });
});

describe('stopped', () => {
  it('by a case manager: closed to the client, no mail, invoice or signature', async () => {
    const { c, r } = await booked(2201);
    expect((await PayoutFlowService.getClientState(c.userId)).release?.id).toBe(
      r.id
    );
    const sent = await mails(c.id);
    const stop = () =>
      w.call('case_manager', 'POST', `${base(c, r.id)}/stop`, {
        reason: 'Another first name in the letter',
      });
    expect((await stop()).body).toMatchObject({ stopped: true });
    expect((await stop()).body).toMatchObject({ stopped: false });
    expect(await view(c, r.id)).toMatchObject({
      stopped: { kind: 'wrong_case', uncertain: false },
      problem: null,
    });
    const state = await PayoutFlowService.getClientState(c.userId);
    expect(state.release).toBeNull();
    expect(state.decision).toBeNull();
    await expect(
      PayoutFlowService.chooseDestination(c.userId, r.id, {
        country: 'DE',
        currency: 'EUR',
      })
    ).rejects.toMatchObject({ status: 404 });
    await PayoutEmailService.run(c.id, new Date(Date.now() + 8 * 86_400_000));
    expect(await mails(c.id)).toBe(sent);
    const [task] = await open(c.id, 'assignment_stopped');
    expect(task.detail).toContain('Another first name in the letter');
    const [mirror] = await db
      .select()
      .from(staffTasks)
      .where(eq(staffTasks.sourceId, task.id));
    expect(mirror).toMatchObject({ type: 'payout_alert', status: 'open' });

    // It was right after all; only a manager says so.
    const resume = (who: 'manager' | 'case_manager') =>
      w.call(who, 'POST', `${base(c, r.id)}/resume`, {
        reason: 'Same person, second first name',
      });
    expect((await resume('case_manager')).status).toBe(403);
    expect((await resume('manager')).body).toMatchObject({ resumed: true });
    expect((await resume('manager')).body).toMatchObject({ resumed: false });
    expect(await open(c.id, 'assignment_stopped')).toHaveLength(0);
    expect((await PayoutFlowService.getClientState(c.userId)).release?.id).toBe(
      r.id
    );
    expect((await release(r.id)).heldAt).toBeNull();
  });

  it('a decision that arrives now neither matches nor invoices', async () => {
    const { c, r } = await booked(2202, null);
    await w.call('case_manager', 'POST', `${base(c, r.id)}/stop`, {
      reason: 'Unclear reference',
    });
    await w.decide(c.id, 2202);
    expect((await release(r.id)).matchedAt).toBeNull();
    await expect(
      PayoutFlowService.matchRelease(r.id, { note: 'ok' }, w.actor())
    ).rejects.toMatchObject({ code: 'assignment_stopped' });
    expect(await docs(c.id)).toHaveLength(0);
    expect(await mails(c.id)).toBe(0);
    // Let go, it is matched and invoiced once.
    await w.call('manager', 'POST', `${base(c, r.id)}/resume`, {
      reason: 'The reference is right',
    });
    expect((await release(r.id)).matchedAt).not.toBeNull();
    expect(await docs(c.id)).toHaveLength(1);
  });
});

describe('after the client was told', () => {
  it('one correction, one task, once; the credit goes to the right case', async () => {
    const { c, r, lineId } = await booked(2301);
    expect((await docs(c.id)).map((d) => d.status)).toEqual(['issued']);
    await db
      .update(payoutReleases)
      .set({ invitedAt: new Date() })
      .where(eq(payoutReleases.id, r.id));
    await db
      .update(claimCase)
      .set({
        submissionDate: todayBerlin(),
        clientUpdateStoppedAt: new Date(),
        clientUpdateStopReason: 'payout_invitation',
        nextClientUpdateDue: null,
      })
      .where(eq(claimCase.id, c.id));
    const before = corrected;
    expect((await view(c, r.id)).started.join(' ')).toMatch(
      /Assigned by a person.*Invoice RE-.*issued.*client was invited/
    );
    // Two managers at once.
    const both = await Promise.all([undo(c, r.id), undo(c, r.id)]);
    expect(both.map((x) => x.status)).toEqual(expect.arrayContaining([200]));
    expect(both.filter((x) => x.body.undone)).toHaveLength(1);
    expect((await undo(c, r.id)).body).toMatchObject({
      undone: false,
      invoiceErrors: [],
    });
    expect(corrected).toBe(before + 1);
    expect((await docs(c.id)).filter((d) => d.kind === 'cancellation')).toEqual(
      [expect.objectContaining({ status: 'issued' })]
    );
    const tasks = await open(c.id, 'wrong_payment_told');
    expect(tasks).toHaveLength(1);
    expect(tasks[0].detail).toMatch(/EUR 2301\.00 .*invited on/);
    expect(await open(c.id, 'assignment_stopped')).toHaveLength(0);
    // The client waits for the refund again and hears from us.
    const [k] = await db.select().from(claimCase).where(eq(claimCase.id, c.id));
    expect(k.clientUpdateStoppedAt).toBeNull();
    expect(k.nextClientUpdateDue).not.toBeNull();
    expect(
      (await PayoutFlowService.getClientState(c.userId)).release
    ).toBeNull();

    // A second check does not book it back; a manager moves it once.
    await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
    expect((await w.line(lineId)).status).toBe('unmatched');
    const right = await w.newCase();
    await expect(w.assign(lineId, right.id)).rejects.toMatchObject({
      status: 403,
    });
    const move = () =>
      StatementImportService.assign({
        lineId,
        claimId: right.id,
        adminId: w.ids.manager,
        confirmOtherCase: true,
        reassignmentReason: why.reason,
      });
    const moved = await Promise.allSettled([move(), move()]);
    expect(moved.filter((m) => m.status === 'fulfilled')).toHaveLength(1);
    const live = await db
      .select()
      .from(fundsReceipts)
      .where(eq(fundsReceipts.statementLineId, lineId));
    expect(live.map((x) => x.claimId)).toEqual([right.id]);
  });

  it('an invoice that could not be corrected is finished by a second call', async () => {
    const { c, r } = await booked(2302);
    failCorrection = true;
    const first = await undo(c, r.id);
    failCorrection = false;
    expect(first.status).toBe(200);
    expect((await release(r.id)).status).toBe('cancelled');
    await undo(c, r.id);
    const all = await docs(c.id);
    expect(all.filter((d) => d.kind === 'invoice')).toHaveLength(1);
    expect(all.filter((d) => d.kind === 'cancellation')).toHaveLength(1);
    expect(all.find((d) => d.kind === 'invoice')!.status).toBe('cancelled');
  });
});

describe('after the signature', () => {
  it('waits for the word that nothing was sent, and files the instruction', async () => {
    const { c, r } = await signed(2401);
    const lines = () =>
      db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, r.id));
    expect((await lines()).length).toBeGreaterThan(0);
    const refused = await undo(c, r.id);
    expect(refused).toMatchObject({
      status: 409,
      body: { code: 'confirm_nothing_sent' },
    });
    // The refusal leaves everything stopped, for the law firm as well.
    expect((await release(r.id)).assignmentStoppedAt).not.toBeNull();
    expect(
      (await db.transaction((tx: any) => lockForTransfer(tx, r.id))).held
    ).toBe(true);
    expect((await undo(c, r.id, { nothingSent: true })).body).toMatchObject({
      undone: true,
      clientTold: true,
    });
    expect(await lines()).toHaveLength(0);
    const [old] = await db
      .select()
      .from(payoutInstructions)
      .where(eq(payoutInstructions.releaseId, r.id));
    expect(old).toMatchObject({
      zeDocumentNumber: r.zeDocumentNumber,
      supersededBy: w.ids.manager,
    });
    const [claim] = await db
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, c.id));
    expect(claim).toMatchObject({
      payoutReleasedAt: null,
      payoutReleaseId: null,
      payoutZeDocumentId: null,
    });
  });

  it('the firm reports it as sent meanwhile: that is cleared up first', async () => {
    const { c, r } = await signed(2404);
    await undo(c, r.id);
    const lines = () =>
      db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, r.id));
    const client = (await lines()).find((l) => l.kind === 'client')!;
    await expect(
      PayoutQueueService.markLinePaid({
        firmId: w.firmId(),
        lineId: client.id,
        paidOn: todayBerlin(),
        actorId: w.ids.case_manager,
      })
    ).rejects.toThrow();
    expect((await lines()).every((l) => l.status === 'open')).toBe(true);
    // The word of the manager does not outweigh the report of the firm.
    expect(await undo(c, r.id, { nothingSent: true })).toMatchObject({
      status: 409,
      body: { code: 'transfer_open' },
    });
    expect((await release(r.id)).status).toBe('signed');
  });

  it('a payout that was sent, even in part, stays where it is', async () => {
    const { c, r } = await signed(2402);
    await db
      .update(payoutLines)
      .set({ status: 'paid', paidAt: new Date() } as never)
      .where(
        and(
          eq(payoutLines.payoutReleaseId, r.id),
          eq(payoutLines.kind, 'client')
        )
      );
    const before = corrected;
    for (const nothingSent of [false, true])
      expect(await undo(c, r.id, { nothingSent })).toMatchObject({
        status: 409,
        body: { code: 'execution_begun' },
      });
    expect(await release(r.id)).toMatchObject({ status: 'signed' });
    expect((await release(r.id)).assignmentStoppedAt).not.toBeNull();
    expect(corrected).toBe(before);
  });

  it('a doubt about a transfer is never cleared by stopping again', async () => {
    const { c, r } = await booked(2403);
    const stop = (uncertain: boolean) =>
      w.call('case_manager', 'POST', `${base(c, r.id)}/stop`, {
        reason: 'The firm is not sure',
        uncertain,
      });
    await stop(true);
    await stop(false);
    expect((await undo(c, r.id)).body.code).toBe('confirm_nothing_sent');
    // Nor by the other button for the same thing.
    const cancel = await w.call(
      'manager',
      'POST',
      `/admin/payout/releases/${r.id}/cancel`,
      { reason: 'Wrong case' }
    );
    expect(cancel).toMatchObject({
      status: 409,
      body: { code: 'confirm_nothing_sent' },
    });
  });
});

describe('a settled small refund', () => {
  it('has to be reopened first, on every way back', async () => {
    const { c, r, importId } = await booked(300);
    const year = Number(todayBerlin().slice(0, 4));
    await settleSmallRefunds({
      year,
      claimIds: [c.id],
      reference: 'LF-1',
      actorId: w.ids.manager,
    });
    const cancel = () =>
      w.call('manager', 'POST', `/admin/payout/releases/${r.id}/cancel`, {
        reason: 'Wrong case',
      });
    expect(await cancel()).toMatchObject({
      status: 409,
      body: {
        code: 'small_refund_settled',
        error: expect.stringContaining('Reopen it'),
      },
    });
    const upload = await undoUpload({
      importId,
      reason: 'Wrong file',
      actorId: w.ids.manager,
    });
    expect(upload.undone).toHaveLength(0);
    expect(upload.blocked).toHaveLength(1);
    expect(await undo(c, r.id)).toMatchObject({
      status: 409,
      body: { code: 'small_refund_settled' },
    });
    expect((await release(r.id)).status).toBe('open');
    await reopenSmallRefund({
      claimId: c.id,
      reason: 'Wrong case',
      actorId: w.ids.manager,
    });
    expect((await undo(c, r.id)).body).toMatchObject({ undone: true });
  });

  it('settled in the same moment: one of the two is refused', async () => {
    const { c, r } = await booked(301);
    const [a, b] = await Promise.allSettled([
      settleSmallRefunds({
        year: Number(todayBerlin().slice(0, 4)),
        claimIds: [c.id],
        reference: 'LF-2',
        actorId: w.ids.manager,
      }),
      PayoutFlowService.cancelRelease(
        r.id,
        { reason: 'Wrong case' },
        w.actor()
      ),
    ]);
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected']);
  });
});

it('the audit trail names who took back what', async () => {
  const { c, r, lineId } = await booked(2501);
  await undo(c, r.id);
  const [log] = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resourceId, c.id),
        eq(auditLogs.action, 'payout_release_cancelled')
      )
    );
  expect(log).toMatchObject({
    userId: w.ids.manager,
    details: { releaseId: r.id, ...why, statementLinesReopened: [lineId] },
  });
});
