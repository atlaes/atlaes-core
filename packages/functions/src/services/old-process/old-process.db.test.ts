/**
 * Refunds the old process paid, against PostgreSQL: no booking and no
 * payout of such a case until a manager decided, and never both.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import {
  assignmentCorrections,
  oldProcessDecisions,
  oldProcessPayments,
} from '../../drizzle/schema/money-corrections';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { listStatements } from '../statement-import/overview';
import { moneyWorld, type MoneyCase } from '../../test/money';
import { PayoutFlowService } from '../payout-flow';
import { readOnly } from '../privacy/retention';
import { loadCandidates } from '../privacy/retention-candidates';
import { isStoppedByAssignment } from '../payout-flow/readiness';
import { OutsideHandoffService } from '../outside-handoffs';
import { PayoutQueueService } from '../payout-queue';
import { WrongAssignmentService } from '../payout-flow/wrong-assignment';
import { PayoutEscrowService } from '../payout-flow/escrow';
import { ReturnedPaymentService } from '../payout-flow/returned-payments';
import { FundsService } from '../payout-queue/funds';
import { StatementImportService } from '../statement-import';
import { todayBerlin } from '../payout-flow/deadlines';
import { OldProcessService } from '.';
import { OLD_PROCESS_COLUMNS } from './match';

const w = moneyWorld();
beforeAll(async () => {
  vi.spyOn(s3, 'uploadFile').mockResolvedValue(undefined as never);
  await w.start();
});
afterAll(async () => {
  await db
    .delete(oldProcessPayments)
    .where(like(oldProcessPayments.reference, `${w.tag}%`));
  await w.stop();
});

const OLD = '/admin/funds/old-process';
let n = 0;
const entryOf = (c: MoneyCase, over: object = {}) => ({
  firstName: 'Someone',
  lastName: 'Else',
  vsnr: c.vsnr,
  amount: 2000,
  receivedOn: '2026-10-05',
  reference: `${w.tag} ${++n}`,
  ...over,
});
const enter = async (c: MoneyCase, over: object = {}) => {
  const res = await w.call('case_manager', 'POST', OLD, entryOf(c, over));
  expect(res.status).toBe(200);
  const [row] = await db
    .select()
    .from(oldProcessPayments)
    .where(eq(oldProcessPayments.reference, `${w.tag} ${n}`));
  return { ...res.body, id: row.id } as { id: string; stopped: number };
};
const decide = (
  id: string,
  c: MoneyCase,
  body: object,
  who: 'manager' | 'case_manager' = 'manager'
) =>
  w.call(who, 'POST', `${OLD}/${id}/decide`, {
    claimId: c.id,
    reason: 'Compared with the old bank list',
    ...body,
  });
const text = (c: MoneyCase) => `AZ ${c.az} ${c.name} Erstattung`;
/** Credits of a confirmed statement, compared with the cases. */
const arrive = async (rows: [string, number][]) => {
  const made = await w.credits(rows);
  await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
  return made;
};
const live = async (claimId: string) =>
  (await w.releases(claimId)).filter((r) => r.status !== 'cancelled');
const release = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
/** The returned payment checked in full and authorised (lane U3). */
const settleReturn = async (
  c: MoneyCase,
  releaseId: string,
  location: 'law_firm' | 'summitfx' = 'law_firm'
) => {
  const view = async () =>
    (await ReturnedPaymentService.views(c.id))[releaseId];
  const { open } = await view();
  await ReturnedPaymentService.check(
    c.id,
    releaseId,
    {
      location,
      returnedAmount: location === 'law_firm' ? open!.sentEur : 250_000,
      returnedCurrency: location === 'law_firm' ? 'EUR' : 'INR',
      returnedOn: todayBerlin(),
      evidence: 'Statement of the law firm',
      atlaesError: false,
    },
    w.actor()
  );
  const now = await view();
  await ReturnedPaymentService.authorise(
    c.id,
    releaseId,
    {
      note: 'Checked',
      bankDetailsChecked: true,
      seen: {
        returnId: now.open!.id,
        instructionVersion: now.instructionVersion,
        retryEur: now.proposedEur!,
      },
    },
    w.actor()
  );
};
const caseIn = async (id: string, c: MoneyCase) =>
  (await OldProcessService.list())
    .find((e) => e.id === id)!
    .cases.find((x) => x.claimId === c.id);

