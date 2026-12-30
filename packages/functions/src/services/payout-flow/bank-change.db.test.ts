/**
 * Bank change after signing (launch handover ch. 08) against PostgreSQL:
 * hold, new instruction, release of the hold. Nothing is paid twice and an
 * old instruction is never used again. Sample IBANs only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import {
  payoutInstructions,
  payoutReleaseHolds,
} from '../../drizzle/schema/payout-holds';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { clearPayoutAccountCache } from '../payout-accounts';
import { PayoutQueueService } from '../payout-queue';
import * as limits from '../payout-queue/config';
import { publishedDecision, signaturePng } from '../../test/payout';
import { priorFeesOf } from './additional-award';
import { BankChangeService } from './bank-change';
import { PayoutEscrowService } from './escrow';
import { pendingTransferMateRows } from './transfermate-sheet';
import { PayoutFlowService } from '.';

const OLD = 'DE89370400440532013000';
const NEW = 'DE02120300000000202051';
const tag = Math.random().toString(36).slice(2, 8);
let firmId = '';
let staff = { id: '' };
let manager = { id: '' };
const claimIds: string[] = [];
let n = 0;

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function client() {
  n += 1;
  const [u] = await db
    .insert(users)
    .values({ email: `bc-${n}-${tag}@example.com`, emailVerified: true })
    .returning();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      status: 'submitted',
      firstName: 'Robin',
      lastName: `Example${n}`,
      nationality: 'Germany',
      currentCountry: 'Germany',
      lawFirmId: firmId,
      lawFirmRef: `T-${n}`,
      handlingRoute: 'law_firm',
    })
    .returning();
  claimIds.push(c.id);
  return { userId: u.id, claimId: c.id };
}

/** A signed release as it stands after the client's signature. */
async function signedRelease(
  claimId: string,
  over: Partial<typeof payoutReleases.$inferInsert> = {}
) {
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      amountReceivedEur: '30000.00',
      valueDate: day(-10),
      feeEur: '2500.00',
      feeCapped: true,
      lawFirmFeeEur: '178.50',
      atlaesShareEur: '2321.50',
      clientAmountEur: '27500.00',
      invoiceNumber: `RE-${n}`,
      status: 'signed',
      signedAt: new Date(Date.now() - 5 * 86_400_000),
      matchedAt: new Date(),
      route: 'A',
      zeDocumentNumber: `ZE-${n}`,
      zeS3Key: `claims/${claimId}/payout/ze/old.pdf`,
      account: {
        accountHolder: 'Robin Example',
        bank: 'Test Bank',
        country: 'DE',
        currency: 'EUR',
        iban: OLD,
      },
      ...over,
    })
    .returning();
  await PayoutQueueService.onReleased(r.id);
  return r;
}

const lines = (releaseId: string) =>
  db
    .select()
    .from(payoutLines)
    .where(eq(payoutLines.payoutReleaseId, releaseId))
    .orderBy(payoutLines.kind, payoutLines.part);
const clientLine = async (releaseId: string) =>
  (await lines(releaseId)).find((l) => l.kind === 'client')!;
const row = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const hold = (claimId: string, releaseId: string, uncertain = false) =>
  BankChangeService.request(
    claimId,
    releaseId,
    {
      reason: 'Client asked for another account',
      execution: uncertain ? 'uncertain' : 'not_started',
    },
    staff
  );
const pay = (lineId: string) =>
  PayoutQueueService.markLinePaid({
    firmId,
    lineId,
    paidOn: day(0),
    actorId: staff.id,
  });

