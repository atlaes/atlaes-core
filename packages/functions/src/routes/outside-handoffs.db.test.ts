/**
 * "Handled outside platform" (migration 0080) against PostgreSQL, for DRV
 * letters and for payments of the statement import: responsibility only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { auditLogs } from '../drizzle/schema/shared';
import { claimsTable } from '../drizzle/schema/claims';
import { outsideHandoffs } from '../drizzle/schema/outside-handoffs';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  fundsReceipts,
  statementImports,
  statementLayouts,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { outsidePayments } from '../services/outside-handoffs/view';
import { StatementImportService } from '../services/statement-import';
import { undoUpload } from '../services/statement-import/bookings';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { letterWorld } from '../test/letters';
import { trustFiles } from '../services/statement-import/test-layout';

const today = todayBerlin();
const w = letterWorld();
const { call, clientLetter, handoff, letterOf, one, queue, taskOf } = w;
const has = (page: any, id: string) =>
  page.letters.some((l: { id: string }) => l.id === id);

beforeAll(w.start);
afterAll(async () => {
  const claims = await db
    .select({ id: claimsTable.id })
    .from(claimsTable)
    .where(eq(claimsTable.lawFirmId, w.firmId()));
  await db.delete(fundsReceipts).where(
    inArray(
      fundsReceipts.claimId,
      claims.map((c: { id: string }) => c.id)
    )
  );
  await db
    .delete(statementImports)
    .where(eq(statementImports.lawFirmId, w.firmId()));
  await db
    .delete(statementLayouts)
    .where(eq(statementLayouts.lawFirmId, w.firmId()));
  await w.stop();
});

beforeEach(trustFiles);

let cases = 0;
const newCase = async () => {
  const az = `${40000 + ++cases}-26`;
  return { ...(await w.newCase({ lawFirmRef: az })), az };
};

describe('letters', () => {
  it('stay open until the acknowledgement and start nothing', async () => {
    const c = await newCase();
    const l = await clientLetter(c, null);
    const path = `/admin/letters/${l.id}/outside`;
    for (const field of Object.keys(handoff())) {
      const res = await call(
        'case_manager',
        'POST',
        path,
        handoff({ [field]: '' })
      );
      expect(res.status, field).toBe(400);
    }
    const res = await call('case_manager', 'POST', path, handoff());
    expect(res.body.letter).toMatchObject({
      status: 'outside',
      outside: { externalReference: `MAN-${w.tag}`, acknowledgedAt: null },
    });
    expect(await taskOf(`drv_letter:${l.id}`)).toMatchObject({
      status: 'open',
      dueDate: addDaysIso(today, 5),
    });
    expect(has(await queue('&tab=to_review'), l.id)).toBe(true);
    expect(has(await queue(`&q=MAN-${w.tag}`), l.id)).toBe(true);

    // Neither a retry nor any other step moves it.
    w.texts.set(l.fileName, c.letter);
    for (const [action, body] of [
      ['read', {}],
      ['assign', { claimId: c.id }],
      ['complete', { action: 'mark_handled', note: 'x' }],
      ['dismiss', { note: 'x' }],
      ['outside', handoff()],
    ] as const) {
      const refused = await call(
        'manager',
        'POST',
        `/admin/letters/${l.id}/${action}`,
        body
      );
      expect(refused.status, action).toBe(409);
    }
    expect(await letterOf(l.sourceId)).toMatchObject({
      status: 'outside',
      claimId: null,
    });

    const ack = (body: object) =>
      call('case_manager', 'POST', `${path}/acknowledge`, body);
    expect((await ack({})).status).toBe(400);
    expect((await ack({ note: 'By phone' })).status).toBe(200);
    expect((await taskOf(`drv_letter:${l.id}`)).status).toBe('done');
    expect(has(await queue('&tab=handled'), l.id)).toBe(true);
    expect((await ack({ note: 'Again' })).status).toBe(409);
  });

  it('go back to where they were when it was a mistake', async () => {
    const c = await newCase();
    const l = await clientLetter(c, c.letter);
    const due = (await taskOf(`drv_letter:${l.id}`)).dueDate;
    const path = `/admin/letters/${l.id}/outside`;
    await call('case_manager', 'POST', path, handoff());
    await call('case_manager', 'POST', `${path}/acknowledge`, { note: 'Yes' });
    const reason = 'It is on the platform';
    const res = await call('case_manager', 'POST', `${path}/reverse`, {
      reason,
    });
    expect(res.status).toBe(200);
    expect(await letterOf(l.sourceId)).toMatchObject({
      status: 'matched',
      claimId: c.id,
      nextStepStatus: 'pending',
      handledAt: null,
    });
    expect(await taskOf(`drv_letter:${l.id}`)).toMatchObject({
      status: 'open',
      dueDate: due,
    });
    // The record stays.
    expect(
      await one(outsideHandoffs, eq(outsideHandoffs.letterId, l.id))
    ).toMatchObject({ reversedReason: reason });
  });
});

describe('the deadline', () => {
  const mark = async (over: object) => {
    const l = await clientLetter(await newCase(), null);
    const before = (await taskOf(`drv_letter:${l.id}`)).dueDate;
    const res = await call(
      'case_manager',
      'POST',
      `/admin/letters/${l.id}/outside`,
      handoff(over)
    );
    expect(res.status).toBe(200);
    const task = await taskOf(`drv_letter:${l.id}`);
    return { outside: res.body.letter.outside, before, task };
  };

  it('may have passed, and shows as missed', async () => {
    const deadline = addDaysIso(today, -3);
    const { outside, task } = await mark({ deadline });
    expect(outside).toMatchObject({ deadline, deadlineMissed: true });
    expect(task).toMatchObject({ status: 'open', dueDate: deadline });
  });

  it('may be missing, with the reason; the task keeps its day', async () => {
    const { outside, before, task } = await mark({
      deadline: null,
      noDeadlineReason: 'For information only',
    });
    expect(outside).toMatchObject({
      deadline: null,
      noDeadlineReason: 'For information only',
      deadlineMissed: false,
    });
    expect(task).toMatchObject({ status: 'open', dueDate: before });
  });
});

describe('payments', () => {
  const upload = (row: string, fileName: string) =>
    StatementImportService.importStatement({
      firmId: w.firmId(),
      userId: w.ids.firm,
      fileName,
      buf: Buffer.from(
        `Buchungstag;Valutadatum;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Betrag\n${row}`
      ),
      columnMap: {
        valueDate: 'Valutadatum',
        amount: 'Betrag',
        reference: 'Verwendungszweck',
        payer: 'Beguenstigter/Zahlungspflichtiger',
        amountSigned: true,
      },
    });
  const lineOf = (id: string) => one(statementLines, eq(statementLines.id, id));

  it('are recorded, never booked, and still stop a second import', async () => {
    const row = `21.12.26;21.12.26;ERSTATTUNG MANUELL ${w.tag};DRV Bund;1.234,56`;
    const imported = await upload(row, 'konto1.csv');
    const { id } = imported.lines[0];
    expect(imported.lines[0].status).toBe('unmatched');
    const base = `/admin/payouts/reconciliation/${id}`;
    const waiting = async () =>
      (await one(statementImports, eq(statementImports.id, imported.id)))
        .unmatchedCount;
    expect(await waiting()).toBe(1);
    const res = await call(
      'case_manager',
      'POST',
      `${base}/outside`,
      handoff()
    );
    expect(res.status).toBe(200);
    const key = `outside_payment:${res.body.outside.id}`;
    expect(await waiting()).toBe(0);
    expect(await taskOf(key)).toMatchObject({
      status: 'open',
      type: 'outside_payment',
      dueDate: addDaysIso(today, 5),
    });

    // The case turns up later: nothing books the credit to it.
    const c = await newCase();
    // Another file with the same row; the same file would be the same import.
    const again = await upload(
      `${row}\n21.12.26;21.12.26;MIETE ${w.tag};Haus;-10,00`,
      'konto2.csv'
    );
    expect(again.lines[0].status).toBe('duplicate');
    const assign = await call('manager', 'POST', `${base}/assign`, {
      claimId: c.id,
      note: 'Name in the bank letter',
    });
    expect(assign.status).toBeGreaterThanOrEqual(400);
    expect(
      await one(fundsReceipts, eq(fundsReceipts.statementLineId, id))
    ).toBeUndefined();
    expect(
      await one(payoutReleases, eq(payoutReleases.claimId, c.id))
    ).toBeUndefined();
    const list = await call('case_manager', 'GET', '/admin/payouts/outside');
    expect(
      list.body.payments.find((p: { id: string }) => p.id === id)
    ).toMatchObject({ amount: 1234.56 });
    await call('case_manager', 'POST', `${base}/outside/acknowledge`, {
      note: 'Yes',
    });
    expect((await taskOf(key)).status).toBe('done');

    const back = (who: 'case_manager' | 'manager') =>
      call(who, 'POST', `${base}/outside/reverse`, { reason: 'Mistake' });
    expect((await back('case_manager')).status).toBe(403);
    expect((await back('manager')).status).toBe(200);
    expect((await lineOf(id)).status).toBe('unmatched');
    expect(await waiting()).toBe(1);
  });

  const record = (
    who: 'case_manager' | 'manager',
    claimId: string,
    body: object
  ) => call(who, 'POST', `/admin/payout/claims/${claimId}/funds`, body);
  const confirmed = (claimId: string, action: string) =>
    one(
      auditLogs,
      and(eq(auditLogs.resourceId, claimId), eq(auditLogs.action, action))
    );

  it('are not recorded by hand on a claim after that', async () => {
    const r = await upload(
      `23.12.26;23.12.26;ERSTATTUNG NACH ${w.tag};DRV Bund;611,11`,
      'konto4.csv'
    );
    const { id } = r.lines[0];
    await call(
      'case_manager',
      'POST',
      `/admin/payouts/reconciliation/${id}/outside`,
      handoff()
    );
    expect(await outsidePayments(eq(statementLines.id, id))).toMatchObject([
      {
        statementLineId: id,
        amountEur: 611.11,
        handoff: { externalReference: `MAN-${w.tag}` },
      },
    ]);
    const c = await newCase();
    // Another day and no reference: still the same money.
    const credit = { amountEur: 611.11, valueDate: '2026-12-28' };
    expect((await record('case_manager', c.id, credit)).status).toBe(403);
    const asked = await record('manager', c.id, credit);
    expect(asked.status).toBe(409);
    expect(asked.body.code).toBe('confirm_reassignment');
    expect(asked.body.error).toMatch(/handled outside/);
    const yes = { ...credit, confirmReassignment: true };
    expect((await record('manager', c.id, yes)).status).toBe(400);
    expect(
      await one(fundsReceipts, eq(fundsReceipts.claimId, c.id))
    ).toBeUndefined();
    const done = await record('manager', c.id, {
      ...yes,
      reassignmentReason: 'A second credit on the statement',
    });
    expect(done.status).toBe(201);
    expect(
      (await confirmed(c.id, 'payout_funds_reassigned')).details
    ).toMatchObject({
      statementLineId: id,
      reason: 'A second credit on the statement',
    });
  });

  it('are not marked when the money was recorded by hand', async () => {
    const c = await newCase();
    const first = await record('manager', c.id, {
      amountEur: 722.22,
      valueDate: '2026-12-22',
    });
    expect(first.status).toBe(201);
    const r = await upload(
      `24.12.26;24.12.26;ERSTATTUNG VOR ${w.tag};DRV Bund;722,22`,
      'konto5.csv'
    );
    const { id } = r.lines[0];
    const mark = (who: 'case_manager' | 'manager', over: object = {}) =>
      call(
        who,
        'POST',
        `/admin/payouts/reconciliation/${id}/outside`,
        handoff(over)
      );
    const reason = { recordedReason: 'Another client, same amount' };
    expect((await mark('case_manager')).status).toBe(403);
    expect((await mark('case_manager', reason)).status).toBe(403);
    const asked = await mark('manager');
    expect(asked.status).toBe(409);
    expect(asked.body.code).toBe('recorded_by_hand');
    expect((await lineOf(id)).status).toBe('unmatched');
    expect((await mark('manager', reason)).status).toBe(200);
    expect((await lineOf(id)).status).toBe('outside');
    expect(
      (await confirmed(c.id, 'payout_funds_outside_confirmed')).details
    ).toMatchObject({ statementLineId: id, reason: reason.recordedReason });
  });

  it('count for the warning about possible duplicates', async () => {
    const c = await newCase();
    const first = await upload(
      `25.12.26;25.12.26;ERSTATTUNG EINS ${w.tag};DRV Bund;833,33`,
      'konto6.csv'
    );
    const outside = first.lines[0].id;
    const mark = (
      id: string,
      who: 'case_manager' | 'manager',
      over: object = {}
    ) =>
      call(
        who,
        'POST',
        `/admin/payouts/reconciliation/${id}/outside`,
        handoff(over)
      );
    expect((await mark(outside, 'case_manager')).status).toBe(200);
    // Clearly its case, but the same amount as the payment outside.
    const second = await upload(
      `29.12.26;29.12.26;ERSTATTUNG AZ ${c.az} Mei ${c.lastName};DRV Bund;833,33`,
      'konto7.csv'
    );
    const { id } = second.lines[0];
    expect((await lineOf(id)).status).toBe('unmatched');
    expect(
      await one(fundsReceipts, eq(fundsReceipts.claimId, c.id))
    ).toBeUndefined();
    const key = `possible_duplicate:${c.id}`;
    expect((await taskOf(key)).status).toBe('open');
    // Only a manager decides on one, also with this step; the task follows.
    expect((await mark(id, 'case_manager')).status).toBe(403);
    // And says what shows that it is another payment.
    expect(await mark(id, 'manager')).toMatchObject({
      status: 409,
      body: { code: 'possible_duplicate' },
    });
    expect((await lineOf(id)).status).toBe('unmatched');
    const duplicateEvidence = 'Two credits on the bank statement';
    expect((await mark(id, 'manager', { duplicateEvidence })).status).toBe(200);
    expect((await taskOf(key)).status).toBe('done');
    const reverse = (line: string) =>
      call(
        'manager',
        'POST',
        `/admin/payouts/reconciliation/${line}/outside/reverse`,
        { reason: 'Mistake' }
      );
    expect((await reverse(id)).status).toBe(200);
    expect((await taskOf(key)).status).toBe('open');
  });

  it('stay as they are when their upload is undone', async () => {
    const c = await newCase();
    const rows = [
      `27.12.26;27.12.26;ERSTATTUNG AZ ${c.az} Mei ${c.lastName};DRV Bund;944,44`,
      `27.12.26;27.12.26;ERSTATTUNG ZWEI ${w.tag};DRV Bund;955,55`,
    ].join('\n');
    const { id: importId, lines } = await upload(rows, 'konto8.csv');
    const [booked, outside] = lines.map((l) => l.id);
    expect((await lineOf(booked)).claimId).toBe(c.id);
    const marked = await call(
      'case_manager',
      'POST',
      `/admin/payouts/reconciliation/${outside}/outside`,
      handoff()
    );
    expect(marked.status).toBe(200);
    const undo = () =>
      undoUpload({ importId, reason: 'Wrong file', actorId: w.ids.manager });
    const done = await undo();
    expect(done.undone.map((b) => b.lineId)).toEqual([booked]);
    expect((await lineOf(booked)).status).toBe('unmatched');
    const same = async () => {
      expect((await lineOf(outside)).status).toBe('outside');
      const rows = await db
        .select()
        .from(outsideHandoffs)
        .where(eq(outsideHandoffs.statementLineId, outside));
      expect(rows).toHaveLength(1);
      expect(rows[0].reversedAt).toBeNull();
      expect(
        (await taskOf(`outside_payment:${marked.body.outside.id}`)).status
      ).toBe('open');
      expect(
        await outsidePayments(eq(statementLines.id, outside))
      ).toHaveLength(1);
    };
    await same();
    // The same rows again: neither booked nor marked a second time.
    const again = await upload(
      `${rows}\n27.12.26;27.12.26;MIETE ${w.tag};Haus;-11,00`,
      'konto9.csv'
    );
    expect(again.lines.slice(0, 2).map((l) => l.status)).toEqual([
      'duplicate',
      'duplicate',
    ]);
    await same();
    // Nothing left to undo; the marked payment is no booking.
    await expect(undo()).rejects.toThrow('no bookings');
    // By hand it still needs a manager with a reason.
    expect(
      (
        await record('case_manager', (await newCase()).id, {
          amountEur: 955.55,
          valueDate: '2026-12-28',
        })
      ).status
    ).toBe(403);
  });

  it('are refused when booked to a case', async () => {
    const c = await newCase();
    const r = await upload(
      `22.12.26;22.12.26;ERSTATTUNG AZ ${c.az} Mei ${c.lastName};DRV Bund;500,00`,
      'konto3.csv'
    );
    const { id, status } = r.lines[0];
    expect(status).toBe('matched');
    const res = await call(
      'manager',
      'POST',
      `/admin/payouts/reconciliation/${id}/outside`,
      handoff()
    );
    expect(res.status).toBe(409);
    expect((await lineOf(id)).claimId).toBe(c.id);
    expect(await one(claimsTable, eq(claimsTable.id, c.id))).toBeTruthy();
  });
});