describe('before the credit', () => {
  it('no way to book it until a manager says it is another payment', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2100);
    const { id, stopped } = await enter(c);
    expect(stopped).toBe(0);
    const { lines } = await arrive([[text(c), 2100]]);
    const waiting = await w.line(lines[0]);
    expect(waiting).toMatchObject({ status: 'unmatched', claimId: null });
    expect(JSON.stringify(waiting.matchEvidence)).toContain('old process');
    await expect(w.assign(lines[0], c.id)).rejects.toMatchObject({
      code: 'old_process_open',
    });
    await expect(
      FundsService.recordFundsReceived({
        claimId: c.id,
        amountEur: 2100,
        valueDate: todayBerlin(),
        actorId: w.ids.manager,
      })
    ).rejects.toMatchObject({ code: 'old_process_open' });
    expect(await w.releases(c.id)).toHaveLength(0);

    expect(
      (await decide(id, c, { decision: 'separate' }, 'case_manager')).status
    ).toBe(403);
    expect(
      (await decide(id, c, { decision: 'separate', reason: '' })).status
    ).toBe(400);
    expect((await decide(id, c, { decision: 'separate' })).status).toBe(200);
    // The waiting credit is checked again and booked, once.
    expect((await w.line(lines[0])).status).toBe('matched');
    expect(await live(c.id)).toHaveLength(1);
    expect((await live(c.id))[0].assignmentStoppedAt).toBeNull();
    expect(await caseIn(id, c)).toMatchObject({
      waiting: false,
      decision: { decision: 'separate', by: expect.any(String) },
    });
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          eq(auditLogs.action, 'old_process_decided')
        )
      );
    expect(log).toMatchObject({
      userId: w.ids.manager,
      details: { decision: 'separate', foundBy: 'vsnr' },
    });
  });

  it('the same money: also the credit that comes later is not booked', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2101);
    const { id } = await enter(c);
    expect((await decide(id, c, { decision: 'same' })).status).toBe(200);
    const { lines } = await arrive([[text(c), 2101]]);
    expect((await w.line(lines[0])).status).toBe('unmatched');
    await expect(w.assign(lines[0], c.id)).rejects.toThrow(
      /mark the credit as handled outside/
    );
    expect(await caseIn(id, c)).toMatchObject({ waiting: true });
  });
});

describe('a payout that is under way', () => {
  it('stops, and goes on when it is another payment', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2201);
    const { lines } = await arrive([[text(c), 2201]]);
    expect((await w.line(lines[0])).status).toBe('matched');
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const { id, stopped } = await enter(c);
    expect(stopped).toBe(1);
    expect(await release(r.id)).toMatchObject({
      assignmentStopKind: 'old_process',
      heldAt: expect.any(Date),
    });
    expect(
      (await PayoutFlowService.getClientState(c.userId)).release
    ).toBeNull();
    // Not by the way for wrong assignments either.
    await expect(
      WrongAssignmentService.resume(c.id, r.id, { reason: 'fine' }, w.actor())
    ).rejects.toMatchObject({ code: 'old_process_open' });
    expect((await decide(id, c, { decision: 'separate' })).status).toBe(200);
    expect(await release(r.id)).toMatchObject({
      assignmentStoppedAt: null,
      heldAt: null,
      status: 'signed',
    });
  });

  it('is taken back when it is the same money, and stays outside', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2202);
    const { lines } = await arrive([[text(c), 2202]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const { id } = await enter(c);
    expect((await decide(id, c, { decision: 'same' })).body.code).toBe(
      'choose_payout'
    );
    const same = (over: object = {}) =>
      decide(id, c, { decision: 'same', releaseId: r.id, ...over });
    expect((await same()).body.code).toBe('confirm_nothing_sent');
    expect((await release(r.id)).assignmentStoppedAt).not.toBeNull();
    const both = await Promise.all([
      same({ nothingSent: true }),
      same({ nothingSent: true }),
    ]);
    expect(both.map((x) => x.status)).toContain(200);
    expect(await live(c.id)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, r.id))
    ).toHaveLength(0);
    expect((await w.line(lines[0])).status).toBe('outside');
    // Neither the next file nor a second check brings it back.
    await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
    const again = await arrive([[text(c), 2202]]);
    expect((await w.line(again.lines[0])).status).not.toBe('matched');
    expect(await live(c.id)).toHaveLength(0);
  });

  it('that was sent already is shown, and cannot be the money taken back', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2203);
    await arrive([[text(c), 2203]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    await db
      .update(payoutLines)
      .set({ status: 'paid', paidAt: new Date() } as never)
      .where(eq(payoutLines.payoutReleaseId, r.id));
    const { id, stopped } = await enter(c);
    expect(stopped).toBe(0);
    expect(await caseIn(id, c)).toMatchObject({
      waiting: true,
      payouts: [{ releaseId: r.id, sent: true, stopped: false }],
    });
    expect(
      (
        await decide(id, c, {
          decision: 'same',
          releaseId: r.id,
          nothingSent: true,
        })
      ).body.code
    ).toBe('execution_begun');
    expect((await release(r.id)).status).toBe('signed');
  });

  it('an entry and a booking at the same moment: never both unnoticed', async () => {
    for (let i = 0; i < 4; i++) {
      const c = await w.newCase();
      await w.decide(c.id, 2300 + i);
      await Promise.allSettled([
        FundsService.recordFundsReceived({
          claimId: c.id,
          amountEur: 2300 + i,
          valueDate: todayBerlin(),
          actorId: w.ids.manager,
        }),
        enter(c),
      ]);
      for (const r of await live(c.id))
        expect(r.assignmentStopKind).toBe('old_process');
    }
  });
});

