/**
 * A claim that ended while its payout is matched, seen from the client's
 * side: nothing to review, to authorise or to be reminded of until a
 * manager decides "Invite anyway".
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { users } from '../../drizzle/schema/shared';
import { claimsTable, contractWithdrawals } from '../../drizzle/schema/claims';
import { payoutDecisions, payoutReleases } from '../../drizzle/schema/payout';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { publishedDecision, signaturePng } from '../../test/payout';
import { ClientUpdatesService } from '../client-updates';
import { ContractWithdrawalService } from '../contract-withdrawal';
import { clearPayoutAccountCache } from '../payout-accounts';
import { PayoutEmailService } from '../payout-emails';
import { PayoutEscrowService } from './escrow';
import { PayoutFlowService } from '.';

const tag = Math.random().toString(36).slice(2, 8);
const claimIds: string[] = [];
const actor = { id: '' };
const before = process.env.ATLAES_IBAN;
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);

/** Matched and ready to sign; the decision is not reviewed yet. */
async function matched() {
  const [u] = await db
    .insert(users)
    .values({
      email: `ended-${claimIds.length}-${tag}@example.com`,
      emailVerified: true,
    })
    .returning();
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: u.id,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Joseph',
      lastName: 'Example',
      nationality: 'Nigeria',
      currentCountry: 'Nigeria',
      accountHolderName: 'Joseph Example',
      lawFirmRef: '06153-26',
    })
    .returning();
  claimIds.push(c.id);
  const decision = await publishedDecision(c.id, 4000);
  const { id: releaseId } = await PayoutFlowService.onFundsRecorded(c.id, {
    amountEur: 4000,
    valueDate: '2026-12-02',
  });
  await PayoutFlowService.setInvoiceNumber(releaseId, 'RE-ENDED');
  await PayoutFlowService.chooseDestination(u.id, releaseId, {
    country: 'DE',
    currency: 'EUR',
  });
  await PayoutFlowService.saveBankDetails(u.id, releaseId, 'A', {
    accountHolder: 'Joseph Example',
    bank: 'Commerzbank',
    account: 'DE89370400440532013000',
  });
  await PayoutFlowService.clearReview(releaseId, actor);
  await db
    .update(payoutDecisions)
    .set({ clientReviewBy: inDays(14).toISOString().slice(0, 10) })
    .where(eq(payoutDecisions.id, decision.id));
  return { userId: u.id, claimId: c.id, decisionId: decision.id, releaseId };
}
type Case = Awaited<ReturnType<typeof matched>>;

const reject = (c: Case) =>
  db
    .update(claimsTable)
    .set({ status: 'rejected' })
    .where(eq(claimsTable.id, c.claimId));
const ENDS: [string, (c: Case) => Promise<unknown>][] = [
  ['rejected', reject],
  [
    'withdrawn',
    (c) =>
      db.insert(contractWithdrawals).values({
        claimId: c.claimId,
        userId: c.userId,
        policyVersion: 'test',
        declarationText: 'test',
      }),
  ],
  [
    'client-stopped',
    async (c) => {
      await reject(c);
      await ClientUpdatesService.onCaseClosed(c.claimId, 'client_stopped');
    },
  ],
];
const kinds = async (c: Case) =>
  (await PayoutFlowService.getClientState(c.userId)).tasks.map((t) => t.kind);
const sign = (c: Case, version: string) =>
  PayoutFlowService.sign(c.userId, c.releaseId, {
    signatureDataUrl: signaturePng(),
    ip: null,
    version,
  });
const lines = (c: Case) =>
  db.select().from(payoutLines).where(eq(payoutLines.claimId, c.claimId));
const inviteAnyway = (c: Case) =>
  PayoutFlowService.inviteAnyway(
    c.releaseId,
    { reason: 'Granted after all' },
    actor
  );
const keys = async (c: Case) =>
  (
    await db
      .select()
      .from(payoutEmailLog)
      .where(eq(payoutEmailLog.claimId, c.claimId))
  ).map((m) => m.eventKey);

beforeAll(async () => {
  process.env.ATLAES_IBAN = 'DE02100100100006820101';
  clearPayoutAccountCache();
  const [a] = await db
    .insert(users)
    .values({ email: `ended-admin-${tag}@example.com`, role: 'admin' })
    .returning();
  actor.id = a.id;
});
afterEach(() => clearPayoutAccountCache());
afterAll(async () => {
  if (before === undefined) delete process.env.ATLAES_IBAN;
  else process.env.ATLAES_IBAN = before;
  clearPayoutAccountCache();
  if (!claimIds.length) return;
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, claimIds));
  await db.delete(claimsTable).where(inArray(claimsTable.id, claimIds));
});

