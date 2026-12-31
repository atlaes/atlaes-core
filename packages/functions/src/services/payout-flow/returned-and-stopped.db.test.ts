/**
 * A payment that came back (returned-payments.ts) on a payout that is
 * stopped, because its credit may belong to another case or was paid twice by
 * the sender (wrong-assignment.ts). Against PostgreSQL.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { moneyWorld, type MoneyCase } from '../../test/money';
import {
  assignmentCorrections,
  oldProcessPayments,
} from '../../drizzle/schema/money-corrections';
import { payoutReturns } from '../../drizzle/schema/payout-holds';
import { auditLogs } from '../../drizzle/schema/shared';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { invoices, payoutLines } from '../../drizzle/schema/payout-queue';
import { PayoutEscrowService } from './escrow';
import { PayoutQueueService } from '../payout-queue';
import { StatementImportService } from '../statement-import';
import { todayBerlin } from './deadlines';
import { ReturnedPaymentService } from './returned-payments';
import { WrongAssignmentService } from './wrong-assignment';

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

const today = todayBerlin();
const text = (c: MoneyCase) => `AZ ${c.az} ${c.name} Erstattung`;
const arrive = async (rows: [string, number][]) => {
  const made = await w.credits(rows);
  await StatementImportService.recheckOpenLines(w.firmId(), w.ids.manager);
  return made.lines;
};
const release = async (id: string) =>
  (await db.select().from(payoutReleases).where(eq(payoutReleases.id, id)))[0];
const clientLine = async (releaseId: string) =>
  (
    await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.payoutReleaseId, releaseId),
          eq(payoutLines.kind, 'client')
        )
      )
  )[0];
const pay = async (releaseId: string) =>
  PayoutQueueService.markLinePaid({
    firmId: w.firmId(),
    lineId: (await clientLine(releaseId)).id,
    confirmOverrun: true,
    actorId: w.ids.manager,
  });

/** Signed and sent to the client by the law firm. */
const sent = async (amount: number) => {
  const c = await w.newCase();
  await w.decide(c.id, amount);
  const [credit] = await arrive([[text(c), amount]]);
  const [r] = await w.releases(c.id);
  await w.sign(c, r.id);
  await pay(r.id);
  return { c, r, credit };
};
const comesBack = (c: MoneyCase, releaseId: string) =>
  ReturnedPaymentService.record(
    c.id,
    releaseId,
    { reason: 'Account closed', source: 'staff' },
    w.actor()
  );
const view = async (c: MoneyCase, releaseId: string) =>
  (await ReturnedPaymentService.views(c.id))[releaseId];
const check = (c: MoneyCase, releaseId: string, returnedAmount: number) =>
  ReturnedPaymentService.check(
    c.id,
    releaseId,
    {
      location: 'law_firm',
      returnedAmount,
      returnedOn: today,
      evidence: 'Statement of the law firm',
      atlaesError: false,
    },
    w.actor()
  );
const authorise = async (c: MoneyCase, releaseId: string) => {
  const v = await view(c, releaseId);
  return ReturnedPaymentService.authorise(
    c.id,
    releaseId,
    {
      note: 'Checked',
      bankDetailsChecked: true,
      seen: {
        returnId: v.open!.id,
        instructionVersion: v.instructionVersion,
        retryEur: v.proposedEur!,
      },
    },
    w.actor()
  );
};
const stop = (c: MoneyCase, releaseId: string) =>
  WrongAssignmentService.stop(
    c.id,
    releaseId,
    { reason: 'Perhaps another case' },
    w.actor()
  );
const resume = (c: MoneyCase, releaseId: string) =>
  WrongAssignmentService.resume(
    c.id,
    releaseId,
    { reason: 'It belongs here' },
    w.actor()
  );
const undo = (c: MoneyCase, releaseId: string, nothingSent?: boolean) =>
  WrongAssignmentService.undo(
    c.id,
    releaseId,
    { reason: 'Another case', evidence: 'Letter', nothingSent },
    w.actor()
  );
