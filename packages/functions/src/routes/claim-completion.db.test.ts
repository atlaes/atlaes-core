/**
 * "Mark completed", the settlement list and the client's date in the draft
 * of an information request, against PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESClient } from '@aws-sdk/client-ses';
import { Hono } from 'hono';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '../utils/db';
import { AuthService } from '../utils/auth';
import { auditLogs, users } from '../drizzle/schema/shared';
import {
  claimsTable,
  claimWorkflowStates,
  contractWithdrawals,
} from '../drizzle/schema/claims';
import { clientUpdateTasks } from '../drizzle/schema/client-updates';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import {
  payoutReleaseHolds,
  payoutReturns,
  payoutTransferReports,
} from '../drizzle/schema/payout-holds';
import {
  oldProcessDecisions,
  oldProcessPayments,
} from '../drizzle/schema/money-corrections';
import { payoutLines } from '../drizzle/schema/payout-queue';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { ClientUpdatesService } from '../services/client-updates';
import { TransferReportService } from '../services/payout-flow/transfer-reports';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { PayoutEscrowService } from '../services/payout-flow/escrow';
import { restKey, syncMissingRest } from '../services/partial-payment';
import { staffTasks } from '../drizzle/schema/staff-tasks';
import admin from './admin';
import payoutAdmin from './payout-admin';
import staffTasksAdmin from './staff-tasks-admin';

const tag = Math.random().toString(36).slice(2, 8);
const app = new Hono();
app.route('/api/admin', admin);
app.route('/api/admin/payout', payoutAdmin);
app.route('/api/admin/staff-tasks', staffTasksAdmin);

type Staff = 'manager' | 'case_manager';
const ids = {} as Record<Staff | 'client', string>;
const tokens = {} as Record<Staff, string>;
const today = todayBerlin();

async function makeClaim(
  over: Partial<typeof claimsTable.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(claimsTable)
    .values({
      userId: ids.client,
      caseType: 'drv_refund',
      handlingRoute: 'law_firm',
      status: 'processing',
      workflowState: 'processing',
      firstName: 'Mei',
      lastName: 'Specimen',
      submittedAt: new Date(),
      ...over,
    })
    .returning();
  return row.id;
}

async function payout(
  claimId: string,
  over: Partial<typeof payoutReleases.$inferInsert> = {},
  line: Partial<typeof payoutLines.$inferInsert> | null = {
    status: 'paid',
    paidOn: today,
  }
): Promise<string> {
  const [r] = await db
    .insert(payoutReleases)
    .values({
      claimId,
      amountReceivedEur: '5000.00',
      valueDate: today,
      feeEur: '500.00',
      lawFirmFeeEur: '100.00',
      atlaesShareEur: '400.00',
      clientAmountEur: '4500.00',
      status: 'signed',
      signedAt: new Date(),
      matchedAt: new Date(),
      route: 'A',
      ...over,
    } as typeof payoutReleases.$inferInsert)
    .returning();
  if (line)
    await db.insert(payoutLines).values({
      claimId,
      payoutReleaseId: r.id,
      kind: 'client',
      route: 'A',
      recipient: 'Specimen',
      amount: '4500.00',
      account: 'TEST',
      transferMethod: 'SEPA',
      reference: 'Test',
      ...line,
    });
  return r.id;
}

async function call(who: Staff, method: string, path: string, body?: object) {
  const res = await app.request(`/api/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const setStatus = (who: Staff, id: string, status = 'completed') =>
  call(who, 'PUT', `/claims/${id}/status`, { status });
const statusOf = async (id: string) =>
  (await db.select().from(claimsTable).where(eq(claimsTable.id, id)))[0].status;

beforeAll(async () => {
  vi.spyOn(SESClient.prototype, 'send').mockImplementation(
    (async () => ({})) as any
  );
  for (const who of ['manager', 'case_manager', 'client'] as const) {
    const role = who === 'client' ? 'user' : 'admin';
    const [u] = await db
      .insert(users)
      .values({
        email: `completion-${who}-${tag}@example.com`,
        emailVerified: true,
        role,
      })
      .returning();
    ids[who] = u.id;
    if (who === 'client') continue;
    await db.insert(staffRoles).values({ userId: u.id, role: who });
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role,
    }).accessToken;
  }
});

afterAll(async () => {
  vi.restoreAllMocks();
  const all = Object.values(ids);
  const mine = (
    await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.userId, ids.client))
  ).map((c) => c.id);
  await db.delete(payoutLines).where(inArray(payoutLines.claimId, mine));
  await db.delete(claimsTable).where(inArray(claimsTable.id, mine));
  await db.delete(auditLogs).where(inArray(auditLogs.userId, all));
  await db.delete(users).where(inArray(users.id, all));
});

describe('"Mark completed" on a GPR claim', () => {
  it('is a manager’s, and leaves the other steps to everybody', async () => {
    const id = await makeClaim({ status: 'submitted' });
    expect((await setStatus('case_manager', id, 'processing')).status).toBe(
      200
    );
    expect(await setStatus('case_manager', id)).toMatchObject({
      status: 403,
      body: { code: 'role_forbidden', capability: 'claims.decide' },
    });
    expect(await statusOf(id)).toBe('processing');
    const done = await setStatus('manager', id);
    expect(done.status).toBe(200);
    expect(done.body.claim.status).toBe('completed');
    // The same again: done, and nothing is written twice.
    const again = await setStatus('manager', id);
    expect(again.status).toBe(200);
    expect(again.body.claim.status).toBe('completed');
    expect(await completions(id)).toEqual({ states: 1, audits: 1 });
  });

  const completions = async (id: string) => {
    const states = await db
      .select()
      .from(claimWorkflowStates)
      .where(eq(claimWorkflowStates.claimId, id));
    const audits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, id));
    return {
      states: states.filter((s) => s.state === 'completed').length,
      audits: audits.filter(
        (a) =>
          a.action === 'claim_status_updated' &&
          (a.details as { newStatus?: string }).newStatus === 'completed'
      ).length,
    };
  };

  it('four requests at once complete it once', async () => {
    const id = await makeClaim();
    const all = await Promise.all(
      [1, 2, 3, 4].map(() => setStatus('manager', id))
    );
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await completions(id)).toEqual({ states: 1, audits: 1 });
  });

  it('never overwrites a claim rejected in the meantime', async () => {
    const id = await makeClaim();
    let waiting!: ReturnType<typeof setStatus>;
    await db.transaction(async (tx: any) => {
      await tx
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(eq(claimsTable.id, id))
        .for('update');
      waiting = setStatus('manager', id);
      // Until the request has read the claim and waits for the lock.
      await vi.waitFor(
        async () => {
          const rows = await tx.execute(
            sql`select 1 from pg_locks where not granted`
          );
          expect(rows.length).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 50 }
      );
      await tx
        .update(claimsTable)
        .set({ status: 'rejected' })
        .where(eq(claimsTable.id, id));
    });
    const res = await waiting;
    expect(res).toMatchObject({ status: 409, body: { code: 'not_open' } });
    expect(res.body.error).toContain('rejected');
    expect(await statusOf(id)).toBe('rejected');
    expect(await completions(id)).toEqual({ states: 0, audits: 0 });
  });

  it('is refused on a withdrawn claim', async () => {
    const id = await makeClaim();
    await db.insert(contractWithdrawals).values({
      claimId: id,
      userId: ids.client,
      policyVersion: 'test',
      declarationText: 'x',
    } as typeof contractWithdrawals.$inferInsert);
    expect(await setStatus('manager', id)).toMatchObject({
      status: 409,
      body: { code: 'not_open' },
    });
    expect(await statusOf(id)).toBe('processing');
  });

  const refused = async (id: string, text: string) => {
    const res = await setStatus('manager', id);
    expect(res).toMatchObject({ status: 409, body: { code: 'payout_open' } });
    expect(res.body.error).toContain(text);
    expect(await statusOf(id)).toBe('processing');
  };

  it('is refused while a payout is not paid', async () => {
    const unsigned = await makeClaim();
    await payout(unsigned, { status: 'open', signedAt: null }, null);
    await refused(unsigned, 'not fully paid');
    const signed = await makeClaim();
    await payout(signed, {}, { status: 'open' });
    await refused(signed, 'not fully paid');
    // Another payout that is done does not help.
    const second = await makeClaim();
    await payout(second);
    await payout(second, {}, { status: 'open' });
    await refused(second, 'not fully paid');
    // SummitFX has the money, the client does not.
    const fx = await makeClaim();
    await payout(fx, { route: 'B' });
    await refused(fx, 'not fully paid');
  });

  it('is refused while one is held, returned or did not arrive', async () => {
    const caseHold = await makeClaim({ payoutHoldAt: new Date() });
    await refused(caseHold, 'on hold');
    const held = await makeClaim();
    const heldRelease = await payout(held);
    await db.insert(payoutReleaseHolds).values({
      claimId: held,
      releaseId: heldRelease,
      kind: 'bank_change',
      reason: 'x',
    });
    await refused(held, 'on hold');
    const back = await makeClaim();
    await db.insert(payoutReturns).values({
      claimId: back,
      releaseId: await payout(back),
      leg: 'line',
      instructionVersion: 1,
      sentEur: '4500.00',
      source: 'staff',
      reason: 'x',
    });
    await refused(back, 'came back');
    const missing = await makeClaim();
    await payout(missing, { receiptStatus: 'not_received' });
    await refused(missing, 'did not arrive');
  });

  it('is refused until a manager has answered a report of the firm', async () => {
    const id = await makeClaim();
    // The new transfer is out, so the report placed no hold.
    const releaseId = await payout(id);
    const lineId = crypto.randomUUID();
    await db.insert(payoutTransferReports).values({
      claimId: id,
      releaseId,
      lineId,
      replaced: true,
      kind: 'client',
      part: 1,
      parts: 1,
      amount: '4500.00',
      paidOn: today,
    });
    await refused(id, 'the law firm reported a transfer');
    await TransferReportService.close(
      [lineId],
      { outcome: 'not_sent', note: 'Asked the firm' },
      ids.manager
    );
    expect((await setStatus('manager', id)).status).toBe(200);
  });

  const decide = (
    claimId: string,
    over: Partial<typeof payoutDecisions.$inferInsert> = {}
  ): Promise<string> =>
    db
      .insert(payoutDecisions)
      .values({
        claimId,
        receivedAt: today,
        decisionDate: today,
        clientReviewBy: today,
        refundAmountEur: '5000.00',
        publishedAt: new Date(),
        ...over,
      } as typeof payoutDecisions.$inferInsert)
      .returning()
      .then(([d]: { id: string }[]) => d.id);

  it('is refused with a published decision and no completed payout', async () => {
    const missing = await makeClaim();
    await decide(missing);
    await refused(missing, 'no payout is completed');
    // One taken back is no payout; an amount nobody entered is not nothing.
    const cancelled = await makeClaim();
    await decide(cancelled, { refundAmountEur: null });
    await payout(cancelled, { status: 'cancelled' }, null);
    await refused(cancelled, 'no payout is completed');
    await payout(cancelled);
    expect((await setStatus('manager', cancelled)).status).toBe(200);
  });

  it('goes through where no payout can come', async () => {
    const draft = await makeClaim();
    await decide(draft, { publishedAt: null });
    const nothing = await makeClaim();
    await decide(nothing, { refundAmountEur: '0.00' });
    // The DRV pays the client directly.
    const direct = await makeClaim({ handlingRoute: 'direct' });
    await decide(direct);
    for (const id of [draft, nothing, direct])
      expect((await setStatus('manager', id)).status).toBe(200);
  });

  it('goes through when a manager decided that it was paid outside', async () => {
    const id = await makeClaim();
    await decide(id);
    const [entry] = await db
      .insert(oldProcessPayments)
      .values({
        firstName: 'Mei',
        lastName: 'Specimen',
        source: 'manual',
        dedupeHash: crypto.randomUUID(),
      } as typeof oldProcessPayments.$inferInsert)
      .returning();
    try {
      const say = (decision: 'same' | 'separate') =>
        db.insert(oldProcessDecisions).values({
          entryId: entry.id,
          claimId: id,
          decision,
          reason: 'Checked',
          decidedBy: ids.manager,
        });
      await refused(id, 'no payout is completed');
      await say('same');
      // The last decision counts.
      await say('separate');
      await refused(id, 'no payout is completed');
      await say('same');
      expect((await setStatus('manager', id)).status).toBe(200);
    } finally {
      await db
        .delete(oldProcessPayments)
        .where(eq(oldProcessPayments.id, entry.id));
    }
  });

  const correct = (who: Staff, id: string, decisionId: string, body: object) =>
    app.request(`/api/admin/payout/claims/${id}/decision/${decisionId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${tokens[who]}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const completed = async (id: string) =>
    expect((await setStatus('manager', id)).status).toBe(200);

  it('a later decision over nothing does not cancel an unpaid award', async () => {
    const id = await makeClaim();
    const first = await decide(id, { decisionDate: addDaysIso(today, -9) });
    await decide(id, { refundAmountEur: '0.00' });
    await refused(id, 'EUR 5000.00 of the refund decision of');
    await refused(id, 'corrects its amount to 0.00');
    // Staff see it on the case, beside the latest one.
    const view = await PayoutEscrowService.adminView(id);
    expect(view.openAwards).toEqual([
      expect.objectContaining({ decisionId: first, missingEur: 5000 }),
    ]);
    // The record says now that the first one no longer counts.
    const mails = vi.mocked(SESClient.prototype.send).mock.calls.length;
    expect(
      (await correct('manager', id, first, { refundAmountEur: 0 })).status
    ).toBe(200);
    expect(vi.mocked(SESClient.prototype.send).mock.calls.length).toBe(mails);
    await completed(id);
  });

  it('is refused while a further award is unpaid', async () => {
    const id = await makeClaim();
    await payout(id, {
      decisionId: await decide(id, { decisionDate: addDaysIso(today, -9) }),
    });
    const further = await decide(id, { refundAmountEur: '900.00' });
    await refused(id, 'EUR 900.00');
    await refused(id, 'additional amount or the revised total');
    expect(
      (
        await correct('manager', id, further, {
          refundAmountEur: 900,
          awardBasis: 'additional',
          priorAwardEur: 5000,
        })
      ).status
    ).toBe(200);
    await refused(id, 'EUR 900.00');
    await payout(id, { decisionId: further, amountReceivedEur: '900.00' });
    await completed(id);
    // A further award that pays nothing after all.
    const other = await makeClaim();
    await payout(other, {
      decisionId: await decide(other, { decisionDate: addDaysIso(today, -9) }),
    });
    const none = await decide(other, {
      refundAmountEur: '900.00',
      awardBasis: 'additional',
      priorAwardEur: '5000.00',
    });
    await refused(other, 'EUR 900.00');
    expect(
      (
        await correct('manager', other, none, {
          refundAmountEur: 0,
          awardBasis: null,
          priorAwardEur: null,
        })
      ).status
    ).toBe(200);
    await completed(other);
  });

  it('two equal decisions are one letter only when a manager says so', async () => {
    const id = await makeClaim();
    await payout(id, { decisionId: await decide(id) });
    const second = await decide(id);
    await refused(id, 'EUR 5000.00');
    await refused(id, 'additional amount or the revised total');
    await refused(id, 'the same letter recorded twice');
    const zero = { refundAmountEur: 0, awardBasis: null, priorAwardEur: null };
    for (const refundAmountEur of [0, 0.004]) {
      const res = await correct('case_manager', id, second, {
        ...zero,
        refundAmountEur,
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'role_forbidden' });
    }
    await refused(id, 'EUR 5000.00');
    expect((await correct('manager', id, second, zero)).status).toBe(200);
    // Nothing is reduced: everybody, as before.
    expect((await correct('case_manager', id, second, zero)).status).toBe(200);
    const view = await PayoutEscrowService.adminView(id);
    expect(view.zeroedAwards).toEqual([
      {
        decisionId: second,
        decisionDate: today,
        formerEur: 5000,
        by: `completion-manager-${tag}@example.com`,
        at: expect.any(String),
      },
    ]);
    // Another award is open: the refusal names the correction too.
    const third = await decide(id, { refundAmountEur: '900.00' });
    await refused(
      id,
      `was set from EUR 5000.00 to 0.00 by completion-manager-${tag}@example.com`
    );
    await payout(id, { decisionId: third, amountReceivedEur: '900.00' });
    await completed(id);
  });

  it('a case manager corrects amounts as before, except to nothing', async () => {
    const id = await makeClaim();
    const open = await decide(id);
    const as = async (refundAmountEur: number, decisionId = open) =>
      (await correct('case_manager', id, decisionId, { refundAmountEur }))
        .status;
    expect(await as(4500)).toBe(200);
    expect(await as(0)).toBe(403);
    await refused(id, 'EUR 4500.00');
    // Not published: no money is awaited yet.
    expect(await as(0, await decide(id, { publishedAt: null }))).toBe(200);
  });

  it('is refused while part of the award is missing', async () => {
    const id = await makeClaim();
    const release = await payout(id, {
      decisionId: await decide(id),
      amountReceivedEur: '2000.00',
    });
    await refused(id, 'EUR 3000.00');
    await refused(id, 'Part of the refund has not arrived');
    await syncMissingRest(db, id, ids.manager, release);
    const key = eq(staffTasks.dedupeKey, restKey(release));
    // Open, or closed by itself: nobody decided.
    await refused(id, 'EUR 3000.00');
    await db.update(staffTasks).set({ status: 'done' }).where(key);
    await refused(id, 'EUR 3000.00');
    await db.update(staffTasks).set({ closedBy: ids.manager }).where(key);
    await completed(id);
    // The rest arrives.
    const two = await makeClaim();
    const decisionId = await decide(two);
    await payout(two, { decisionId, amountReceivedEur: '2000.00' });
    await payout(two, { decisionId, amountReceivedEur: '3000.00' });
    await completed(two);
  });

  const complete = (who: Staff, id: string, confirmedChanges?: string) =>
    call(who, 'PUT', `/claims/${id}/status`, {
      status: 'completed',
      confirmedChanges,
    });
  /** Refused with this list; not a case manager's to confirm; then done. */
  const confirms = async (id: string, changes: object[]) => {
    const shown = await complete('manager', id);
    expect(shown).toMatchObject({
      status: 409,
      body: { code: 'changes_to_confirm', changes },
    });
    const { key } = shown.body;
    expect((await complete('manager', id, 'x')).status).toBe(409);
    expect(await complete('case_manager', id, key)).toMatchObject({
      status: 403,
      body: { code: 'role_forbidden' },
    });
    expect(await statusOf(id)).toBe('processing');
    expect((await complete('manager', id, key)).status).toBe(200);
    const logged = (
      await db.select().from(auditLogs).where(eq(auditLogs.resourceId, id))
    ).filter((l) => l.action === 'claim_completion_changes_confirmed');
    expect(logged).toHaveLength(1);
    expect(logged[0].userId).toBe(ids.manager);
    expect(logged[0].details).toEqual({ changes: shown.body.changes });
  };
  const by = `completion-case_manager-${tag}@example.com`;
  const ok = async (res: Response | Promise<Response>) =>
    expect((await res).status).toBe(200);

  it('a manager confirms an amount a case manager lowered or emptied', async () => {
    for (const [refundAmountEur, to] of [
      [2000, 'EUR 2000.00'],
      [null, 'empty'],
    ] as const) {
      const id = await makeClaim();
      const d = await decide(id);
      await payout(id, { decisionId: d, amountReceivedEur: '2000.00' });
      await ok(correct('case_manager', id, d, { refundAmountEur }));
      await confirms(id, [
        {
          decisionId: d,
          what: 'amount',
          from: 'EUR 5000.00',
          to,
          by,
          at: expect.any(String),
        },
      ]);
    }
  });

  it('a list that changed is confirmed again, a manager’s change never', async () => {
    const id = await makeClaim();
    const d = await decide(id);
    await payout(id, { decisionId: d, amountReceivedEur: '2000.00' });
    await ok(correct('case_manager', id, d, { refundAmountEur: 2000 }));
    const { key } = (await complete('manager', id)).body;
    await ok(correct('case_manager', id, d, { refundAmountEur: 1900 }));
    const again = await complete('manager', id, key);
    expect(again).toMatchObject({
      status: 409,
      body: { code: 'changes_to_confirm' },
    });
    expect(again.body.error).toContain('has changed');
    expect(again.body.changes).toHaveLength(2);
    // Saved by a manager as it was: still to be confirmed.
    await ok(correct('manager', id, d, { refundAmountEur: 1900 }));
    expect((await complete('manager', id)).status).toBe(409);
    await ok(correct('manager', id, d, { refundAmountEur: 2000 }));
    await completed(id);
  });

  it('a value that is back where it was needs no confirmation', async () => {
    const id = await makeClaim();
    const d = await decide(id);
    await payout(id, { decisionId: d });
    for (const body of [
      { refundAmountEur: 4000 },
      { refundAmountEur: 5000 },
      { decisionDate: addDaysIso(today, -3) },
      { decisionDate: today },
      { office: 'Berlin' },
    ])
      await ok(correct('case_manager', id, d, body));
    await completed(id);
    // Changed before it was published.
    const draft = await makeClaim();
    const open = await decide(draft, { publishedAt: null });
    await ok(correct('case_manager', draft, open, { refundAmountEur: 2000 }));
    await db
      .update(payoutDecisions)
      .set({ publishedAt: new Date() })
      .where(eq(payoutDecisions.id, open));
    await payout(draft, { decisionId: open, amountReceivedEur: '2000.00' });
    await completed(draft);
  });

  it('a former value that was not logged has to be confirmed', async () => {
    const id = await makeClaim();
    const d = await decide(id, { publishedAt: new Date(Date.now() - 1000) });
    await payout(id, { decisionId: d });
    await db.insert(auditLogs).values({
      userId: ids.case_manager,
      action: 'payout_decision_corrected',
      resource: 'claim',
      resourceId: id,
      details: { decisionId: d, patch: { refundAmountEur: 5000 } },
    });
    await confirms(id, [
      { what: 'amount', from: 'not recorded', to: 'EUR 5000.00' },
    ]);
  });

  it('a manager confirms the closing of the missing rest', async () => {
    const id = await makeClaim();
    const d = await decide(id);
    const release = await payout(id, {
      decisionId: d,
      amountReceivedEur: '2000.00',
    });
    await refused(id, 'then has to check and confirm');
    await syncMissingRest(db, id, ids.manager, release);
    await db
      .update(staffTasks)
      .set({
        status: 'done',
        closedBy: ids.case_manager,
        closedAt: new Date(),
        closeReason: 'Nothing more',
      })
      .where(eq(staffTasks.dedupeKey, restKey(release)));
    await confirms(id, [
      {
        decisionId: d,
        what: 'rest',
        from: 'EUR 3000.00 missing',
        by,
        note: 'Nothing more',
      },
    ]);
  });

  it('a manager confirms one transfer for two awards', async () => {
    const two = async (amountReceivedEur: string) => {
      const id = await makeClaim();
      const first = await decide(id, { decisionDate: addDaysIso(today, -9) });
      const further = await decide(id, {
        refundAmountEur: '900.00',
        awardBasis: 'additional',
        priorAwardEur: '5000.00',
      });
      await payout(id, {
        decisionId: first,
        amountReceivedEur,
        statementReference: 'REF-1',
      });
      return { id, further };
    };
    const { id, further } = await two('5900.00');
    await confirms(id, [
      {
        decisionId: further,
        what: 'carried',
        from: 'EUR 900.00 without a payout of its own',
        to: `payout of ${today} (REF-1) is EUR 900.00 above its award`,
        by: null,
      },
    ]);
    // Less than awarded in all: money is missing, whatever is confirmed.
    const short = await two('5899.99');
    await refused(short.id, 'EUR 900.00');
    expect(await complete('manager', short.id, 'x')).toMatchObject({
      status: 409,
      body: { code: 'payout_open' },
    });
  });

  it('a manager confirms an amount first entered after publication', async () => {
    const id = await makeClaim();
    const d = await decide(id, { refundAmountEur: null });
    await payout(id, { decisionId: d, amountReceivedEur: '2000.00' });
    await ok(correct('case_manager', id, d, { refundAmountEur: 2000 }));
    await confirms(id, [
      { decisionId: d, what: 'amount', from: 'empty', to: 'EUR 2000.00', by },
    ]);
  });

  it('a closed rest covers no more than was missing then', async () => {
    const closedFor1 = async () => {
      const id = await makeClaim();
      const d = await decide(id);
      const release = await payout(id, {
        decisionId: d,
        amountReceivedEur: '4999.00',
      });
      await syncMissingRest(db, id, ids.manager, release);
      const [task] = await db
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, restKey(release)));
      const act = (action: string, reason: string) =>
        call('manager', 'POST', `/staff-tasks/${task.id}/${action}`, {
          reason,
          note: reason,
        });
      // Nobody writes another rest into it.
      const edited = await call(
        'manager',
        'POST',
        `/staff-tasks/${task.id}/edit`,
        {
          title: task.title,
          detail: 'Still due: EUR 9999.00.',
        }
      );
      expect(edited.status).toBe(409);
      expect((await act('close', 'Nothing more')).status).toBe(200);
      return { id, d, act };
    };
    const { id, d, act } = await closedFor1();
    await ok(correct('case_manager', id, d, { refundAmountEur: 9000 }));
    await refused(id, 'EUR 4000.00');
    // Settled anew: reopened, it names the rest of today.
    expect((await act('reopen', 'The award was raised')).status).toBe(200);
    await refused(id, 'EUR 4001.00');
    expect((await act('close', 'Nothing more')).status).toBe(200);
    await completed(id);

    const same = await closedFor1();
    await completed(same.id);
    const lower = await closedFor1();
    await ok(
      correct('manager', lower.id, lower.d, { refundAmountEur: 4999.5 })
    );
    await completed(lower.id);
  });

  it('a lowered first award pays a further one only when confirmed', async () => {
    const id = await makeClaim();
    const first = await decide(id, { decisionDate: addDaysIso(today, -9) });
    await payout(id, { decisionId: first });
    const further = await decide(id, {
      refundAmountEur: '900.00',
      awardBasis: 'additional',
      priorAwardEur: '5000.00',
    });
    await ok(correct('case_manager', id, first, { refundAmountEur: 4100 }));
    await confirms(id, [
      { decisionId: further, what: 'carried' },
      { decisionId: first, from: 'EUR 5000.00', to: 'EUR 4100.00' },
    ]);
  });

  it('a manager confirms a changed date and “awarded before”', async () => {
    const id = await makeClaim();
    const first = await decide(id, { decisionDate: addDaysIso(today, -9) });
    await payout(id, { decisionId: first });
    const total = await decide(id, {
      decisionDate: addDaysIso(today, -5),
      refundAmountEur: '5900.00',
      awardBasis: 'cumulative',
      priorAwardEur: '5000.00',
      awardApprovedBy: ids.manager,
    });
    await payout(id, { decisionId: total, amountReceivedEur: '900.00' });
    const late = await decide(id, { refundAmountEur: '700.00' });
    await refused(id, 'EUR 700.00');
    const decisionDate = addDaysIso(today, -7);
    await ok(correct('case_manager', id, late, { decisionDate }));
    await confirms(id, [
      { decisionId: late, what: 'date', from: today, to: decisionDate, by },
    ]);

    const other = await makeClaim();
    const one = await decide(other, { decisionDate: addDaysIso(today, -9) });
    await payout(other, { decisionId: one });
    const more = await decide(other, { refundAmountEur: '5900.00' });
    await ok(
      correct('case_manager', other, more, {
        awardBasis: 'cumulative',
        priorAwardEur: 5899,
      })
    );
    await payout(other, { decisionId: more, amountReceivedEur: '1.00' });
    await confirms(other, [
      {
        decisionId: more,
        what: 'award',
        from: 'not a further award',
        to: 'revised total, EUR 5899.00 awarded before',
      },
    ]);
  });

  it('a refund of the old process pays one award, not a later one', async () => {
    const id = await makeClaim();
    await decide(id, { decisionDate: addDaysIso(today, -9) });
    const made: string[] = [];
    const paidOutside = async (amount: string | null) => {
      const [entry] = await db
        .insert(oldProcessPayments)
        .values({
          firstName: 'Mei',
          lastName: 'Specimen',
          amount,
          source: 'manual',
          dedupeHash: crypto.randomUUID(),
        } as typeof oldProcessPayments.$inferInsert)
        .returning();
      made.push(entry.id);
      await db.insert(oldProcessDecisions).values({
        entryId: entry.id,
        claimId: id,
        decision: 'same',
        reason: 'Checked',
        decidedBy: ids.manager,
      });
    };
    try {
      await paidOutside(null);
      await decide(id, {
        refundAmountEur: '900.00',
        awardBasis: 'additional',
        priorAwardEur: '5000.00',
      });
      await refused(id, 'EUR 900.00');
      await paidOutside('900.00');
      await completed(id);
    } finally {
      await db
        .delete(oldProcessPayments)
        .where(inArray(oldProcessPayments.id, made));
    }
  });

  it('goes through once paid; a cancelled payout does not count', async () => {
    const id = await makeClaim();
    await payout(id);
    await payout(id, { status: 'cancelled' }, null);
    expect((await setStatus('manager', id)).status).toBe(200);
    const fx = await makeClaim();
    await payout(fx, { route: 'B', onwardTransferDate: today });
    expect((await setStatus('manager', fx)).status).toBe(200);
  });
});

