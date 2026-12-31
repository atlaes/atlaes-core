/**
 * Mistakes with the columns of a bank statement: what staff see before they
 * confirm, what is refused, and how a manager takes a wrong answer and the
 * bookings of a file back.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFileSync } from 'fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import app from '../index';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { auditLogs, lawFirms, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimsTable } from '../drizzle/schema/claims';
import { payoutReleases } from '../drizzle/schema/payout';
import {
  fundsReceipts,
  statementImports,
  statementLayouts,
  statementLines,
} from '../drizzle/schema/payout-queue';
import { setInvoiceProviderForTests } from '../services/invoicing';
import {
  confirmOff,
  trustFiles,
} from '../services/statement-import/test-layout';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
const NIL = '00000000-0000-4000-8000-000000000000';
type Who = 'manager' | 'case_manager';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
let n = 0;

const call = (who: Who, method: string, path: string, body?: unknown) =>
  app.request(`/api/admin/funds${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      ...(body instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json' }),
    },
    body:
      body instanceof FormData
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body),
  });
const json = async (res: Response | Promise<Response>) =>
  (await (await res).json()) as any;

const newFirm = async () => {
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Answers ${tag} ${++n}`, active: true })
    .returning();
  return f.id;
};
async function newCase(lawFirmId: string) {
  n++;
  const lastName = `An${tag}${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`;
  const vsnr = `${10 + (n % 80)}060680A${100 + n}`;
  const lawFirmRef = `${20000 + n}-26`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId: ids.manager,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmRef,
      lawFirmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return { id: c.id, text: `AZ ${lawFirmRef} ${vsnr} Test ${lastName}` };
}

const upload = async (firmId: string, name: string, ...rows: string[]) => {
  const text = rows.join('\n');
  vi.spyOn(s3, 'downloadFile').mockResolvedValue(Buffer.from(text));
  const form = new FormData();
  form.append('firmId', firmId);
  form.append('file', new File([text], name));
  return json(call('case_manager', 'POST', '/statements', form));
};
const MAP = { valueDate: 'Valuta', reference: 'Zweck', amount: 'Betrag' };
const SIGNED = { ...MAP, amountSigned: true };
const process = (id: string, columnMap: object) =>
  call('case_manager', 'POST', `/statements/${id}/process`, { columnMap });
const preview = async (id: string, columnMap: object) =>
  (
    await json(
      call('case_manager', 'POST', `/statements/${id}/columns`, { columnMap })
    )
  ).preview;
const receipts = async (claimIds: string[]) =>
  (
    await db
      .select()
      .from(fundsReceipts)
      .where(inArray(fundsReceipts.claimId, claimIds))
  ).length;
const logged = async (action: string, resourceId: string) =>
  (
    await db
      .select()
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, action), eq(auditLogs.resourceId, resourceId))
      )
  ).length;

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  for (const who of ['manager', 'case_manager'] as const) {
    const [u] = await db
      .insert(users)
      .values({
        email: `answers-${who}-${tag}@example.com`.toLowerCase(),
        emailVerified: true,
        role: 'admin',
      })
      .returning();
    await db.insert(staffRoles).values({ userId: u.id, role: who });
    ids[who] = u.id;
    tokens[who] = AuthService.generateTokens({
      userId: u.id,
      email: u.email,
      emailVerified: true,
      role: 'admin',
    }).accessToken;
  }
});
afterAll(() => {
  vi.restoreAllMocks();
  setInvoiceProviderForTests(null);
});

describe('a wrong saved answer', () => {
  beforeEach(trustFiles);

  it('is seen, withdrawn and corrected by a manager; the next file waits', async () => {
    const firm = await newFirm();
    const cases = [];
    for (let i = 0; i < 3; i++) cases.push(await newCase(firm));
    // The file shows no sign at all; staff say "with a minus".
    const HEAD = 'Valuta;Zweck;Betrag';
    const first = await upload(
      firm,
      'one.csv',
      HEAD,
      `01.12.26;${cases[0].text};2.001,00`
    );
    expect((await process(first.id, SIGNED)).status).toBe(200);
    const second = await upload(
      firm,
      'two.csv',
      HEAD,
      `02.12.26;${cases[1].text};2.002,00`
    );
    expect(second.state).toBe('done');
    expect(await receipts([cases[0].id, cases[1].id])).toBe(2);

    for (const [method, path] of [
      ['GET', '/layouts'],
      ['GET', `/layouts/${NIL}/bookings`],
      ['POST', `/layouts/${NIL}/withdraw`],
    ])
      expect(
        (
          await call(
            'case_manager',
            method,
            path,
            method === 'POST' ? {} : undefined
          )
        ).status,
        path
      ).toBe(403);
    const saved = async () =>
      (await json(call('manager', 'GET', '/layouts'))).layouts.filter(
        (l: any) => l.firm.id === firm
      );
    const [layout] = await saved();
    expect(layout).toMatchObject({
      headers: ['Valuta', 'Zweck', 'Betrag'],
      columnMap: SIGNED,
      confirmedBy: `answers-case_manager-${tag}@example.com`.toLowerCase(),
      confirmedAt: expect.any(String),
      withdrawn: null,
      files: 2,
      bookings: 2,
    });

    const withdraw = (input: object) =>
      call('manager', 'POST', `/layouts/${layout.id}/withdraw`, input);
    expect((await withdraw({})).status).toBe(400);
    expect(
      (
        await withdraw({
          reason: 'no such column',
          correction: { ...MAP, amount: 'Umsatz' },
        })
      ).status
    ).toBe(400);
    const res = await withdraw({
      reason: 'the file has no minus',
      correction: { ...MAP, amountSigned: false },
    });
    expect(res.status).toBe(200);
    const { bookings } = await json(res);
    expect(
      bookings.map((b: any) => [b.fileName, b.claimId, b.amount, b.blocked])
    ).toEqual([
      ['one.csv', cases[0].id, 2001, null],
      ['two.csv', cases[1].id, 2002, null],
    ]);
    expect(
      (await json(call('manager', 'GET', `/layouts/${layout.id}/bookings`)))
        .bookings
    ).toEqual(bookings);
    expect((await withdraw({ reason: 'once more' })).status).toBe(400);
    expect(await logged('statement_layout_confirmed', firm)).toBe(1);
    expect(await logged('statement_layout_withdrawn', firm)).toBe(1);

    const third = await upload(
      firm,
      'three.csv',
      HEAD,
      `03.12.26;${cases[2].text};2.003,00`
    );
    expect(third.state).toBe('needs_columns');
    expect(await receipts([cases[2].id])).toBe(0);
    // The correction is suggested, and counts once it is confirmed.
    const { suggestedMap } = (
      await json(call('case_manager', 'GET', `/statements/${third.id}/columns`))
    ).preview;
    expect(suggestedMap).toMatchObject({ ...MAP, amountSigned: false });
    await process(third.id, suggestedMap);
    expect(await receipts([cases[2].id])).toBe(0);
    expect((await saved()).map((l: any) => [!!l.withdrawn, l.files])).toEqual([
      [false, 1],
      [true, 2],
    ]);
  });

  it('is not used to finish a booking that stopped halfway', async () => {
    const firm = await newFirm();
    const c = await newCase(firm);
    const rows = ['Valuta;Zweck;Betrag', `04.12.26;${c.text};2.004,00`];
    const { id } = await upload(firm, 'half.csv', ...rows);
    await process(id, SIGNED);
    // As if the server stopped before the money was booked.
    await db.delete(fundsReceipts).where(eq(fundsReceipts.claimId, c.id));
    await db
      .update(statementLines)
      .set({ status: 'unmatched', bookingStartedAt: new Date() })
      .where(eq(statementLines.importId, id));
    await db.delete(payoutReleases).where(eq(payoutReleases.claimId, c.id));
    const [layout] = (
      await json(call('manager', 'GET', '/layouts'))
    ).layouts.filter((l: any) => l.firm.id === firm);
    await call('manager', 'POST', `/layouts/${layout.id}/withdraw`, {
      reason: 'wrong',
    });
    await upload(firm, 'again.csv', ...rows);
    expect(await receipts([c.id])).toBe(0);
  });

  it('answers from before the list are taken over once', async () => {
    const firm = await newFirm();
    const layout = JSON.stringify(['Valuta', 'Zweck', 'Betrag', tag]);
    const add = (day: string, map: object) =>
      db
        .insert(statementImports)
        .values({
          lawFirmId: firm,
          fileName: `${day}.csv`,
          fileKind: 'csv',
          columnMap: { ...map, layout },
          processedAt: new Date(day),
        })
        .returning();
    await add('2026-12-01', { ...MAP, amountSigned: false });
    await add('2026-12-02', SIGNED);
    const statements = readFileSync(
      new URL(
        '../drizzle/migrations/0095_statement_layouts.sql',
        import.meta.url
      ),
      'utf8'
    ).split('--> statement-breakpoint');
    const rows = () =>
      db
        .select()
        .from(statementLayouts)
        .where(eq(statementLayouts.lawFirmId, firm));
    const run = async () => {
      for (const s of statements) await db.execute(sql.raw(s));
    };
    await run();
    const [row] = await rows();
    expect(row).toMatchObject({
      layout,
      columnMap: SIGNED,
      withdrawnAt: null,
    });
    await db
      .update(statementLayouts)
      .set({ withdrawnAt: new Date() })
      .where(eq(statementLayouts.id, row.id));
    await run();
    expect(await rows()).toHaveLength(1);
    const linked = await db
      .select({ id: statementImports.layoutId })
      .from(statementImports)
      .where(eq(statementImports.lawFirmId, firm));
    expect(linked).toEqual([{ id: row.id }, { id: row.id }]);
  });
});

describe('before staff confirm', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    confirmOff();
  });

  it('they see what the answers do to the whole file', async () => {
    const firm = await newFirm();
    const rows = Array.from(
      { length: 7 },
      (_, i) => `0${i + 1}.12.26;In ${i};1${i},50`
    );
    const { id } = await upload(
      firm,
      'effect.csv',
      'Valuta;Zweck;Betrag',
      ...rows,
      '08.12.26;Out;-100,25',
      '09.12.26;Odd;5,00-',
      'soon;No day;7,00'
    );
    // Not while the question is open.
    expect(await preview(id, MAP)).toMatchObject({
      effect: null,
      refusals: [],
      questions: [{ kind: 'signed' }],
    });
    const { effect } = await preview(id, SIGNED);
    expect(effect.incoming).toMatchObject({ count: 7, total: 94.5 });
    expect(effect.incoming.rows).toHaveLength(7);
    expect(effect.incoming.rows[0]).toMatchObject({
      line: 1,
      valueDate: '2026-12-01',
      amount: 10.5,
      reference: 'In 0',
    });
    expect(effect.outgoing).toMatchObject({
      count: 1,
      total: 100.25,
      rows: [{ line: 8, amount: -100.25 }],
    });
    expect(effect.unclear).toMatchObject({
      count: 2,
      rows: [
        { line: 9, reason: expect.stringContaining('more than one way') },
        { line: 10, reason: expect.stringContaining('value date') },
      ],
    });
    // With the other answer nothing is received.
    expect(
      (await preview(id, { ...MAP, amountSigned: false })).effect.incoming.count
    ).toBe(0);
  });

  it.each([
    [
      'a balance by its heading',
      'Valuta;Zweck;Betrag;Saldo',
      ['100,00;1.100,00', '-50,00;1.050,00'],
      'Saldo',
      'running balance',
    ],
    [
      'a balance by its values',
      'Valuta;Zweck;Umsatz;Endwert',
      ['100,00;1.100,00', '-50,00;1.050,00', '20,00;1.070,00'],
      'Endwert',
      'running balance',
    ],
    [
      'the same, newest row first',
      'Valuta;Zweck;Umsatz;Endwert',
      ['20,00;1.070,00', '-50,00;1.050,00', '100,00;1.100,00'],
      'Endwert',
      'running balance',
    ],
    [
      'a balance next to two columns',
      'Valuta;Zweck;Soll;Haben;Endwert',
      [';100,00;1.100,00', '50,00;;1.050,00', ';20,00;1.070,00'],
      'Endwert',
      'running balance',
    ],
    [
      'outgoing by its heading',
      'Valuta;Zweck;Zu Lasten;Zu Gunsten',
      ['30,00;', ';40,00'],
      'Zu Lasten',
      'holds outgoing payments',
    ],
    [
      'only incoming next to a debit column',
      'Valuta;Zweck;Betrag;Lastschriftbetrag',
      ['100,00;', '200,00;200,00'],
      'Betrag',
      'No row of this file would count as outgoing',
    ],
  ])('refuses %s', async (_name, head, values, amount, why) => {
    const firm = await newFirm();
    const c = await newCase(firm);
    const { id } = await upload(
      firm,
      'refused.csv',
      head,
      ...values.map((v, i) => `0${i + 1}.12.26;${c.text};${v}`)
    );
    const map = { ...SIGNED, amount };
    expect((await preview(id, map)).refusals).toEqual([
      expect.stringContaining(why),
    ]);
    const res = await process(id, map);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({
      code: 'implausible',
      error: expect.stringContaining(why),
    });
    expect(await receipts([c.id])).toBe(0);
    const { layouts } = await json(call('manager', 'GET', '/layouts'));
    expect(layouts.some((l: any) => l.firm.id === firm)).toBe(false);
  });

  it('accepts the right columns', async () => {
    const firm = await newFirm();
    const cases = [await newCase(firm), await newCase(firm)];
    const one = await upload(
      firm,
      'only-in.csv',
      'Valuta;Zweck;Soll;Haben;Saldo',
      `01.12.26;${cases[0].text};;2.101,00;5.101,00`,
      `02.12.26;Rent ${tag};1,00;;5.100,00`
    );
    expect((await process(one.id, { ...MAP, amount: 'Haben' })).status).toBe(
      200
    );
    const two = await upload(
      firm,
      'names.csv',
      'Valuta;Zweck;Zu Lasten;Zu Gunsten',
      `02.12.26;${cases[1].text};;2.102,00`,
      `03.12.26;Out ${tag};9,00;`
    );
    expect(
      (await process(two.id, { ...MAP, amount: 'Zu Gunsten' })).status
    ).toBe(200);
    expect(await receipts(cases.map((c) => c.id))).toBe(2);
  });

  it('a file with a second table is refused, with a confirmed layout too', async () => {
    const firm = await newFirm();
    const [a, b] = [await newCase(firm), await newCase(firm)];
    const HEAD = 'Valuta;Zweck;Soll;Haben';
    const { id } = await upload(
      firm,
      'ok.csv',
      HEAD,
      `01.12.26;${a.text};;2.201,00`,
      `01.12.26;Fee ${tag};1,00;`
    );
    await process(id, { ...MAP, amount: 'Haben' });
    for (const [i, again] of ['Valuta;Zweck;Haben;Soll', HEAD].entries()) {
      const bad = await upload(
        firm,
        `twice-${i}.csv`,
        HEAD,
        `02.12.26;Rent ${tag} ${i};5,00;`,
        again,
        `03.12.26;${b.text};;2.202,00`
      );
      expect(bad.state).toBe('failed');
      const { statement } = await json(
        call('case_manager', 'GET', `/statements/${bad.id}`)
      );
      expect(statement.error).toContain('more than one table. Row 3');
    }
    expect(await receipts([b.id])).toBe(0);
  });
});

describe('undoing an upload', () => {
  beforeEach(trustFiles);

  it('undoes every booking, but none the client has signed for', async () => {
    const firm = await newFirm();
    const cases = [];
    for (let i = 0; i < 3; i++) cases.push(await newCase(firm));
    const HEAD = 'Valuta;Zweck;Betrag';
    const rows = cases.map((c, i) => `0${i + 1}.12.26;${c.text};2.30${i},00`);
    const { id } = await upload(firm, 'undo.csv', HEAD, ...rows);
    await process(id, SIGNED);
    const all = cases.map((c) => c.id);
    expect(await receipts(all)).toBe(3);
    await db
      .update(payoutReleases)
      .set({ status: 'signed', signedAt: new Date() })
      .where(eq(payoutReleases.claimId, cases[1].id));

    const undo = (who: Who, input: object) =>
      call(who, 'POST', `/statements/${id}/undo`, input);
    expect((await undo('case_manager', { reason: 'wrong' })).status).toBe(403);
    expect((await undo('manager', {})).status).toBe(400);
    const status = async () =>
      Object.fromEntries(
        (
          await db
            .select()
            .from(payoutReleases)
            .where(inArray(payoutReleases.claimId, all))
        ).map((r) => [r.claimId, r.status])
      );
    const before = await status();
    const refused = await undo('manager', { reason: 'wrong columns' });
    expect(refused.status).toBe(409);
    expect((await json(refused)).blocked).toEqual([
      expect.objectContaining({
        claimId: cases[1].id,
        blocked: expect.stringContaining('already signed'),
      }),
    ]);
    expect(await status()).toEqual(before);

    const done = await json(
      undo('manager', { reason: 'wrong columns', leaveBlocked: true })
    );
    expect(done.undone.map((b: any) => b.claimId)).toEqual([all[0], all[2]]);
    expect(done.blocked.map((b: any) => b.claimId)).toEqual([all[1]]);
    expect(await status()).toEqual({
      [all[0]]: 'cancelled',
      [all[1]]: 'signed',
      [all[2]]: 'cancelled',
    });
    // Each one is logged on its case, and the step as a whole.
    for (const [i, times] of [1, 0, 1].entries())
      expect(await logged('payout_release_cancelled', all[i])).toBe(times);
    expect(await logged('statement_bookings_undone', firm)).toBe(1);
    const { statement, lines } = await json(
      call('manager', 'GET', `/statements/${id}`)
    );
    expect(statement.counts).toMatchObject({ matched: 1, unmatched: 2 });
    expect(lines[0]).toMatchObject({
      status: 'unmatched',
      matchedCase: null,
      resolutionNote: expect.stringContaining('wrong columns'),
    });
    // The rows in another file do not book them again.
    const more = await upload(
      firm,
      'undo-again.csv',
      HEAD,
      ...rows,
      `09.12.26;Other ${tag};1,00`
    );
    expect(more.state).toBe('done');
    expect(await status()).toEqual({
      [all[0]]: 'cancelled',
      [all[1]]: 'signed',
      [all[2]]: 'cancelled',
    });
  });

  it('takes one step when nobody has signed', async () => {
    const firm = await newFirm();
    const cases = [await newCase(firm), await newCase(firm)];
    const { id } = await upload(
      firm,
      'all.csv',
      'Valuta;Zweck;Betrag',
      ...cases.map((c, i) => `0${i + 1}.12.26;${c.text};2.40${i},00`)
    );
    await process(id, SIGNED);
    const { bookings } = await json(
      call('manager', 'GET', `/statements/${id}/bookings`)
    );
    expect(bookings).toHaveLength(2);
    const input = { reason: 'wrong file' };
    // Signed before, and the client is giving a new account: blocked, and
    // nothing of the others is undone either.
    const version = (instructionVersion: number) =>
      db
        .update(payoutReleases)
        .set({ instructionVersion })
        .where(eq(payoutReleases.claimId, cases[1].id));
    await version(2);
    expect(
      (await call('manager', 'POST', `/statements/${id}/undo`, input)).status
    ).toBe(409);
    expect(await receipts(cases.map((c) => c.id))).toBe(2);
    await version(1);
    const done = await json(
      call('manager', 'POST', `/statements/${id}/undo`, input)
    );
    expect(done).toMatchObject({ success: true, blocked: [] });
    expect(done.undone).toHaveLength(2);
    // Nothing is left to undo.
    expect(
      (await call('manager', 'POST', `/statements/${id}/undo`, input)).status
    ).toBe(400);
  });
});