const staysStopped = async (releaseId: string) =>
  expect(await release(releaseId)).toMatchObject({
    assignmentStoppedAt: expect.any(Date),
    heldAt: expect.any(Date),
  });
/** A refund of the old process; a manager says the sender paid it twice. */
const paidTwice = async (c: MoneyCase, over: object) => {
  const reference = `${w.tag} ${c.az}`;
  const made = await w.call(
    'case_manager',
    'POST',
    '/admin/funds/old-process',
    {
      firstName: 'Someone',
      lastName: 'Else',
      vsnr: c.vsnr,
      amount: 2000,
      receivedOn: '2026-10-05',
      reference,
    }
  );
  expect(made.status).toBe(200);
  const [entry] = await db
    .select()
    .from(oldProcessPayments)
    .where(eq(oldProcessPayments.reference, reference));
  const res = await w.call(
    'manager',
    'POST',
    `/admin/funds/old-process/${entry.id}/decide`,
    {
      claimId: c.id,
      reason: 'Compared with the old bank list',
      decision: 'twice',
      nothingSent: true,
      ...over,
    }
  );
  expect(res.status).toBe(200);
};

describe('money the sender paid a second time', () => {
  it('comes back through the return record and is still not paid to the client', async () => {
    const { c, r } = await sent(4101);
    await paidTwice(c, { releaseId: r.id });
    await comesBack(c, r.id);
    const back = Number((await clientLine(r.id)).amount);
    await check(c, r.id, back);
    expect((await view(c, r.id)).blocked.authorise).toMatch(/paid twice/);
    await expect(authorise(c, r.id)).rejects.toMatchObject({
      code: 'authorise_not_possible',
    });
    await expect(resume(c, r.id)).rejects.toMatchObject({ code: 'paid_twice' });
    await staysStopped(r.id);
    expect((await view(c, r.id)).open).not.toBeNull();
    await expect(pay(r.id)).rejects.toBeTruthy();
    expect((await clientLine(r.id)).status).toBe('open');
  });

  it('marked after the return was recorded: never sent again either', async () => {
    const { c, r } = await sent(4102);
    await comesBack(c, r.id);
    await paidTwice(c, { releaseId: r.id });
    await staysStopped(r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    await expect(authorise(c, r.id)).rejects.toMatchObject({
      code: 'authorise_not_possible',
    });
    const [task] = await db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, c.id),
          eq(payoutTasks.kind, 'return_to_sender')
        )
      );
    expect(task.detail).toMatch(/a payment came back/);
  });

  it('stops the client’s own payout as well when that one comes back', async () => {
    const { c, r } = await sent(4103);
    const [second] = await arrive([[text(c), 4104]]);
    await paidTwice(c, { lineId: second });
    expect((await release(r.id)).assignmentStoppedAt).toBeNull();
    await comesBack(c, r.id);
    expect((await release(r.id)).assignmentStopKind).toBe('returned');
    await staysStopped(r.id);
    const tasks = await db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.releaseId, r.id),
          eq(payoutTasks.kind, 'assignment_stopped'),
          eq(payoutTasks.status, 'open')
        )
      );
    expect(tasks).toHaveLength(1);
    // Two decisions of a manager: the payout goes on, and the transfer.
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    await expect(authorise(c, r.id)).rejects.toMatchObject({
      code: 'authorise_not_possible',
    });
    await resume(c, r.id);
    expect((await release(r.id)).heldAt).not.toBeNull();
    await authorise(c, r.id);
    expect((await release(r.id)).heldAt).toBeNull();
    await pay(r.id);
  });
});