describe('paid a second time by the sender', () => {
  const returns = (claimId: string) =>
    db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, claimId),
          eq(payoutTasks.kind, 'return_to_sender')
        )
      );
  /** What staff see for the case, but for the deadline of the decision. */
  const openTasks = async (claimId: string) =>
    (
      await db
        .select()
        .from(staffTasks)
        .where(
          and(eq(staffTasks.claimId, claimId), eq(staffTasks.status, 'open'))
        )
    ).filter(
      (t: { createdByRule: string | null }) =>
        t.createdByRule !== 'payout_deadline_unverified'
    );
  const decisions = (claimId: string) =>
    db
      .select()
      .from(oldProcessDecisions)
      .where(eq(oldProcessDecisions.claimId, claimId));
  const statement = async (importId: string) =>
    (await listStatements({ id: importId, withTotals: true }))[0];

  it('a credit that waits: kept for the sender, one task, in the totals', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2501);
    const { id } = await enter(c);
    expect((await decide(id, c, { decision: 'twice' })).body.code).toBe(
      'no_credit'
    );
    const { lines, importId } = await w.credits([[text(c), 2501]], {
      fileTotal: '2501.00',
    });
    await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
    const [lineId] = lines;
    expect((await caseIn(id, c))!.credits).toMatchObject([
      { lineId, amountEur: 2501 },
    ]);
    expect((await decide(id, c, { decision: 'twice' })).body.code).toBe(
      'choose_payout'
    );
    const twice = (
      over: object = {},
      who: 'manager' | 'case_manager' = 'manager'
    ) => decide(id, c, { decision: 'twice', lineId, ...over }, who);
    expect((await twice({}, 'case_manager')).status).toBe(403);
    expect((await twice({ reason: '' })).status).toBe(400);
    expect((await w.line(lineId)).status).toBe('unmatched');

    const both = await Promise.all([twice(), twice()]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect((await twice()).status).toBe(200);
    expect((await w.line(lineId)).status).toBe('outside');
    expect(await w.releases(c.id)).toHaveLength(0);
    expect(await decisions(c.id)).toHaveLength(1);
    expect(await returns(c.id)).toMatchObject([{ status: 'open' }]);
    expect(await openTasks(c.id)).toMatchObject([
      { type: 'payout_alert', title: expect.stringMatching(/give the money/) },
    ]);
    const s = await statement(importId);
    expect(s.totals).toMatchObject({ credits: 2501, booked: 0, outside: 2501 });
    expect(s.check!.complete).toBe(true);

    // Never booked again, and a genuine further credit is free.
    await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
    await expect(w.assign(lineId, c.id)).rejects.toBeTruthy();
    expect(await live(c.id)).toHaveLength(0);
    expect(await caseIn(id, c)).toMatchObject({
      waiting: false,
      decision: { decision: 'twice' },
    });
  });

  it('a payout that was not sent: taken back first', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2502);
    const { lines, importId } = await arrive([[text(c), 2502]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const { id } = await enter(c);
    const twice = (over: object = {}) =>
      decide(id, c, { decision: 'twice', releaseId: r.id, ...over });
    expect((await twice()).body.code).toBe('confirm_nothing_sent');
    expect(await decisions(c.id)).toHaveLength(0);
    const both = await Promise.all([
      twice({ nothingSent: true }),
      twice({ nothingSent: true }),
    ]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(await live(c.id)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(payoutLines)
        .where(eq(payoutLines.payoutReleaseId, r.id))
    ).toHaveLength(0);
    expect((await w.line(lines[0])).status).toBe('outside');
    expect(await decisions(c.id)).toHaveLength(1);
    expect(await returns(c.id)).toHaveLength(1);
    expect((await statement(importId)).totals).toMatchObject({
      outside: 2502,
      booked: 0,
    });
  });

  it('a payout that was sent: recorded, nothing undone, the rest never goes', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2503);
    const { lines, importId } = await arrive([[text(c), 2503]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const mine = eq(payoutLines.payoutReleaseId, r.id);
    const [first] = await db.select().from(payoutLines).where(mine);
    await db
      .update(payoutLines)
      .set({ status: 'paid', paidAt: new Date() } as never)
      .where(eq(payoutLines.id, first.id));
    const { id } = await enter(c);
    const twice = () =>
      decide(id, c, { decision: 'twice', releaseId: r.id, nothingSent: true });
    const both = await Promise.all([twice(), twice()]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(await release(r.id)).toMatchObject({
      status: 'signed',
      assignmentStopKind: 'old_process',
    });
    expect((await w.line(lines[0])).status).toBe('matched');
    expect((await statement(importId)).totals).toMatchObject({ booked: 2503 });
    expect(await decisions(c.id)).toHaveLength(1);
    expect(await returns(c.id)).toMatchObject([
      { detail: expect.stringMatching(/already sent to the client/) },
    ]);
    expect(await openTasks(c.id)).toHaveLength(1);
    await expect(
      WrongAssignmentService.resume(c.id, r.id, { reason: 'fine' }, w.actor())
    ).rejects.toMatchObject({ code: 'paid_twice' });
    // Another entry of the case that is cleared does not let it go either.
    const other = await enter(c);
    await decide(other.id, c, { decision: 'separate' });
    expect((await release(r.id)).assignmentStoppedAt).not.toBeNull();
    // Recorded by mistake: decided again, and it goes on.
    expect((await decide(id, c, { decision: 'separate' })).status).toBe(200);
    expect((await release(r.id)).assignmentStoppedAt).toBeNull();
    expect(await returns(c.id)).toMatchObject([{ status: 'done' }]);
    expect(await openTasks(c.id)).toHaveLength(0);
  });

  it('refuses the payment of another case', async () => {
    const [a, b] = [await w.newCase(), await w.newCase()];
    const { id } = await enter(a);
    const { lines } = await arrive([[text(b), 2504]]);
    await w.decide(b.id, 2504);
    const [r] = await live(b.id);
    expect(
      (await decide(id, a, { decision: 'twice', releaseId: r.id })).status
    ).toBe(404);
    expect(
      (await decide(id, a, { decision: 'twice', lineId: lines[0] })).status
    ).toBe(409);
    expect(await decisions(a.id)).toHaveLength(0);
  });
});

