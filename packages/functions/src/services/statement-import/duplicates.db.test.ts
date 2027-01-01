/**
 * Possible duplicates (handover v1.2 ch. 07): the same amount or reference
 * within 14 days is never booked by itself and never thrown away; staff
 * decide with evidence and a reason, a manager when it is disputed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { auditLogs, lawFirms, users } from '../../drizzle/schema/shared';
import { staffRoles } from '../../drizzle/schema/staff-roles';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  fundsReceipts,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import { payoutReleases } from '../../drizzle/schema/payout';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { setInvoiceProviderForTests } from '../invoicing';
import { OutsideHandoffService } from '../outside-handoffs';
import { StaffTaskSources } from '../staff-tasks/sources';
import { StaffTasksService } from '../staff-tasks';
import { confirmLayout, trustFiles } from './test-layout';
import { disputeDuplicate } from './dispute';
import { StatementImportService } from '.';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
let firmId = '';
let manager = '';
let caseManager = '';
let n = 0;

async function newCase(caseType = 'drv_refund') {
  n++;
  const lastName = `Yy${tag}${String.fromCharCode(64 + n)}`;
  const vsnr = `${20 + n}020280Y${600 + n}`;
  const lawFirmRef = `${20000 + n}-26`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: manager,
      caseType,
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmRef,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return {
    id: c.id,
    row: (amount: string, day = '21.12.26') =>
      `${day};ERSTATTUNG AZ ${lawFirmRef} ${vsnr} Test ${lastName};DRV Bund;${amount}`,
  };
}
const upload = (...rows: string[]) =>
  StatementImportService.importStatement({
    firmId,
    userId: manager,
    fileName: 'konto.csv',
    buf: Buffer.from(
      ['Valuta;Verwendungszweck;Zahler;Betrag', ...rows].join('\n')
    ),
  });
const NIL = '00000000-0000-4000-8000-000000000000';
const statuses = (r: { lines: { status: string }[] }) =>
  r.lines.map((l) => l.status);
const receipts = (claimId: string) =>
  db.select().from(fundsReceipts).where(eq(fundsReceipts.claimId, claimId));
const inQueue = async (lineId: string) =>
  (await StatementImportService.listReconciliation(firmId)).find(
    (l) => l.id === lineId
  );
const evidence = {
  separateReason: 'two customers',
  duplicateEvidence: 'two decisions, two insurance numbers',
};

beforeEach(trustFiles);
beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Duplicates ${tag}`, active: true })
    .returning();
  firmId = f.id;
  await confirmLayout(firmId, 'Valuta;Verwendungszweck;Zahler;Betrag');
  for (const role of ['manager', 'case_manager'] as const) {
    const [u] = await db
      .insert(users)
      .values({
        email: `dup-${role}-${tag}@example.com`.toLowerCase(),
        emailVerified: true,
        role: 'admin',
      })
      .returning();
    await db.insert(staffRoles).values({ userId: u.id, role });
    if (role === 'manager') manager = u.id;
    else caseManager = u.id;
  }
});
afterAll(() => setInvoiceProviderForTests(null));

describe('possible duplicates', () => {
  it('an equal amount for another customer waits for a decision', async () => {
    const [a, b] = [await newCase(), await newCase()];
    expect(statuses(await upload(a.row('1.234,56')))).toEqual(['matched']);
    const second = await upload(b.row('1.234,56', '04.01.27'));
    expect(statuses(second)).toEqual(['unmatched']);
    expect(await receipts(b.id)).toHaveLength(0);

    const lineId = second.lines[0].id;
    const shown = (await inQueue(lineId))!;
    expect(shown.disputed).toBe(true);
    expect(shown.resolutionNote).toMatch(/Possible duplicate.*1234\.56/);
    expect(shown.similar).toMatchObject([
      {
        sameAmount: true,
        sameReference: false,
        status: 'matched',
        case: { claimId: a.id },
      },
    ]);
    expect(shown.suggestions.map((s) => s.claimId)).toEqual([b.id]);

    const assign = (adminId: string, extra = {}) =>
      StatementImportService.assign({
        lineId,
        claimId: b.id,
        adminId,
        ...extra,
      });
    // Nobody without evidence; a reason alone is a manager's word at most.
    for (const id of [caseManager, manager])
      await expect(assign(id)).rejects.toMatchObject({
        code: 'possible_duplicate',
      });
    await expect(
      assign(caseManager, { separateReason: evidence.separateReason })
    ).rejects.toMatchObject({ status: 403 });
    expect(await receipts(b.id)).toHaveLength(0);
    // Saved twice at once: one booking.
    const both = await Promise.allSettled([
      assign(caseManager, evidence),
      assign(caseManager, evidence),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await receipts(a.id)).toHaveLength(1);
    expect(await receipts(b.id)).toHaveLength(1);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.resourceId, b.id),
          eq(auditLogs.action, 'statement_line_confirmed')
        )
      );
    expect(audit).toMatchObject({
      userId: caseManager,
      details: {
        separatePaymentReason: evidence.separateReason,
        evidence: evidence.duplicateEvidence,
      },
    });
  });

  it('is no duplicate after 15 days or with another amount', async () => {
    const [a, b, c] = [await newCase(), await newCase(), await newCase()];
    await upload(a.row('1.300,00', '01.12.26'));
    expect(statuses(await upload(b.row('1.300,00', '16.12.26')))).toEqual([
      'matched',
    ]);
    expect(statuses(await upload(c.row('1.300,01', '16.12.26')))).toEqual([
      'matched',
    ]);
  });

  it('of two equal credits in the queue the first is an ordinary one', async () => {
    const [a, b] = [await newCase(), await newCase()];
    const r = await upload(
      `21.12.26;ERSTE ${tag};X;1.400,00`,
      `21.12.26;ZWEITE ${tag};X;1.400,00`
    );
    expect((await inQueue(r.lines[0].id))?.disputed).toBe(false);
    expect((await inQueue(r.lines[1].id))?.disputed).toBe(true);
    // Once either is booked, the other one is the question.
    await StatementImportService.assign({
      lineId: r.lines[1].id,
      claimId: b.id,
      adminId: manager,
      ...evidence,
    });
    expect((await inQueue(r.lines[0].id))?.disputed).toBe(true);
    await expect(
      StatementImportService.assign({
        lineId: r.lines[0].id,
        claimId: a.id,
        adminId: caseManager,
        note: 'Name in the bank letter',
      })
    ).rejects.toMatchObject({ code: 'possible_duplicate' });
  });

  it('evidence lets a case manager past no other check', async () => {
    const [a, b] = [await newCase(), await newCase()];
    // No duplicate at all: the confirmation is not theirs to give.
    const plain = (await upload(`21.12.26;FUENFTE ${tag};X;2.100,00`)).lines[0];
    await expect(
      StatementImportService.assign({
        lineId: plain.id,
        claimId: a.id,
        adminId: caseManager,
        ...evidence,
      })
    ).rejects.toMatchObject({ status: 403 });
    // The same money again on the same case: a manager's decision as before.
    await upload(b.row('2.200,00'));
    await db
      .update(payoutReleases)
      .set({ status: 'signed' })
      .where(eq(payoutReleases.claimId, b.id));
    const again = (await upload(b.row('2.200,00', '22.12.26'))).lines[0];
    const assign = (adminId: string) =>
      StatementImportService.assign({
        lineId: again.id,
        claimId: b.id,
        adminId,
        ...evidence,
      });
    await expect(assign(caseManager)).rejects.toMatchObject({
      code: 'funds_already_recorded',
    });
    expect(await receipts(b.id)).toHaveLength(1);
    await assign(manager);
    expect(await receipts(b.id)).toHaveLength(2);
  });

  it('a disputed one is for a manager only, with evidence and a reason', async () => {
    const [a, b, c] = [await newCase(), await newCase(), await newCase()];
    const first = (await upload(a.row('2.300,00'))).lines[0].id;
    const mark = (lineId: string, reason = 'the payer does not answer') =>
      disputeDuplicate({ lineId, adminId: caseManager, reason });
    // Only a credit that waits and may be a duplicate.
    await expect(mark(first)).rejects.toMatchObject({ status: 409 });
    const alone = (await upload(`21.12.26;SECHSTE ${tag};X;2.301,00`)).lines[0];
    await expect(mark(alone.id)).rejects.toMatchObject({ status: 409 });

    const lineId = (await upload(b.row('2.300,00', '22.12.26'))).lines[0].id;
    const other = (await upload(c.row('2.300,00', '23.12.26'))).lines[0].id;
    const title = async () =>
      (
        await db
          .select()
          .from(staffTasks)
          .where(eq(staffTasks.dedupeKey, `possible_duplicate:${b.id}`))
      ).map((t) => [t.status, t.title]);
    expect(await title()).toEqual([
      ['open', 'Decide on a possible duplicate payment'],
    ]);
    // Twice: one mark, the first reason stays.
    await Promise.all([mark(lineId), mark(lineId)]);
    await mark(lineId, 'something else');
    expect((await inQueue(lineId))!.dispute).toMatchObject({
      reason: 'the payer does not answer',
    });
    expect((await inQueue(other))!.dispute).toBeNull();
    const audits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'statement_line_disputed'));
    expect(
      audits.filter((x) => (x.details as any).lineId === lineId)
    ).toHaveLength(1);
    expect(await title()).toEqual([
      ['open', 'Decide on a disputed duplicate payment'],
    ]);

    const assign = (adminId: string, extra = {}) =>
      StatementImportService.assign({
        lineId,
        claimId: b.id,
        adminId,
        ...extra,
      });
    const dismiss = (adminId: string, duplicateEvidence?: string) =>
      StatementImportService.dismiss({
        lineId,
        adminId,
        note: 'the same payment',
        duplicateEvidence,
      });
    const refused = { status: 403, code: 'role_forbidden' };
    // Also when the other credit is gone meanwhile.
    const gone = (status: string) =>
      db
        .update(statementLines)
        .set({ status })
        .where(inArray(statementLines.id, [first, other]));
    for (const status of ['dismissed', 'matched']) {
      await gone(status);
      await expect(assign(caseManager, evidence)).rejects.toMatchObject(
        refused
      );
      await expect(dismiss(caseManager, 'seen')).rejects.toMatchObject(refused);
      const outside = (who: string, duplicateEvidence?: string) =>
        OutsideHandoffService.handOver(
          'statement_line',
          lineId,
          {
            externalReference: 'X-1',
            responsiblePerson: 'Somebody',
            deadline: null,
            noDeadlineReason: 'none',
            handoffNote: 'not ours',
          },
          who,
          { duplicateEvidence }
        );
      await expect(outside(caseManager, 'seen')).rejects.toMatchObject({
        status: 403,
      });
      for (const nothing of [undefined, '  '])
        await expect(outside(manager, nothing)).rejects.toMatchObject({
          status: 409,
          code: 'possible_duplicate',
          message: expect.stringMatching(
            status === 'dismissed'
              ? /^This payment is marked as a disputed duplicate: /
              : /^Possible duplicate: EUR /
          ),
        });
      for (const act of [assign, dismiss])
        await expect(act(manager)).rejects.toMatchObject({
          code: 'possible_duplicate',
        });
    }
    expect(await receipts(b.id)).toHaveLength(0);
    await assign(manager, evidence);
    expect(await receipts(b.id)).toHaveLength(1);
    expect((await title())[0][0]).toBe('done');
    // Decided: no mark any more.
    await expect(mark(lineId)).rejects.toMatchObject({ status: 409 });
  });

  it('a manager hands one over with evidence, which stays on record', async () => {
    const [a, b] = [await newCase(), await newCase()];
    await upload(a.row('1.600,00'));
    const lineId = (await upload(b.row('1.600,00'))).lines[0].id;
    const handOver = (duplicateEvidence?: string) =>
      OutsideHandoffService.handOver(
        'statement_line',
        lineId,
        {
          externalReference: 'X-2',
          responsiblePerson: 'Somebody',
          deadline: null,
          noDeadlineReason: 'none',
          handoffNote: 'not ours',
        },
        manager,
        { duplicateEvidence }
      );
    await expect(handOver()).rejects.toMatchObject({
      code: 'possible_duplicate',
    });
    await handOver('two credits on the bank statement');
    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, lineId));
    expect(
      logs.find((l) => l.action === 'outside_handoff_recorded')?.details
    ).toMatchObject({
      evidence: 'two credits on the bank statement',
      similarCredits: [expect.any(String)],
    });
  });

  it('staff dismiss one with evidence only', async () => {
    const [a, b] = [await newCase(), await newCase()];
    await upload(a.row('1.500,00'));
    const lineId = (await upload(b.row('1.500,00'))).lines[0].id;
    const dismiss = (adminId: string, duplicateEvidence?: string) =>
      StatementImportService.dismiss({
        lineId,
        adminId,
        note: 'the same payment',
        duplicateEvidence,
      });
    for (const id of [caseManager, manager])
      await expect(dismiss(id)).rejects.toMatchObject({
        code: 'possible_duplicate',
      });
    await dismiss(caseManager, 'the bank confirmed one credit');
    const [l] = await db
      .select()
      .from(statementLines)
      .where(eq(statementLines.id, lineId));
    expect(l).toMatchObject({
      status: 'dismissed',
      resolutionNote:
        'the same payment Evidence: the bank confirmed one credit',
    });
  });

  it('tells the managers with one task per case until it is decided', async () => {
    const tasks = (id: string) =>
      db
        .select()
        .from(staffTasks)
        .where(eq(staffTasks.dedupeKey, `possible_duplicate:${id}`));
    const [a, b] = [await newCase(), await newCase()];
    await upload(a.row('1.700,00'));
    const one = (await upload(b.row('1.700,00', '22.12.26'))).lines[0].id;
    expect(await tasks(a.id)).toEqual([]);
    const [task] = await tasks(b.id);
    expect(task).toMatchObject({
      type: 'possible_duplicate',
      status: 'open',
      claimId: b.id,
      sourceId: b.id,
    });
    // Nobody is chosen in Settings: it is in every manager's My Work, and
    // in no case manager's.
    expect(task.ownerId).toBeNull();
    const mine = async (id: string, role: 'manager' | 'case_manager') =>
      (
        await StaffTasksService.list({ owner: 'me', limit: 200 }, { id, role })
      ).tasks.some((t) => t.id === task.id);
    expect(await mine(manager, 'manager')).toBe(true);
    expect(await mine(NIL, 'manager')).toBe(true);
    expect(await mine(caseManager, 'case_manager')).toBe(false);
    // With an owner it is theirs alone.
    const own = (ownerId: string | null) =>
      db.update(staffTasks).set({ ownerId }).where(eq(staffTasks.id, task.id));
    await own(manager);
    expect(await mine(manager, 'manager')).toBe(true);
    expect(await mine(NIL, 'manager')).toBe(false);
    await own(null);
    // Another one for the same case: still one task.
    const two = (await upload(b.row('1.700,00', '23.12.26'))).lines[0].id;
    expect(await tasks(b.id)).toHaveLength(1);

    const dismiss = (lineId: string) =>
      StatementImportService.dismiss({
        lineId,
        adminId: manager,
        note: 'the same payment',
        duplicateEvidence: 'seen at the bank',
      });
    await dismiss(one);
    expect((await tasks(b.id))[0].status).toBe('open');
    await dismiss(two);
    expect((await tasks(b.id))[0]).toMatchObject({
      status: 'done',
      closedBy: manager,
    });
    // Later there is another one: the same task, open again.
    await upload(b.row('1.700,00', '24.12.26'));
    expect(await tasks(b.id)).toMatchObject([{ id: task.id, status: 'open' }]);

    // Lost for whatever reason: the daily check and the backfill find it.
    await db.delete(staffTasks).where(eq(staffTasks.id, task.id));
    const missing = await StaffTaskSources.missing(['possible_duplicate']);
    expect(missing.length).toBeGreaterThan(0);
    for (const m of missing) await m.open();
    expect((await tasks(b.id))[0].status).toBe('open');
  });

  it('a credit without a known case has a task of its own', async () => {
    const r = await upload(
      `21.12.26;DRITTE ${tag};X;1.900,00`,
      `21.12.26;VIERTE ${tag};X;1.900,00`
    );
    const rows = await db
      .select()
      .from(staffTasks)
      .where(
        inArray(
          staffTasks.sourceId,
          r.lines.map((l) => l.id)
        )
      );
    expect(rows).toMatchObject([{ sourceId: r.lines[1].id, claimId: null }]);
  });

  it('CompanyPension credits are booked as before', async () => {
    const [a, b] = [await newCase(), await newCase('bav_cashout')];
    await upload(a.row('1.600,00', '20.12.26'));
    expect(statuses(await upload(b.row('1.600,00')))).toEqual(['matched']);
  });
});