async function newAccount(userId: string, releaseId: string) {
  await PayoutFlowService.chooseDestination(userId, releaseId, {
    country: 'DE',
    currency: 'EUR',
  });
  const saved = await PayoutFlowService.saveBankDetails(
    userId,
    releaseId,
    'A',
    { accountHolder: 'Robin Example', bank: 'DKB', account: NEW }
  );
  expect(saved.validation.ok).toBe(true);
  if (saved.release.reviewRequired)
    await PayoutFlowService.clearReview(releaseId, staff);
}
async function sign(userId: string, releaseId: string) {
  const preview = await PayoutFlowService.previewZe(userId, releaseId);
  expect(preview.blockers).toEqual([]);
  return PayoutFlowService.sign(userId, releaseId, {
    signatureDataUrl: signaturePng(),
    ip: null,
    version: preview.version!,
  });
}
const lift = async (claimId: string, releaseId: string) => {
  const view = (await BankChangeService.views(claimId))[releaseId];
  return BankChangeService.lift(
    claimId,
    releaseId,
    {
      note: 'Checked the new instruction',
      seen: {
        holdId: view.hold!.id,
        instructionVersion: view.instructionVersion,
      },
    },
    manager
  );
};

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  vi.spyOn(limits, 'dailyTransferLimitEur').mockReturnValue(5_000_000);
  const [firm] = await db
    .insert(lawFirms)
    .values({ name: `Firm ${tag}`, contactEmail: `bc-${tag}@example.com` })
    .returning();
  firmId = firm.id;
  const people = await db
    .insert(users)
    .values(
      ['staff', 'manager'].map((r) => ({
        email: `bc-${r}-${tag}@example.com`,
        emailVerified: true,
        role: 'admin' as const,
      }))
    )
    .returning();
  staff = { id: people[0].id };
  manager = { id: people[1].id };
});
afterAll(async () => {
  vi.restoreAllMocks();
  if (claimIds.length) {
    await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
    await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
  }
  await db.delete(lawFirms).where(eq(lawFirms.id, firmId));
});

