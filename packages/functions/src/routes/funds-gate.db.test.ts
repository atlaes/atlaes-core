/**
 * With `statement_import.confirm_every_file` off (funds-confirm.db.test.ts has
 * it on). A refused bank statement: only a manager can have it booked, with a
 * written reason and the figures of the file. A file that looks different
 * from the ones a saved answer was confirmed on, or whose balance does not
 * add up, is not booked on its own.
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
import { readFileSync } from 'node:fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import app from '../index';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { auditLogs, lawFirms, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimsTable } from '../drizzle/schema/claims';
import {
  fundsReceipts,
  statementLayouts,
} from '../drizzle/schema/payout-queue';
import { setInvoiceProviderForTests } from '../services/invoicing';
import { PayoutEscrowService } from '../services/payout-flow/escrow';
import { StatementImportService } from '../services/statement-import';
import { confirmOff } from '../services/statement-import/test-layout';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
type Who = 'manager' | 'case_manager';
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
let n = 0;

const call = async (who: Who, method: string, path: string, body?: unknown) => {
  const form = body instanceof FormData;
  const res = await app.request(`/api/admin/funds${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who]}`,
      ...(form ? {} : { 'Content-Type': 'application/json' }),
    },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    text,
    json: (text.startsWith('{') ? JSON.parse(text) : null) as any,
  };
};
const newFirm = async () => {
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Gate ${tag} ${++n}`, active: true })
    .returning();
  return f.id;
};
async function newCase(lawFirmId: string) {
  n++;
  const lastName = `Ga${tag}${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`;
  const vsnr = `${10 + (n % 80)}070770G${100 + n}`;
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
  return (await call('case_manager', 'POST', '/statements', form)).json as {
    id: string;
    state: string;
  };
};
const HEAD = 'Valuta;Zweck;Betrag';
const MAP = {
  valueDate: 'Valuta',
  reference: 'Zweck',
  amount: 'Betrag',
  amountSigned: true,
};
const process = (who: Who, id: string, body: object) =>
  call(who, 'POST', `/statements/${id}/process`, body);
const statement = async (id: string) =>
  (await call('manager', 'GET', `/statements/${id}`)).json.statement;
const receipts = async (...claimIds: string[]) =>
  (
    await db
      .select()
      .from(fundsReceipts)
      .where(inArray(fundsReceipts.claimId, claimIds))
  ).length;
const logged = (action: string, resourceId: string) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.action, action), eq(auditLogs.resourceId, resourceId))
    );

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
        email: `gate-${who}-${tag}@example.com`.toLowerCase(),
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

beforeEach(confirmOff);

describe('a file without an outgoing row', () => {
  it('waits for a manager each time, and the reason stays with every booking', async () => {
    const firm = await newFirm();
    const cases = [];
    for (let i = 0; i < 3; i++) cases.push(await newCase(firm));
    const { id } = await upload(
      firm,
      'in.csv',
      HEAD,
      `01.12.26;${cases[0].text};3.001,00`,
      `04.12.26;${cases[1].text};3.002,00`,
      `05.12.26;Nothing;0,00`
    );
    const { preview } = (
      await call('case_manager', 'POST', `/statements/${id}/columns`, {
        columnMap: MAP,
      })
    ).json;
    expect(preview.refusals).toEqual([
      expect.stringContaining('No row of this file would count as outgoing'),
    ]);
    expect(preview.effect).toMatchObject({
      incoming: { count: 2, total: 6003 },
      period: { from: '2026-12-01', to: '2026-12-05' },
    });

    const incoming = { count: 2, total: 6003 };
    const reason = 'Compared with the PDF: incoming only';
    const override = { reason, incoming };
    const by = (who: Who, o?: object) =>
      process(who, id, { columnMap: MAP, override: o });
    expect((await by('case_manager')).status).toBe(409);
    expect((await by('manager')).status).toBe(409);
    const byCaseManager = await by('case_manager', override);
    expect(byCaseManager.status).toBe(403);
    expect(byCaseManager.json.error).toMatch(/^Only a manager can book a file/);
    await expect(
      StatementImportService.process(id, ids.case_manager, {
        columnMap: { ...MAP, payer: null },
        override,
      })
    ).rejects.toThrow();
    expect((await by('manager', { incoming })).status).toBe(400);
    expect((await by('manager', { reason: ' ', incoming })).status).toBe(400);
    const changed = await by('manager', {
      reason,
      incoming: { count: 2, total: 6002 },
    });
    expect(changed.status).toBe(409);
    expect(changed.json.error).toContain('not the ones you confirmed');
    expect(await receipts(cases[0].id, cases[1].id)).toBe(0);
    expect(await logged('statement_refusal_overridden', firm)).toHaveLength(0);

    expect((await by('manager', override)).status).toBe(200);
    expect(await receipts(cases[0].id, cases[1].id)).toBe(2);
    const manager = `gate-manager-${tag}@example.com`.toLowerCase();
    expect((await statement(id)).override).toMatchObject({
      reason,
      by: manager,
      at: expect.any(String),
      refusals: preview.refusals,
    });
    const [log] = await logged('statement_refusal_overridden', firm);
    expect(log).toMatchObject({
      userId: ids.manager,
      details: { importId: id, reason, incoming, outgoing: { total: 0 } },
    });
    // On every booking: lists, export and the case.
    const { bookings } = (
      await call('manager', 'GET', `/statements/${id}/bookings`)
    ).json;
    expect(bookings.map((b: any) => b.override.reason)).toEqual([
      reason,
      reason,
    ]);
    const { payments } = (
      await call(
        'case_manager',
        'GET',
        `/payments?q=${cases[0].text.split(' ')[4]}`
      )
    ).json;
    expect(payments[0].overrideReason).toBe(reason);
    const csv = await call('manager', 'GET', '/payments.csv?q=in.csv');
    expect(csv.text).toContain(reason);
    const view = await PayoutEscrowService.adminView(cases[1].id);
    expect(view.releases[0].statementOverride).toMatchObject({
      reason,
      by: manager,
    });

    // The next file with the saved answer waits for a manager too.
    const next = await upload(
      firm,
      'in-2.csv',
      HEAD,
      `06.12.26;${cases[2].text};3.003,00`
    );
    expect(next.state).toBe('needs_columns');
    expect((await statement(next.id)).error).toContain('No row of this file');
    expect(await receipts(cases[2].id)).toBe(0);
  });

  it('an override of a manager does not answer an open question', async () => {
    const firm = await newFirm();
    const c = await newCase(firm);
    const { id } = await upload(
      firm,
      'q.csv',
      HEAD,
      `01.12.26;${c.text};3.101,00`
    );
    await process('manager', id, {
      columnMap: { ...MAP, amountSigned: undefined },
      override: { reason: 'go', incoming: { count: 1, total: 3101 } },
    }).catch(() => null);
    expect((await statement(id)).state).toBe('needs_columns');
    expect(await receipts(c.id)).toBe(0);
  });
});

describe('a file that differs from the confirmed ones', () => {
  it('waits for a new confirmation; both kinds are known afterwards', async () => {
    const firm = await newFirm();
    const cases = [];
    for (let i = 0; i < 5; i++) cases.push(await newCase(firm));
    const head = 'Valuta;Zweck;Betrag;Lastschriftbetrag;S/H';
    const map = { ...MAP, amountSigned: undefined };
    const file = async (i: number, ...more: string[]) =>
      upload(
        firm,
        `f${i}.csv`,
        head,
        `0${i + 1}.12.26;${cases[i].text};3.20${i},00;;H`,
        ...more
      );
    const out = (i: number) => `0${i + 1}.12.26;Out ${tag} ${i};-7,0${i};;S`;
    const first = await file(0, out(0));
    expect(
      (await process('case_manager', first.id, { columnMap: map })).status
    ).toBe(200);
    expect((await file(1, out(1))).state).toBe('done');

    // No minus any more.
    const plain = await file(2, `03.12.26;Out ${tag};7,02;;S`);
    expect(plain.state).toBe('needs_columns');
    expect((await statement(plain.id)).error).toContain(
      'No amount has a minus.'
    );
    expect(await receipts(cases[2].id)).toBe(0);
    await process('case_manager', plain.id, { columnMap: map });
    expect(await receipts(cases[2].id)).toBe(1);

    // Another mark, and a value in the debit column.
    const other = await file(3, out(3), `04.12.26;More ${tag};5,00;5,00;Soll`);
    expect((await statement(other.id)).error).toMatch(
      /"Lastschriftbetrag" has values\..*"S\/H" has new values \(soll\)/
    );
    expect(await receipts(cases[3].id)).toBe(0);

    // The kinds confirmed so far book on their own.
    expect((await file(4, `05.12.26;Out ${tag};7,04;;S`)).state).toBe('done');
    const saved = await db
      .select()
      .from(statementLayouts)
      .where(eq(statementLayouts.lawFirmId, firm));
    expect(saved).toHaveLength(1);
    expect(await logged('statement_layout_confirmed', firm)).toHaveLength(2);

    // An answer without a known kind of file is not used.
    await db
      .update(statementLayouts)
      .set({ profile: null })
      .where(eq(statementLayouts.id, saved[0].id));
    const last = await upload(
      firm,
      'last.csv',
      head,
      `06.12.26;Nobody ${tag};1,00;;H`,
      out(5)
    );
    expect(last.state).toBe('needs_columns');
  });
});

describe('the balance in the file', () => {
  const T = 'Valuta;Zweck;Betrag;Saldo';
  const good = (text: string) => [
    `01.12.26;${text};3.301,00;8.301,00`,
    `02.12.26;Rent ${tag};-300,00;8.001,00`,
    `03.12.26;Fee ${tag};-1,00;8.000,00`,
  ];

  it.each([
    ['oldest first', (t: string) => [T, ...good(t)], null],
    ['newest first', (t: string) => [T, ...good(t).reverse()], null],
    [
      'a wrong direction',
      (t: string) => [
        T,
        ...good(t).map((r) => r.replace(';-300,00', ';300,00')),
      ],
      'EUR 299.00, but the balance in the file changes by EUR -301.00: a difference of EUR 600.00',
    ],
    [
      'a missing row',
      (t: string) => [T, good(t)[0], good(t)[2]],
      'a difference of EUR 300.00',
    ],
    [
      'opening and closing balance',
      (t: string) => [
        'Anfangssaldo: 5.000,00 EUR',
        HEAD,
        `01.12.26;${t};3.301,00`,
        `02.12.26;Rent ${tag};-300,00`,
        ';Endsaldo;8.001,00',
      ],
      null,
    ],
    [
      'opening and closing balance that do not fit',
      (t: string) => [
        'Alter Kontostand vom 01.12.2026: 5.000,00 EUR',
        'Neuer Kontostand vom 02.12.2026: 8.601,00 EUR',
        HEAD,
        `01.12.26;${t};3.301,00`,
        `02.12.26;Rent ${tag};-300,00`,
      ],
      'a difference of EUR 600.00',
    ],
  ])('%s', async (_name, rows, difference) => {
    const firm = await newFirm();
    const c = await newCase(firm);
    const { id } = await upload(firm, 'balance.csv', ...rows(c.text));
    const res = await process('case_manager', id, { columnMap: MAP });
    if (difference) {
      expect(res.status).toBe(409);
      expect(res.json.error).toContain(difference);
      // A saved right answer does not help the next wrong file.
      expect((await statement(id)).error).toContain(difference);
    } else expect(res).toMatchObject({ status: 200 });
    expect(await receipts(c.id)).toBe(difference ? 0 : 1);
  });
});

it('migration 0096 can run twice', async () => {
  const file = readFileSync(
    new URL(
      '../drizzle/migrations/0096_statement_overrides.sql',
      import.meta.url
    ),
    'utf8'
  );
  for (const statement of file.split('--> statement-breakpoint'))
    await db.execute(sql.raw(statement));
  const { statements } = (await call('manager', 'GET', '/statements')).json;
  expect(
    statements.filter((s: any) => s.firm.name.includes(tag) && s.override)
  ).toHaveLength(1);
});
