/**
 * "Handled outside platform" (migration 0080) against PostgreSQL, for DRV
 * letters and for payments of the statement import: responsibility only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../utils/db';
import { claimsTable } from '../drizzle/schema/claims';
import { outsideHandoffs } from '../drizzle/schema/outside-handoffs';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  fundsReceipts,
  statementImports,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { StatementImportService } from '../services/statement-import';
import { addDaysIso, todayBerlin } from '../services/payout-flow/deadlines';
import { letterWorld } from '../test/letters';

const today = todayBerlin();
const w = letterWorld();
const { call, clientLetter, handoff, letterOf, newCase, one, queue, taskOf } =
  w;
const has = (page: any, id: string) =>
  page.letters.some((l: { id: string }) => l.id === id);

beforeAll(w.start);
afterAll(async () => {
  const lines = await db
    .select({ id: statementLines.id })
    .from(statementLines)
    .where(eq(statementLines.lawFirmId, w.firmId()));
  await db.delete(fundsReceipts).where(
    inArray(
      fundsReceipts.statementLineId,
      lines.map((l: { id: string }) => l.id)
    )
  );
  await db
    .delete(statementImports)
    .where(eq(statementImports.lawFirmId, w.firmId()));
  await w.stop();
});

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
    const late = handoff({ deadline: addDaysIso(today, -1) });
    expect((await call('case_manager', 'POST', path, late)).status).toBe(400);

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
    const again = await upload(row, 'konto2.csv');
    expect(again.lines[0].status).toBe('duplicate');
    const assign = await call('manager', 'POST', `${base}/assign`, {
      claimId: c.id,
    });
    expect(assign.status).toBeGreaterThanOrEqual(400);
    expect(
      await one(fundsReceipts, eq(fundsReceipts.statementLineId, id))
    ).toBeUndefined();
    expect(
      await one(payoutReleases, eq(payoutReleases.claimId, c.id))
    ).toBeUndefined();
    // The firm sees it as settled, without who handles it.
    const own = await StatementImportService.getImport(w.firmId(), imported.id);
    expect(own!.lines[0].status).toBe('dismissed');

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

  it('are refused when booked to a case', async () => {
    const c = await newCase();
    const r = await upload(
      `22.12.26;22.12.26;ERSTATTUNG ${c.vsnr} ${c.lastName};DRV Bund;500,00`,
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
