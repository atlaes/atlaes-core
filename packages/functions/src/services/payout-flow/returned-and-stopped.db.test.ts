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
import { oldProcessPayments } from '../../drizzle/schema/money-corrections';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutTasks } from '../../drizzle/schema/payout-emails';
import { payoutLines } from '../../drizzle/schema/payout-queue';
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