describe('a payout that may belong to another case', () => {
  it('is not released by a short return without a new signature', async () => {
    const { c, r } = await sent(4105);
    await comesBack(c, r.id);
    await stop(c, r.id);
    const whole = Number((await clientLine(r.id)).amount);
    await check(c, r.id, whole - 12);
    await expect(authorise(c, r.id)).rejects.toMatchObject({
      code: 'authorise_not_possible',
    });
    await staysStopped(r.id);
    expect(Number((await clientLine(r.id)).amount)).toBe(whole);
  });

  it('stays held when the return ends in another way', async () => {
    const { c, r } = await sent(4106);
    await comesBack(c, r.id);
    await stop(c, r.id);
    await ReturnedPaymentService.close(
      c.id,
      r.id,
      {
        outcome: 'not_sent',
        note: 'It had never left',
        seen: { returnId: (await view(c, r.id)).open!.id },
      },
      w.actor()
    );
    expect((await view(c, r.id)).open).toBeNull();
    await staysStopped(r.id);
  });

  it('is not taken back while a return is open or money is missing', async () => {
    const { c, r } = await sent(4107);
    await comesBack(c, r.id);
    await stop(c, r.id);
    await expect(undo(c, r.id, true)).rejects.toMatchObject({
      code: 'return_open',
    });
    await check(c, r.id, Number((await clientLine(r.id)).amount) - 12);
    await expect(undo(c, r.id, true)).rejects.toMatchObject({
      code: 'return_open',
    });
    await resume(c, r.id);
    await authorise(c, r.id);
    await stop(c, r.id);
    await expect(undo(c, r.id, true)).rejects.toMatchObject({
      code: 'return_short',
    });
    expect((await release(r.id)).status).toBe('signed');
    await staysStopped(r.id);
  });

  it('is taken back once all of it is with the law firm, and that is confirmed', async () => {
    const { c, r, credit } = await sent(4108);
    await comesBack(c, r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    await authorise(c, r.id);
    await stop(c, r.id);
    await expect(undo(c, r.id)).rejects.toMatchObject({
      code: 'confirm_nothing_sent',
    });
    expect((await undo(c, r.id, true)).undone).toBe(true);
    expect((await release(r.id)).status).toBe('cancelled');
    expect((await w.line(credit)).status).toBe('unmatched');
  });
});

it('the money that came back is not booked as a new refund', async () => {
  const { c, r } = await sent(4109);
  await comesBack(c, r.id);
  const back = Number((await clientLine(r.id)).amount);
  const lines = await arrive([
    [text(c), back],
    [c.name, back],
  ]);
  for (const id of lines)
    expect(await w.line(id)).toMatchObject({ status: 'unmatched' });
  expect(await w.releases(c.id)).toHaveLength(1);
});

describe('the money of a wrong case is back', () => {
  const REASON = 'The letter names another person';
  const moneyBack = (
    who: 'manager' | 'case_manager',
    c: MoneyCase,
    releaseId: string,
    body: object = { reason: REASON, nothingSent: true }
  ) =>
    w.call(
      who,
      'POST',
      `/admin/payout/claims/${c.id}/releases/${releaseId}/assignment/money-back`,
      body
    );
  const returns = (releaseId: string) =>
    db
      .select()
      .from(payoutReturns)
      .where(eq(payoutReturns.releaseId, releaseId));
  /** Sent, stopped as a wrong case, back with the law firm (less `short`). */
  const back = async (amount: number, short = 0) => {
    const x = await sent(amount);
    await stop(x.c, x.r.id);
    await comesBack(x.c, x.r.id);
    const line = await clientLine(x.r.id);
    await check(x.c, x.r.id, Number(line.amount) - short);
    return { ...x, line, returnId: (await view(x.c, x.r.id)).open!.id };
  };
  const untouched = async (releaseId: string, credit: string) => {
    expect((await release(releaseId)).status).toBe('signed');
    expect((await returns(releaseId))[0].closedAt).toBeNull();
    expect((await w.line(credit)).status).not.toBe('unmatched');
  };

  it('is taken off the case in one step, and can go to the right one', async () => {
    const { c, r, credit, line, returnId } = await back(4201);
    expect(
      (await WrongAssignmentService.view(c.id, r.id)).moneyBack
    ).toMatchObject({ problem: null });
    const res = await moneyBack('manager', c, r.id);
    expect(res).toMatchObject({ status: 200, body: { undone: true } });

    expect(await release(r.id)).toMatchObject({
      status: 'cancelled',
      assignmentStoppedAt: expect.any(Date),
    });
    expect(await returns(r.id)).toMatchObject([
      {
        outcome: 'cancelled',
        note: REASON,
        closedBy: w.ids.manager,
        closedAt: expect.any(Date),
      },
    ]);
    const open = await db
      .select({ kind: payoutTasks.kind })
      .from(payoutTasks)
      .where(
        and(eq(payoutTasks.releaseId, r.id), eq(payoutTasks.status, 'open'))
      );
    // Only: explain it to the client, who was told about the money.
    expect(open).toEqual([{ kind: 'wrong_payment_told' }]);
    const logged = await db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.resourceId, c.id), eq(auditLogs.userId, w.ids.manager))
      );
    for (const action of ['payout_return_closed', 'payout_release_cancelled'])
      expect(
        JSON.stringify(
          logged.find((l: { action: string }) => l.action === action)?.details
        )
      ).toContain(REASON);

    // Nothing of it can be sent again.
    await expect(
      ReturnedPaymentService.authorise(
        c.id,
        r.id,
        {
          note: 'Checked',
          bankDetailsChecked: true,
          seen: {
            returnId,
            instructionVersion: 1,
            retryEur: Number(line.amount),
          },
        },
        w.actor()
      )
    ).rejects.toMatchObject({ code: 'authorise_not_possible' });
    await expect(resume(c, r.id)).rejects.toMatchObject({
      code: 'already_undone',
    });
    await expect(
      PayoutQueueService.markLinePaid({
        firmId: w.firmId(),
        lineId: line.id,
        confirmOverrun: true,
        actorId: w.ids.manager,
      })
    ).rejects.toBeTruthy();
    expect(await PayoutQueueService.onReleased(r.id)).toEqual([]);

    // The credit waits and is booked to the right case.
    expect(await w.line(credit)).toMatchObject({
      status: 'unmatched',
      claimId: null,
    });
    const right = await w.newCase();
    await StatementImportService.assign({
      lineId: credit,
      claimId: right.id,
      adminId: w.ids.manager,
      note: 'The letter names this client',
      confirmOtherCase: true,
      reassignmentReason: REASON,
    });
    expect(await w.line(credit)).toMatchObject({
      status: 'assigned',
      claimId: right.id,
    });
    expect(await w.releases(right.id)).toHaveLength(1);
  });

  it('only by a manager, with a reason and the word that nothing else left', async () => {
    const { c, r, credit } = await back(4202);
    expect((await moneyBack('case_manager', c, r.id)).status).toBe(403);
    expect(
      (await moneyBack('manager', c, r.id, { nothingSent: true })).status
    ).toBe(400);
    expect(
      (
        await moneyBack('manager', c, r.id, {
          reason: '   ',
          nothingSent: true,
        })
      ).status
    ).toBe(400);
    await expect(
      WrongAssignmentService.moneyBack(
        c.id,
        r.id,
        { reason: REASON },
        w.actor()
      )
    ).rejects.toMatchObject({ code: 'confirm_nothing_sent' });
    await untouched(r.id, credit);
  });

  it('not while a part is missing, and it says how much', async () => {
    const { c, r, credit } = await back(4203, 12);
    const res = await moneyBack('manager', c, r.id);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('EUR 12.00');
    await untouched(r.id, credit);
    await staysStopped(r.id);
  });

  it('not when the payout was not stopped as a wrong assignment', async () => {
    const { c, r, credit } = await sent(4204);
    await comesBack(c, r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    await expect(
      WrongAssignmentService.moneyBack(
        c.id,
        r.id,
        { reason: REASON, nothingSent: true },
        w.actor()
      )
    ).rejects.toMatchObject({ code: 'not_stopped' });
    await untouched(r.id, credit);
  });

  it('not for money the sender paid twice', async () => {
    const { c, r, credit } = await back(4205);
    await paidTwice(c, { releaseId: r.id });
    await expect(
      WrongAssignmentService.moneyBack(
        c.id,
        r.id,
        { reason: REASON, nothingSent: true },
        w.actor()
      )
    ).rejects.toMatchObject({ code: 'paid_twice' });
    await untouched(r.id, credit);
  });

  it('once, also when two managers do it at the same moment', async () => {
    const { c, r } = await back(4206);
    const both = await Promise.all([
      moneyBack('manager', c, r.id),
      moneyBack('manager', c, r.id),
    ]);
    expect(both.map((x) => x.status)).toEqual([200, 200]);
    expect(both.map((x) => x.body.undone).sort()).toEqual([false, true]);
    expect(
      await db
        .select()
        .from(assignmentCorrections)
        .where(eq(assignmentCorrections.releaseId, r.id))
    ).toHaveLength(1);
    expect(await returns(r.id)).toMatchObject([{ outcome: 'cancelled' }]);
  });
});