describe('money of the sender never goes to the client', () => {
  const mine = (id: string) => eq(payoutLines.payoutReleaseId, id);
  const clientLines = async (id: string) =>
    (await db.select().from(payoutLines).where(mine(id)))
      .filter((l: { kind: string }) => l.kind === 'client')
      .sort((a: { part: number }, b: { part: number }) => a.part - b.part);
  const pay = (lineId: string) =>
    PayoutQueueService.markLinePaid({
      firmId: w.firmId(),
      lineId,
      confirmOverrun: true,
      actorId: w.ids.manager,
    });
  /** The bank returned it; the law firm takes its mark back. */
  const comeBack = (lineId: string) =>
    PayoutQueueService.correctLine({
      firmId: w.firmId(),
      lineId,
      paidOn: null,
      reason: 'Returned by the bank',
      actorId: w.ids.manager,
    });
  const sent = async (amount: number) => {
    const c = await w.newCase();
    await w.decide(c.id, amount);
    const { lines } = await arrive([[text(c), amount]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    for (const l of await clientLines(r.id)) await pay(l.id);
    return { c, r, credit: lines[0] };
  };
  const twice = (id: string, c: MoneyCase, over: object) =>
    decide(id, c, { decision: 'twice', nothingSent: true, ...over });
  const resume = (c: MoneyCase, releaseId: string) =>
    w.call(
      'manager',
      'POST',
      `/admin/payout/claims/${c.id}/releases/${releaseId}/assignment/resume`,
      { reason: 'Checked with the firm' }
    );
  const noWayToPay = async (releaseId: string) => {
    expect(isStoppedByAssignment(await release(releaseId))).toBe(true);
    expect((await release(releaseId)).heldAt).not.toBeNull();
    for (const l of await clientLines(releaseId))
      if (l.status === 'open') await expect(pay(l.id)).rejects.toBeTruthy();
  };

  it('marked before the payout is sent: no case takes the credit', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2801);
    const { lines } = await arrive([[text(c), 2801]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const { id } = await enter(c);
    expect((await twice(id, c, { releaseId: r.id })).status).toBe(200);
    expect((await release(r.id)).status).toBe('cancelled');
    // The handoff is taken back by mistake: still nobody can book it.
    await OutsideHandoffService.reverse(
      'statement_line',
      lines[0],
      'By mistake',
      w.ids.manager
    );
    const other = await w.newCase();
    for (const claimId of [c.id, other.id])
      await expect(
        StatementImportService.assign({
          lineId: lines[0],
          claimId,
          adminId: w.ids.manager,
          note: 'Checked',
          confirmOtherCase: true,
          reassignmentReason: 'Checked',
          separateReason: 'Checked',
          duplicateEvidence: 'Checked',
        })
      ).rejects.toMatchObject({ code: 'belongs_to_sender' });
    await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
    // Nor typed in by hand.
    const byHand = (amountEur: number) =>
      FundsService.recordFundsReceived({
        claimId: c.id,
        amountEur,
        valueDate: r.valueDate,
        actorId: w.ids.manager,
        confirmAdditionalPayment: true,
        notSenderReason: 'Another payment, see the letter',
      });
    await expect(byHand(2801)).rejects.toMatchObject({
      code: 'belongs_to_sender',
    });
    expect(await live(c.id)).toHaveLength(0);
    // Another payment of the case, confirmed by a manager.
    await byHand(150.5);
    expect(await live(c.id)).toHaveLength(1);
  });

  it('marked after it was sent in full, then returned', async () => {
    const { c, r } = await sent(2802);
    const { id } = await enter(c);
    const both = await Promise.all([
      twice(id, c, { releaseId: r.id }),
      twice(id, c, { releaseId: r.id }),
    ]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(isStoppedByAssignment(await release(r.id))).toBe(true);
    const [line] = await clientLines(r.id);
    await comeBack(line.id);
    expect((await clientLines(r.id))[0].status).toBe('open');
    await OldProcessService.sweep();
    await noWayToPay(r.id);
    expect((await resume(c, r.id)).body.code).toBe('paid_twice');
    await noWayToPay(r.id);
    // The firm tried to record a transfer: that is settled first.
    expect((await twice(id, c, { releaseId: r.id })).body.code).toBe(
      'transfer_open'
    );
  });

  it('marked and returned: it is not taken from the case while the return is open', async () => {
    const { c, r, credit } = await sent(2803);
    const { id } = await enter(c);
    await twice(id, c, { releaseId: r.id });
    await comeBack((await clientLines(r.id))[0].id);
    // The return is open, so the payout is not taken back; it stays stopped.
    await expect(
      WrongAssignmentService.undo(
        c.id,
        r.id,
        { reason: 'Came back', nothingSent: true },
        w.actor()
      )
    ).rejects.toMatchObject({ code: 'return_open' });
    expect((await w.line(credit)).status).toBe('matched');
    // Deciding it once more changes nothing.
    expect((await twice(id, c, { releaseId: r.id })).status).toBe(200);
    await noWayToPay(r.id);
    expect((await resume(c, r.id)).body.code).toBe('paid_twice');
  });

  it('the mark was a mistake: it is the client’s money again, also after a return', async () => {
    const { c, r } = await sent(2804);
    const { id } = await enter(c);
    await twice(id, c, { releaseId: r.id });
    expect((await decide(id, c, { decision: 'separate' })).status).toBe(200);
    expect(isStoppedByAssignment(await release(r.id))).toBe(false);
    const [line] = await clientLines(r.id);
    await comeBack(line.id);
    expect(isStoppedByAssignment(await release(r.id))).toBe(false);
    await settleReturn(c, r.id);
    await pay(line.id);
    expect(await clientLines(r.id)).toMatchObject([{ status: 'paid' }]);
  });

  it('a part of it is returned', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2805);
    await arrive([[text(c), 2805]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const [whole] = await clientLines(r.id);
    const { id: _id, ...rest } = whole;
    await db
      .update(payoutLines)
      .set({ amount: '1000.00', parts: 2 })
      .where(eq(payoutLines.id, whole.id));
    await db.insert(payoutLines).values({
      ...rest,
      amount: (Number(whole.amount) - 1000).toFixed(2),
      part: 2,
      parts: 2,
    });
    for (const l of await clientLines(r.id)) await pay(l.id);
    const { id } = await enter(c);
    await twice(id, c, { releaseId: r.id });
    await comeBack((await clientLines(r.id))[1].id);
    expect(
      (await clientLines(r.id)).map((l: { status: string }) => l.status)
    ).toEqual(['paid', 'open']);
    await noWayToPay(r.id);
    expect((await resume(c, r.id)).body.code).toBe('paid_twice');
  });

  it('the client’s own payout is returned: a manager, and only that amount', async () => {
    // Sent rightly; the second payment of the sender waits and is marked.
    const { c, r } = await sent(2806);
    const { id } = await enter(c);
    const { lines } = await arrive([[text(c), 2807]]);
    expect((await twice(id, c, { lineId: lines[0] })).status).toBe(200);
    expect(isStoppedByAssignment(await release(r.id))).toBe(false);
    const [line] = await clientLines(r.id);
    await comeBack(line.id);
    // Not tried here: a refused "Mark paid" is a report to settle first.
    const stopped = async () =>
      expect(await release(r.id)).toMatchObject({
        assignmentStopKind: 'returned',
        heldAt: expect.any(Date),
      });
    await stopped();
    // A decision about another entry is none about this payout.
    const other = await enter(c);
    await decide(other.id, c, { decision: 'separate' });
    await stopped();
    const path = `/admin/payout/claims/${c.id}/releases/${r.id}/assignment/resume`;
    expect(
      (await w.call('case_manager', 'POST', path, { reason: 'Checked it' }))
        .status
    ).toBe(403);
    expect((await w.call('manager', 'POST', path, {})).status).toBe(400);
    expect((await resume(c, r.id)).status).toBe(200);
    expect(await clientLines(r.id)).toMatchObject([
      { id: line.id, status: 'open', amount: line.amount },
    ]);
    expect((await release(r.id)).heldAt).not.toBeNull();
    await settleReturn(c, r.id);
    await pay(line.id);
    expect(await clientLines(r.id)).toMatchObject([
      { status: 'paid', amount: line.amount },
    ]);
  });

  it('returned while nobody decided yet: stopped at once', async () => {
    const { c, r } = await sent(2808);
    await enter(c);
    expect(isStoppedByAssignment(await release(r.id))).toBe(false);
    await comeBack((await clientLines(r.id))[0].id);
    expect((await release(r.id)).assignmentStopKind).toBe('old_process');
    await noWayToPay(r.id);
  });
});

describe('a credit typed in on a case with money of the sender', () => {
  const day = (back: number) =>
    todayBerlin(new Date(Date.now() - back * 86_400_000));
  const type = (
    who: 'manager' | 'case_manager',
    c: MoneyCase,
    amountEur: number,
    back = 0,
    over: object = {}
  ) =>
    w.call(who, 'POST', `/admin/payout/claims/${c.id}/funds`, {
      amountEur,
      valueDate: day(back),
      ...over,
    });
  const logged = (c: MoneyCase) =>
    db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, c.id),
          eq(auditLogs.action, 'funds_not_sender_money_confirmed')
        )
      );
  /** The payout of the second payment is sent already, then marked. */
  const marked = async (amount: number) => {
    const c = await w.newCase();
    await w.decide(c.id, amount);
    await arrive([[text(c), amount]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    await db
      .update(payoutLines)
      .set({ status: 'paid', paidOn: todayBerlin() })
      .where(eq(payoutLines.payoutReleaseId, r.id));
    const { id } = await enter(c);
    const res = await decide(id, c, { decision: 'twice', releaseId: r.id });
    expect(res.status).toBe(200);
    return { c, id };
  };

  it.each([
    ['a wrong amount', 2901, 2910, 0],
    ['a day 20 days off', 2902, 2902, 20],
    ['both', 2903, 2903.1, 20],
  ])('%s needs a manager and a reason', async (_what, amount, typed, back) => {
    const { c } = await marked(amount);
    const why = /belongs to the sender\. A manager must confirm/;
    const refused = await type('case_manager', c, typed, back, {
      notSenderReason: 'I am sure',
    });
    expect(refused).toMatchObject({
      status: 403,
      body: { code: 'role_forbidden', error: expect.stringMatching(why) },
    });
    for (const over of [{}, { notSenderReason: null }])
      expect(await type('manager', c, typed, back, over)).toMatchObject({
        status: 400,
        body: {
          code: 'not_sender_reason_required',
          error: expect.stringMatching(why),
        },
      });
    expect(
      (await type('manager', c, typed, back, { notSenderReason: '   ' })).status
    ).toBe(400);
    expect(await live(c.id)).toHaveLength(1);
    expect(await logged(c)).toHaveLength(0);

    const booked = await type('manager', c, typed, back, {
      notSenderReason:
        'Other payment, from DE89 3704 0044 0532 0130 00 by letter',
    });
    expect(booked).toMatchObject({
      status: 201,
      body: { accountNumberRemoved: true },
    });
    expect(await live(c.id)).toHaveLength(2);
    expect(await logged(c)).toMatchObject([
      {
        userId: w.ids.manager,
        details: {
          payoutReleaseId: booked.body.releaseId,
          amountReceived: typed,
          reason: 'Other payment, from [account number removed] by letter',
        },
      },
    ]);
  });

  it('the very same amount and day stay refused, also with a reason', async () => {
    const { c } = await marked(2904);
    const res = await type('manager', c, 2904, 0, {
      notSenderReason: 'I am sure',
    });
    expect(res.status).toBe(409);
    expect(await live(c.id)).toHaveLength(1);
  });

  it('without the mark a case manager books as before', async () => {
    const c = await w.newCase();
    expect((await type('case_manager', c, 2905)).status).toBe(201);
    expect(await logged(c)).toHaveLength(0);
    // Nor when the mark was taken back.
    const { c: other, id } = await marked(2906);
    await decide(id, other, { decision: 'separate' });
    expect((await type('case_manager', other, 2915, 20)).status).toBe(201);
    expect(await logged(other)).toHaveLength(0);
  });
});

describe('a transfer SummitFX returns', () => {
  const today = todayBerlin();
  const onward = (c: MoneyCase, id: string) =>
    PayoutEscrowService.recordOnwardTransfer(
      c.id,
      id,
      { amount: 250_000, currency: 'INR', transferDate: today },
      w.actor()
    );
  const comeBack = (c: MoneyCase, id: string) =>
    PayoutEscrowService.onwardReturned(c.id, id, 'Account closed', w.actor());
  const resume = (c: MoneyCase, id: string) =>
    w.call(
      'manager',
      'POST',
      `/admin/payout/claims/${c.id}/releases/${id}/assignment/resume`,
      { reason: 'Checked with SummitFX' }
    );
  /** Funded by the firm and sent on by SummitFX. */
  const sent = async (amount: number) => {
    const c = await w.newCase();
    await w.decide(c.id, amount);
    await arrive([[text(c), amount]]);
    const [r] = await live(c.id);
    await w.sign(c, r.id);
    const { account } = await release(r.id);
    await db
      .update(payoutReleases)
      .set({ route: 'B', account: { ...account!, currency: 'INR' } })
      .where(eq(payoutReleases.id, r.id));
    await db
      .update(payoutLines)
      .set({ route: 'B', status: 'paid', paidOn: today })
      .where(eq(payoutLines.payoutReleaseId, r.id));
    await onward(c, r.id);
    return { c, r };
  };
  const stopped = async (c: MoneyCase, id: string, kind: string) => {
    expect(await release(id)).toMatchObject({
      assignmentStopKind: kind,
      onwardTransferDate: null,
      heldAt: expect.any(Date),
    });
    await expect(onward(c, id)).rejects.toMatchObject({ code: 'payout_hold' });
  };

  it('of the marked payment is never sent again', async () => {
    const { c, r } = await sent(3001);
    const { id } = await enter(c);
    await decide(id, c, { decision: 'twice', releaseId: r.id });
    await comeBack(c, r.id);
    await stopped(c, r.id, 'old_process');
    expect((await resume(c, r.id)).body.code).toBe('paid_twice');
    await stopped(c, r.id, 'old_process');
  });

  it('while nobody decided is stopped at once, and stays so when marked', async () => {
    const { c, r } = await sent(3002);
    const { id } = await enter(c);
    await comeBack(c, r.id);
    await stopped(c, r.id, 'old_process');
    await decide(id, c, { decision: 'twice', releaseId: r.id });
    await stopped(c, r.id, 'old_process');
    expect((await resume(c, r.id)).body.code).toBe('paid_twice');
  });

  it('of the client’s own payout waits for a manager', async () => {
    const { c, r } = await sent(3003);
    const { id } = await enter(c);
    const { lines } = await arrive([[text(c), 3004]]);
    await decide(id, c, { decision: 'twice', lineId: lines[0] });
    await comeBack(c, r.id);
    await stopped(c, r.id, 'returned');
    expect((await resume(c, r.id)).status).toBe(200);
    await settleReturn(c, r.id, 'summitfx');
    expect((await onward(c, r.id)).onwardTransferDate).toBe(today);
  });

  it('of a case without an entry can be sent again by a manager', async () => {
    const { c, r } = await sent(3005);
    await comeBack(c, r.id);
    expect(isStoppedByAssignment(await release(r.id))).toBe(false);
    await settleReturn(c, r.id, 'summitfx');
    expect((await onward(c, r.id)).onwardTransferDate).toBe(today);
  });
});

describe('free text of the old records', () => {
  // The example number of the IBAN standard.
  const IBAN = 'DE89 3704 0044 0532 0130 00';

  it('is saved without account numbers and never reaches the audit log', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2601);
    await arrive([[text(c), 2601]]);
    const secret = `${w.tag} privateword`;
    const res = await w.call('case_manager', 'POST', `${OLD}/import`, {
      file: [
        OLD_PROCESS_COLUMNS.join(';'),
        `Someone;Else;${c.vsnr};;1.000,00;05.10.2026;${secret} ${IBAN};paid to ${IBAN}`,
        `Nobody;Here;;;1.000,00;05.10.2026;${w.tag} plain;fine`,
      ].join('\n'),
    });
    expect(res.body).toMatchObject({ added: 2, blanked: 1, stopped: 1 });
    const [row] = await db
      .select()
      .from(oldProcessPayments)
      .where(like(oldProcessPayments.reference, `${secret}%`));
    expect(`${row.reference} ${row.note}`).not.toMatch(/3704|0532/);
    expect(row.note).toMatch(/^paid to \[/);
    const [r] = await live(c.id);
    expect(
      (
        await decide(row.id, c, {
          decision: 'same',
          releaseId: r.id,
          reason: `privateword ${IBAN}`,
        })
      ).status
    ).toBe(200);
    const logs = JSON.stringify(
      // The signed instruction names the client's own account, as before.
      await db
        .select()
        .from(auditLogs)
        .where(ne(auditLogs.action, 'payout_ze_signed'))
    );
    expect(logs).toContain(row.id);
    expect(logs).not.toContain('privateword');
    expect(logs).not.toMatch(/3704 ?0044/);
    const [d] = await db
      .select()
      .from(oldProcessDecisions)
      .where(eq(oldProcessDecisions.entryId, row.id));
    expect(d.reason).toMatch(/^privateword \[/);
  });

  it('is cleaned in every column, and the case is still found', async () => {
    const c = await w.newCase();
    const at = `${w.tag} columns`;
    const res = await w.call('case_manager', 'POST', `${OLD}/import`, {
      file: [
        OLD_PROCESS_COLUMNS.join(';'),
        `Someone;Else;${c.vsnr};${IBAN};;;${at} 1;`,
        `Someone;Else;DE89370400440532013;${c.az} IBANDE89370400440532013000;;;${at} 2;`,
        `Someone;Else de89_3704_0044_0532_0130_00;;${c.az};;;${at} 3;Konto 0532013000 BLZ 37040044`,
      ].join('\n'),
    });
    expect(res.body).toMatchObject({ added: 3, blanked: 3 });
    const rows = await db
      .select()
      .from(oldProcessPayments)
      .where(like(oldProcessPayments.reference, `${at}%`))
      .orderBy(oldProcessPayments.reference);
    // Ids and hashes are random and can contain these digits by chance.
    expect(
      JSON.stringify(
        rows.map(({ id, dedupeHash, createdBy, ...texts }) => texts)
      )
    ).not.toMatch(/3704|0532/);
    expect(rows).toMatchObject([
      { vsnr: c.vsnr, lawFirmRef: null },
      { vsnr: null, lawFirmRef: expect.stringContaining(c.az) },
      { lastName: expect.stringMatching(/^Else \[/), lawFirmRef: c.az },
    ]);
    for (const row of rows) expect(await caseIn(row.id, c)).toBeTruthy();
  });

  it('staff are told when an account number was taken out of a reason', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2602);
    await arrive([[text(c), 2602]]);
    const [r] = await live(c.id);
    const at = `/admin/payout/claims/${c.id}/releases/${r.id}/assignment`;
    const plain = await w.call('manager', 'POST', `${at}/stop`, {
      reason: 'Fits another case',
    });
    expect(plain.status).toBe(200);
    expect(plain.body.accountNumberRemoved).toBeUndefined();
    const undone = await w.call('manager', 'POST', `${at}/undo`, {
      reason: `Belongs to ${IBAN} of somebody else`,
      evidence: 'Letter names de89-3704-0044-0532-0130-00',
      nothingSent: true,
    });
    expect(undone).toMatchObject({
      status: 200,
      body: { success: true, accountNumberRemoved: true },
    });
    const logs = JSON.stringify(
      await db.select().from(auditLogs).where(eq(auditLogs.resourceId, c.id))
    );
    expect(logs).toContain('Belongs to [account number removed] of somebody');
    expect(logs).not.toMatch(/3704.?0044/);
    const [line] = (await arrive([['No case here', 2603]])).lines;
    const assigned = await w.call(
      'manager',
      'POST',
      `/admin/payouts/reconciliation/${line}/assign`,
      { claimId: c.id, note: `Same as ${IBAN}` }
    );
    expect(assigned).toMatchObject({
      status: 200,
      body: { accountNumberRemoved: true },
    });
    expect((await w.line(line)).resolutionNote).toBe(
      'Same as [account number removed]'
    );
  });
});

describe('retention', () => {
  it('counts corrections, decisions and entries to the accounting records', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2701);
    await arrive([[text(c), 2701]]);
    const [r] = await live(c.id);
    const { id } = await enter(c, { receivedOn: '2025-03-01' });
    await decide(id, c, { decision: 'same', releaseId: r.id });
    const undecided = await enter(c);
    const [decision] = await db
      .select()
      .from(oldProcessDecisions)
      .where(eq(oldProcessDecisions.entryId, id));
    const [correction] = await db
      .select()
      .from(assignmentCorrections)
      .where(eq(assignmentCorrections.releaseId, r.id));
    const found = (await readOnly(loadCandidates)).filter(
      (x) => x.subjectId === c.id
    );
    const where = (table: string, rowId: string) =>
      found
        .filter((x) =>
          x.records.some((y) => y.table === table && y.ids.includes(rowId))
        )
        .map((x) => `${x.class}:${x.part}`);
    // The entry as long as the decision about it, not from its own year.
    const year = `accounting:${todayBerlin().slice(0, 4)}`;
    expect(where('claims.assignment_corrections', correction.id)).toEqual([
      year,
    ]);
    expect(where('claims.old_process_decisions', decision.id)).toEqual([year]);
    expect(where('claims.old_process_payments', id)).toEqual([year]);
    // Without a decision it belongs to nobody (open: task 142).
    expect(where('claims.old_process_payments', undecided.id)).toEqual([]);
  });
});