describe('bank change after signing', () => {
  it('holds one release at once, replaces its instruction and pays it once', async () => {
    const { userId, claimId } = await client();
    const d = await publishedDecision(claimId, 30_000);
    await db
      .update(payoutDecisions)
      .set({ reviewOutcome: 'confirmed' })
      .where(eq(payoutDecisions.id, d.id));
    const r = await signedRelease(claimId, { decisionId: d.id });
    const other = await signedRelease(claimId, {
      zeDocumentNumber: 'ZE-other',
    });
    const oldLine = await clientLine(r.id);
    const atlaesLine = (await lines(r.id)).find((l) => l.kind === 'atlaes')!;

    // Two requests at once: one hold.
    const both = await Promise.all([hold(claimId, r.id), hold(claimId, r.id)]);
    expect(both.filter((x) => x.created)).toHaveLength(1);
    expect(both[0].holdId).toBe(both[1].holdId);
    await expect(pay(oldLine.id)).rejects.toThrow(/on hold/);
    await expect(pay(atlaesLine.id)).rejects.toThrow(/on hold/);
    await expect(
      PayoutQueueService.splitLine({
        firmId,
        lineId: oldLine.id,
        actorId: staff.id,
      } as any)
    ).rejects.toThrow(/on hold/);
    const queue = await PayoutQueueService.listQueue(firmId);
    const caseOf = (id: string) => queue.cases.find((c) => c.releaseId === id);
    expect(caseOf(r.id)?.onHold).toBe(true);
    expect(caseOf(other.id)?.onHold).toBe(false);
    // The other release of the same case is not touched.
    await pay((await clientLine(other.id)).id);

    // Staff are told in the platform.
    const tasks = () =>
      db
        .select()
        .from(payoutTasks)
        .where(
          and(
            eq(payoutTasks.releaseId, r.id),
            eq(payoutTasks.kind, 'bank_change_hold'),
            eq(payoutTasks.status, 'open')
          )
        );
    expect((await tasks()).map((t) => t.detail)).toEqual([
      expect.stringMatching(/reopen the payout/),
    ]);

    const again = await Promise.all([
      BankChangeService.reopen(claimId, r.id, { note: 'Called back' }, staff),
      BankChangeService.reopen(claimId, r.id, { note: 'Called back' }, staff),
    ]);
    expect(again.filter((x) => x.reopened)).toHaveLength(1);
    const open = await row(r.id);
    expect(open).toMatchObject({
      status: 'open',
      instructionVersion: 2,
      account: null,
      zeS3Key: null,
      signedAt: null,
      invoiceNumber: r.invoiceNumber,
      clientAmountEur: '27500.00',
    });
    expect(open.matchedAt).not.toBeNull();
    const old = await db
      .select()
      .from(payoutInstructions)
      .where(eq(payoutInstructions.releaseId, r.id));
    expect(old).toHaveLength(1);
    expect(old[0]).toMatchObject({ version: 1, zeS3Key: r.zeS3Key });
    expect(old[0].account?.iban).toBe(OLD);
    // The old line is gone; a tab still showing it gets the German block.
    expect((await lines(r.id)).map((l) => l.kind)).toEqual(['atlaes']);
    await expect(pay(oldLine.id)).rejects.toThrow(
      /^This transfer has changed since you opened the page\./
    );
    await expect(
      PayoutQueueService.getDownload({
        firmId,
        claimId,
        releaseId: r.id,
        kind: 'ze',
        actorId: staff.id,
      } as any)
    ).resolves.toBeNull();
    expect(await tasks()).toEqual([]);
    // Fees already charged on it still count, and it cannot be cancelled.
    expect(priorFeesOf([open])?.percentageFee).toBe(2500);
    await expect(
      PayoutFlowService.cancelRelease(r.id, { reason: 'typo' }, staff)
    ).rejects.toMatchObject({ status: 409 });

    await newAccount(userId, r.id);
    await sign(userId, r.id);

    // Neither the review nor the signature lifts the hold.
    expect((await row(r.id)).heldAt).not.toBeNull();
    expect((await lines(r.id)).map((l) => l.kind)).toEqual(['atlaes']);
    await PayoutQueueService.listQueue(firmId);
    expect((await lines(r.id)).map((l) => l.kind)).toEqual(['atlaes']);
    expect((await tasks()).map((t) => t.detail)).toEqual([
      expect.stringMatching(/lifts the hold/),
    ]);

    // Not for a version nobody looked at.
    const view = (await BankChangeService.views(claimId))[r.id];
    await expect(
      BankChangeService.lift(
        claimId,
        r.id,
        {
          note: 'Looks fine',
          seen: { holdId: view.hold!.id, instructionVersion: 1 },
        },
        manager
      )
    ).rejects.toMatchObject({ code: 'instruction_changed' });
    const lifted = await Promise.all([
      lift(claimId, r.id),
      BankChangeService.lift(
        claimId,
        r.id,
        {
          note: 'Checked',
          seen: { holdId: view.hold!.id, instructionVersion: 2 },
        },
        manager
      ),
    ]);
    expect(lifted.filter((x) => x.lifted)).toHaveLength(1);
    const after = await lines(r.id);
    expect(after.map((l) => l.kind)).toEqual(['atlaes', 'client']);
    expect(after.find((l) => l.kind === 'client')).toMatchObject({
      account: expect.stringMatching(/^DE02 1203/),
      amount: '27500.00',
      status: 'open',
    });
    // Each release keeps the account the client signed for it.
    expect((await clientLine(other.id)).account).toBe(OLD);
    await pay((await clientLine(r.id)).id);
    await pay((await clientLine(r.id)).id);
    await PayoutQueueService.onReleased(r.id);
    expect(await lines(r.id)).toHaveLength(2);
  });

  it('a payment and a hold at the same moment: sent or stopped, never both', async () => {
    for (let i = 0; i < 6; i++) {
      const { claimId } = await client();
      const r = await signedRelease(claimId);
      const line = await clientLine(r.id);
      const [paid, held] = await Promise.allSettled([
        pay(line.id),
        hold(claimId, r.id),
      ]);
      const now = await clientLine(r.id);
      if (paid.status === 'fulfilled') {
        expect(now.status).toBe('paid');
        // Placed before: the payment would have been refused.
        expect(held.status).toBe('rejected');
      } else {
        expect(now.status).toBe('open');
        expect(held.status).toBe('fulfilled');
      }
    }
  });

  it('part sent: the rest stays stopped and nobody reissues the payout', async () => {
    const { claimId } = await client();
    const r = await signedRelease(claimId);
    const line = await clientLine(r.id);
    await db
      .update(payoutLines)
      .set({ parts: 2, amount: '6000.00' })
      .where(eq(payoutLines.id, line.id));
    const { id: _id, ...copy } = line;
    await db
      .insert(payoutLines)
      .values({ ...copy, part: 2, parts: 2, amount: '21500.00' });
    await pay(line.id);
    await hold(claimId, r.id);
    const view = (await BankChangeService.views(claimId))[r.id];
    expect(view).toMatchObject({
      stage: 'part_sent',
      sentEur: 6000,
      outstandingEur: 21_500,
    });
    await expect(
      BankChangeService.reopen(claimId, r.id, { note: 'Verified' }, staff)
    ).rejects.toMatchObject({ code: 'reopen_not_possible' });
    const rest = (await lines(r.id)).find((l) => l.part === 2)!;
    await expect(pay(rest.id)).rejects.toThrow(/on hold/);
  });

  it('uncertain: a manager records what was sent before anything else', async () => {
    const { claimId } = await client();
    const r = await signedRelease(claimId);
    const line = await clientLine(r.id);
    await hold(claimId, r.id, true);
    for (const attempt of [
      BankChangeService.reopen(claimId, r.id, { note: 'Verified' }, staff),
      lift(claimId, r.id),
    ])
      await expect(attempt).rejects.toThrow(/not clear whether/);
    const input = {
      note: 'The firm confirmed the transfer',
      sent: [{ lineId: line.id, paidOn: day(-1) }],
    };
    await BankChangeService.reconcile(claimId, r.id, input, manager);
    await BankChangeService.reconcile(claimId, r.id, input, manager);
    expect(await clientLine(r.id)).toMatchObject({
      status: 'paid',
      paidOn: day(-1),
    });
    expect((await row(r.id)).heldAt).not.toBeNull();
    await expect(
      BankChangeService.reopen(claimId, r.id, { note: 'Verified' }, staff)
    ).rejects.toMatchObject({ code: 'reopen_not_possible' });
  });

  it('SummitFX: a held payout is not on the transfer list and cannot be dispatched', async () => {
    const { claimId } = await client();
    const r = await signedRelease(claimId, {
      route: 'B',
      clientAmountEur: '10000.17',
      account: {
        accountHolder: 'Robin Example',
        bank: 'Sample Bank',
        country: 'IN',
        currency: 'INR',
        accountNumber: '000123456789',
      },
    });
    const listed = async () =>
      (await pendingTransferMateRows()).some((x) =>
        x.some((cell) => String(cell).includes('10000.17'))
      );
    expect(await listed()).toBe(true);
    await pay((await clientLine(r.id)).id);
    await hold(claimId, r.id);
    expect(await listed()).toBe(false);
    const onward = {
      amount: 900_000,
      currency: 'INR',
      transferDate: day(0),
    };
    await expect(
      PayoutEscrowService.recordOnwardTransfer(claimId, r.id, onward, staff)
    ).rejects.toMatchObject({ code: 'payout_hold' });
    const view = (await BankChangeService.views(claimId))[r.id];
    expect(view.stage).toBe('funded');
    expect(view.blocked.reopen).toMatch(/payment partner already has/);
    await BankChangeService.reconcile(
      claimId,
      r.id,
      { note: 'SummitFX had paid already', sent: [], onward },
      manager
    );
    expect((await row(r.id)).onwardTransferDate).toBe(day(0));
  });

  it('an unsigned payout needs no hold; a claim hold stays in force after lifting', async () => {
    const { claimId } = await client();
    const r = await signedRelease(claimId);
    await db
      .update(payoutReleases)
      .set({ status: 'open' })
      .where(eq(payoutReleases.id, r.id));
    await expect(hold(claimId, r.id)).rejects.toThrow(/not signed yet/);
    await db
      .update(payoutReleases)
      .set({ status: 'signed' })
      .where(eq(payoutReleases.id, r.id));
    await hold(claimId, r.id);
    await PayoutEscrowService.setPayoutHold(claimId, 'Other question', staff);
    expect(await lift(claimId, r.id)).toEqual({
      lifted: true,
      remaining: ['payout_hold'],
    });
    await expect(pay((await clientLine(r.id)).id)).rejects.toThrow(/on hold/);
    const holds = await db
      .select()
      .from(payoutReleaseHolds)
      .where(eq(payoutReleaseHolds.releaseId, r.id));
    expect(holds[0].liftedBy).toBe(manager.id);
  });
});