describe('the fee was already transferred when the money of a wrong case is back', () => {
  const setUp = async (amount: number) => {
    const { c, r, credit } = await sent(amount);
    const [fee] = await db
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.payoutReleaseId, r.id),
          eq(payoutLines.kind, 'atlaes')
        )
      );
    const paid = await PayoutQueueService.markLinePaid({
      firmId: w.firmId(),
      lineId: fee.id,
      confirmOverrun: true,
      actorId: w.ids.manager,
    });
    expect(paid.invoicePaid).toBe(true);
    await stop(c, r.id);
    await comesBack(c, r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    return { c, r, credit, fee };
  };
  const takeOff = (c: MoneyCase, releaseId: string) =>
    WrongAssignmentService.moneyBack(
      c.id,
      releaseId,
      { reason: 'The letter names another person', nothingSent: true },
      w.actor()
    );
  const invoicesOf = (c: MoneyCase) =>
    db.select().from(invoices).where(eq(invoices.claimId, c.id));
  const feeTasks = async (c: MoneyCase) =>
    db
      .select()
      .from(payoutTasks)
      .where(
        and(
          eq(payoutTasks.claimId, c.id),
          eq(payoutTasks.kind, 'fee_owed_back')
        )
      );

  it('is taken off, and one manager task holds the fee; the invoice stays', async () => {
    const { c, r, credit, fee } = await setUp(4401);
    const before = await invoicesOf(c);
    const amount = `EUR ${Number(fee.amount).toFixed(2)}`;
    expect(
      (await WrongAssignmentService.view(c.id, r.id)).moneyBack
    ).toMatchObject({ problem: null, fee: expect.stringContaining(amount) });

    expect(await takeOff(c, r.id)).toMatchObject({
      undone: true,
      invoiceErrors: [],
    });
    expect(await release(r.id)).toMatchObject({
      status: 'cancelled',
      assignmentStoppedAt: expect.any(Date),
    });
    expect((await w.line(credit)).status).toBe('unmatched');
    const [task, ...more] = await feeTasks(c);
    expect(more).toEqual([]);
    expect(task).toMatchObject({ status: 'open', releaseId: r.id });
    expect(task.detail).toContain(amount);
    expect(task.detail).toContain(before[0].invoiceNumber ?? '(no number yet)');
    const [kept] = await db
      .select()
      .from(assignmentCorrections)
      .where(eq(assignmentCorrections.releaseId, r.id));
    expect(kept.snapshot.removedLines).toContainEqual({
      id: fee.id,
      kind: 'atlaes',
      amount: fee.amount,
      paidOn: expect.any(String),
    });

    // Repeated: no second task, no cancelled invoice, no new document.
    expect((await takeOff(c, r.id)).undone).toBe(false);
    expect((await undo(c, r.id, true)).invoiceErrors).toEqual([]);
    expect(await feeTasks(c)).toHaveLength(1);
    expect(await invoicesOf(c)).toEqual(before);

    const complete = (who: 'manager' | 'case_manager', note: string | null) =>
      w.call(who, 'POST', `/admin/payout/tasks/${task.id}/resolve`, { note });
    expect((await complete('case_manager', 'Corrected')).status).toBe(403);
    expect((await complete('manager', null)).status).toBe(400);
    expect((await complete('manager', 'Corrected in Lexware')).status).toBe(
      200
    );
  });

  it('also when the law firm took the fee back but the invoice counts as paid', async () => {
    const { c, r, fee } = await setUp(4402);
    await PayoutQueueService.correctLine({
      firmId: w.firmId(),
      lineId: fee.id,
      paidOn: null,
      reason: 'Fee taken back',
      actorId: w.ids.manager,
    });
    expect((await takeOff(c, r.id)).undone).toBe(true);
    const [task] = await feeTasks(c);
    expect(task.detail).toMatch(/counts as paid/);
    expect(
      (await invoicesOf(c)).map((i: { status: string }) => i.status)
    ).toEqual(['paid']);
  });
});