describe('the list', () => {
  it('daily check: a case that fits only after a correction', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2401);
    await arrive([[text(c), 2401]]);
    const [r] = await live(c.id);
    const other = '65 010190 Z 998';
    await enter(c, { vsnr: other });
    expect((await release(r.id)).assignmentStoppedAt).toBeNull();
    await db
      .update(claimsTable)
      .set({ vsnr: other })
      .where(eq(claimsTable.id, c.id));
    expect((await OldProcessService.sweep()).stopped).toBe(1);
    expect((await OldProcessService.sweep()).stopped).toBe(0);
    expect((await release(r.id)).assignmentStopKind).toBe('old_process');
  });

  it('an entry made by mistake: a manager removes it, the payout goes on', async () => {
    const c = await w.newCase();
    await w.decide(c.id, 2402);
    await arrive([[text(c), 2402]]);
    const [r] = await live(c.id);
    const { id } = await enter(c);
    const remove = (who: 'manager' | 'case_manager') =>
      w.call(who, 'POST', `${OLD}/${id}/remove`, { reason: 'Wrong person' });
    expect((await remove('case_manager')).status).toBe(403);
    expect((await release(r.id)).assignmentStoppedAt).not.toBeNull();
    expect((await remove('manager')).status).toBe(200);
    expect((await release(r.id)).assignmentStoppedAt).toBeNull();
    expect((await remove('manager')).status).toBe(404);
  });

  it('a file: all rows or none, and the same rows only once', async () => {
    const c = await w.newCase();
    const file = (...rows: string[]) =>
      [OLD_PROCESS_COLUMNS.join(';'), ...rows].join('\n');
    const send = (
      text: string,
      who: 'case_manager' | 'caller' = 'case_manager'
    ) => w.call(who, 'POST', `${OLD}/import`, { file: text });
    const good = `Someone;Else;${c.vsnr};;1.000,00;05.10.2026;${w.tag} csv;`;
    expect((await send(file(good), 'caller')).status).toBe(403);
    const bad = await send(file(good, 'Someone;;;;;;;'));
    expect(bad).toMatchObject({
      status: 400,
      body: { error: expect.stringMatching(/Nothing was imported.*Line 3/) },
    });
    const [a, b] = await Promise.all([send(file(good)), send(file(good))]);
    expect(a.body.added + b.body.added).toBe(1);
    expect(a.body.known + b.body.known).toBe(1);
    expect(
      await db
        .select()
        .from(oldProcessPayments)
        .where(inArray(oldProcessPayments.reference, [`${w.tag} csv`]))
    ).toHaveLength(1);
    expect((await w.call('caller', 'GET', OLD)).status).toBe(403);
  });
});