it('CompanyPension claims are completed as before', async () => {
  const id = await makeClaim({ caseType: 'bav_cashout' });
  await payout(id, {}, { status: 'open' });
  expect((await setStatus('case_manager', id)).status).toBe(200);
});

it('the settlement list is for those who see the finances', async () => {
  const path = '/bav/settlement-list';
  expect(await call('case_manager', 'GET', path)).toMatchObject({
    status: 403,
    body: { capability: 'finance.view' },
  });
  expect((await call('manager', 'GET', path)).status).toBe(200);
});

it('a request without a client date never names the letter’s date', async () => {
  const letterDate = addDaysIso(today, 20);
  const draft = async (over: object) => {
    const claimId = await makeClaim({
      lawFirmSubmittedAt: new Date(`${addDaysIso(today, -40)}T12:00:00Z`),
    });
    const { taskId } = await ClientUpdatesService.logContact(
      claimId,
      {
        contactDate: today,
        channel: 'written',
        type: 'info_request',
        outcome: 'Letter',
        updateWarranted: true,
        infoRequestSource: 'customer',
        customerAction: 'Payslip',
        details: { date: letterDate },
        ...over,
      } as never,
      { id: ids.manager, email: `completion-manager-${tag}@example.com` }
    );
    const [task] = await db
      .select()
      .from(clientUpdateTasks)
      .where(eq(clientUpdateTasks.id, taskId!));
    return task;
  };
  const without = await draft({});
  expect(without.variables?.customerActionDate ?? null).toBeNull();
  expect(without.draftBody).toContain('[customer action date]');
  const given = await draft({ customerActionDue: addDaysIso(today, 10) });
  expect(given.draftBody).not.toContain('[customer action date]');
});