describe('money paid twice that went back to the sender', () => {
  const taskOf = async (c: MoneyCase, kind: string) =>
    (
      await db.select().from(payoutTasks).where(eq(payoutTasks.claimId, c.id))
    ).filter((t: { kind: string }) => t.kind === kind);
  const complete = (
    id: string,
    note: string | null,
    who: 'manager' | 'case_manager' = 'manager'
  ) => w.call(who, 'POST', `/admin/payout/tasks/${id}/resolve`, { note });
  const NOTE = 'Sent back to the sender on the 30th';
  const stillOpen = async (c: MoneyCase, releaseId: string) => {
    expect((await taskOf(c, 'return_to_sender'))[0].status).toBe('open');
    expect((await view(c, releaseId)).open).not.toBeNull();
    await staysStopped(releaseId);
  };

  it('is a manager’s decision while a return is open', async () => {
    const { c, r } = await sent(4303);
    await paidTwice(c, { releaseId: r.id });
    const [task] = await taskOf(c, 'return_to_sender');
    const shown = async () =>
      (await PayoutEscrowService.adminView(c.id)).tasks.find(
        (t) => t.id === task.id
      );
    expect((await shown())?.managerCapability).toBeNull();
    await comesBack(c, r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    // The page asks for the note and shows the form to managers only.
    expect((await shown())?.managerCapability).toBe('payout_hold.release');
    expect((await complete(task.id, NOTE, 'case_manager')).status).toBe(403);
    await stillOpen(c, r.id);
    expect((await complete(task.id, NOTE)).status).toBe(200);
  });

  it('is refused while the return is not checked or a part is missing', async () => {
    const { c, r } = await sent(4304);
    await paidTwice(c, { releaseId: r.id });
    await comesBack(c, r.id);
    const [task] = await taskOf(c, 'return_to_sender');
    const unchecked = await complete(task.id, NOTE);
    expect(unchecked.status).toBe(409);
    expect(JSON.stringify(unchecked.body)).toContain('Record first');
    await stillOpen(c, r.id);

    const whole = Number((await clientLine(r.id)).amount);
    await check(c, r.id, whole - 100);
    const short = await complete(task.id, NOTE);
    expect(short.status).toBe(409);
    expect(JSON.stringify(short.body)).toContain('EUR 100.00');
    await stillOpen(c, r.id);
    expect((await release(r.id)).returnShortfallEur).toBe('100.00');

    // The rest arrives.
    await check(c, r.id, whole);
    expect((await complete(task.id, NOTE)).status).toBe(200);
    expect((await view(c, r.id)).open).toBeNull();
  });

  it('opens its task again when the money comes back after it was completed', async () => {
    const { c, r } = await sent(4305);
    await paidTwice(c, { releaseId: r.id });
    const [task] = await taskOf(c, 'return_to_sender');
    // Nothing is back yet: the note is free, and a case manager may do it.
    expect((await complete(task.id, 'Paid by us', 'case_manager')).status).toBe(
      200
    );
    await comesBack(c, r.id);
    const [again] = await taskOf(c, 'return_to_sender');
    expect(again).toMatchObject({ id: task.id, status: 'open' });
    expect(again.detail).toContain('Paid by us');
    await staysStopped(r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    expect((await taskOf(c, 'return_to_sender'))[0].detail).toBe(again.detail);

    expect((await complete(task.id, NOTE)).status).toBe(200);
    expect((await view(c, r.id)).history[0].outcome).toBe('to_sender');
    await ReturnedPaymentService.settleAll();
    expect((await taskOf(c, 'return_to_sender'))[0].status).toBe('done');
    await staysStopped(r.id);
    await expect(resume(c, r.id)).rejects.toMatchObject({
      code: 'return_to_sender',
    });
  });

  it('ends the return with the task, and nothing can be paid out', async () => {
    const { c, r, credit } = await sent(4301);
    await paidTwice(c, { releaseId: r.id });
    await comesBack(c, r.id);
    await check(c, r.id, Number((await clientLine(r.id)).amount));
    const [task] = await taskOf(c, 'return_to_sender');
    const { open } = await view(c, r.id);

    // Without a note neither of them ends.
    expect((await complete(task.id, null)).status).toBe(400);
    expect((await taskOf(c, 'return_to_sender'))[0].status).toBe('open');
    expect((await view(c, r.id)).open).not.toBeNull();

    const note = NOTE;
    expect((await complete(task.id, note)).status).toBe(200);
    expect(await taskOf(c, 'return_to_sender')).toMatchObject([
      { status: 'done', resolutionNote: note },
    ]);
    const steps = await taskOf(c, 'payment_returned');
    expect(steps.length).toBeGreaterThan(0);
    for (const t of steps) expect(t.status).toBe('done');
    const v = await view(c, r.id);
    expect(v.open).toBeNull();
    expect(v.history[0]).toMatchObject({ outcome: 'to_sender', note });
    expect((await complete(task.id, note)).status).toBe(409);

    await staysStopped(r.id);
    await expect(
      ReturnedPaymentService.authorise(
        c.id,
        r.id,
        {
          note: 'Checked',
          bankDetailsChecked: true,
          seen: {
            returnId: open!.id,
            instructionVersion: v.instructionVersion,
            retryEur: open!.sentEur,
          },
        },
        w.actor()
      )
    ).rejects.toMatchObject({ code: 'authorise_not_possible' });
    await expect(resume(c, r.id)).rejects.toMatchObject({
      code: 'return_to_sender',
    });
    await expect(undo(c, r.id, true)).rejects.toMatchObject({
      code: 'return_to_sender',
    });
    expect((await w.line(credit)).status).not.toBe('unmatched');

    // Also when a manager decides differently later: the money is gone.
    const [entry] = await db
      .select()
      .from(oldProcessPayments)
      .where(eq(oldProcessPayments.reference, `${w.tag} ${c.az}`));
    const again = await w.call(
      'manager',
      'POST',
      `/admin/funds/old-process/${entry.id}/decide`,
      {
        claimId: c.id,
        reason: 'Two refunds after all',
        decision: 'separate',
      }
    );
    expect(again.status).toBe(200);
    await staysStopped(r.id);
    await expect(pay(r.id)).rejects.toBeTruthy();
    expect((await clientLine(r.id)).status).toBe('open');
  });
});
