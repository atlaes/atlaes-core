/**
 * Refunds the old process paid, against PostgreSQL: no booking and no
 * payout of such a case until a manager decided, and never both.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '../../utils/db';
import * as s3 from '../../utils/s3';
import { auditLogs } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutLines } from '../../drizzle/schema/payout-queue';
import { oldProcessPayments } from '../../drizzle/schema/money-corrections';
import { moneyWorld, type MoneyCase } from '../../test/money';
import { PayoutFlowService } from '../payout-flow';
import { WrongAssignmentService } from '../payout-flow/wrong-assignment';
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