describe('ended claim with a matched payout (db)', () => {
  it.each(ENDS)(
    '%s: the client is asked for nothing and cannot sign',
    async (_name, end) => {
      const c = await matched();
      await PayoutEmailService.run(c.claimId);
      expect(await kinds(c)).toEqual(['review_decision']);
      await PayoutFlowService.confirmDecision(c.userId, c.decisionId);
      expect(await kinds(c)).toEqual(['release_refund']);
      // The document is on the client's screen when the claim ends.
      const { version } = await PayoutFlowService.previewZe(
        c.userId,
        c.releaseId
      );
      expect(version).toBeTruthy();
      await end(c);

      const st = await PayoutFlowService.getClientState(c.userId);
      expect(st.tasks).toEqual([]);
      expect(st.release?.blockers).toEqual(['ended_claim']);
      // Staff read the same: closed until a manager decides.
      const staff = async () =>
        (await PayoutEscrowService.adminView(c.claimId)).decision;
      expect(await staff()).toMatchObject({
        openToClient: false,
        endedUndecided: true,
      });
      await expect(sign(c, version!)).rejects.toMatchObject({
        status: 409,
        code: 'ended_claim',
      });
      const [r] = await db
        .select()
        .from(payoutReleases)
        .where(eq(payoutReleases.id, c.releaseId));
      expect(r.status).toBe('open');
      expect(await lines(c)).toHaveLength(0);

      await inviteAnyway(c);
      expect(await kinds(c)).toEqual(['release_refund']);
      expect(await staff()).toMatchObject({
        openToClient: true,
        endedUndecided: false,
      });
      expect((await sign(c, version!)).release.status).toBe('signed');
      expect((await lines(c)).length).toBeGreaterThan(0);
    }
  );

  it.each(ENDS)(
    '%s before the review: neither the review nor a reminder',
    async (_name, end) => {
      const c = await matched();
      await PayoutEmailService.run(c.claimId);
      expect((await keys(c)).some((k) => k.startsWith('RI:'))).toBe(true);
      await end(c);
      expect(await kinds(c)).toEqual([]);
      for (const day of [7, 11, 13])
        await PayoutEmailService.run(c.claimId, inDays(day));
      const reminders = async () =>
        (await keys(c)).filter((k) => /^E2B?:/.test(k));
      expect(await reminders()).toEqual([]);

      await inviteAnyway(c);
      expect(await kinds(c)).toEqual(['review_decision']);
      await PayoutEmailService.run(c.claimId, inDays(13));
      expect(await reminders()).toContain(`E2B:${c.decisionId}`);
    }
  );

  it.each(ENDS)(
    '%s: the client can neither confirm the decision nor change the account',
    async (_name, end) => {
      const c = await matched();
      const row = async () =>
        (
          await db
            .select()
            .from(payoutReleases)
            .where(eq(payoutReleases.id, c.releaseId))
        )[0];
      const outcome = async () =>
        (await PayoutFlowService.getClientState(c.userId)).decision
          ?.reviewOutcome;
      const writes = {
        confirm: () =>
          PayoutFlowService.confirmDecision(c.userId, c.decisionId),
        destination: () =>
          PayoutFlowService.chooseDestination(c.userId, c.releaseId, {
            country: 'DE',
            currency: 'EUR',
          }),
        bank: () =>
          PayoutFlowService.saveBankDetails(c.userId, c.releaseId, 'A', {
            accountHolder: 'Joseph Example',
            bank: 'DKB',
            account: 'DE02120300000000202051',
          }),
      };
      const saved = await row();
      await end(c);
      for (const [name, write] of Object.entries(writes))
        await expect(write(), name).rejects.toMatchObject({
          status: 409,
          code: 'ended_claim',
        });
      expect(await row()).toEqual(saved);
      // Still readable, and not reviewed.
      expect(await outcome()).toBeNull();

      await inviteAnyway(c);
      await writes.destination();
      expect((await writes.bank()).validation.ok).toBe(true);
      await writes.confirm();
      expect(await outcome()).toBe('confirmed');
    }
  );

  it('a withdrawal recorded as not effective opens the payout again', async () => {
    const c = await matched();
    await ENDS[1][1](c);
    expect(await kinds(c)).toEqual([]);
    await ContractWithdrawalService.markNotEffective(
      c.claimId,
      actor,
      'Received after the 14 days'
    );
    expect(await kinds(c)).toEqual(['review_decision']);
    expect(await keys(c)).toContain(`E1:${c.releaseId}`);
  });

  it('a file the client sent is not "being checked" once a copy was published', async () => {
    const c = await matched();
    const uploaded = async () =>
      (await PayoutFlowService.getClientState(c.userId)).decisionRequest
        .uploadedAt;
    const upload = (createdAt: Date) =>
      db.insert(payoutDecisions).values({
        claimId: c.claimId,
        receivedAt: '2026-12-01',
        atlaesReceivedAt: '2026-12-01',
        clientReviewBy: '2026-12-20',
        source: 'client_upload',
        createdAt,
      });
    // Before the published one, then a new one after it.
    await upload(inDays(-3));
    expect(await uploaded()).toBeNull();
    await upload(inDays(1));
    expect(await uploaded()).toBeTruthy();
    expect(
      (await PayoutEscrowService.adminView(c.claimId)).releases
    ).toHaveLength(1);
  });
});
