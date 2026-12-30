/**
 * `statement_import.confirm_every_file` is on: nothing of a bank statement is
 * booked before a person confirmed its summary. A manager for the first file
 * of a layout and for one that differs or is refused, a case manager for one
 * like those a manager confirmed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import app from '../index';
import { db } from '../utils/db';
import * as s3 from '../utils/s3';
import { AuthService } from '../utils/auth';
import { auditLogs, lawFirms, users } from '../drizzle/schema/shared';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { staffRoles } from '../drizzle/schema/staff-roles';
import { claimsTable } from '../drizzle/schema/claims';
import {
  fundsReceipts,
  statementLayouts,
} from '../drizzle/schema/payout-queue';
import { setInvoiceProviderForTests } from '../services/invoicing';
import { clearOpsSettingsCache } from '../services/ops-settings';
import { StatementImportService } from '../services/statement-import';
import { misfits } from '../services/statement-import/gate';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
const ROLES = ['manager', 'case_manager', 'caller'] as const;
type Who = (typeof ROLES)[number];
const ids = {} as Record<Who, string>;
const tokens = {} as Record<Who, string>;
/** Per stored file, as the download would give it back. */
const files = new Map<string, Buffer>();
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
  return { status: res.status, json: (await res.json()) as any };
};
const newFirm = async () => {
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Confirm ${tag} ${++n}`, active: true })
    .returning();
  return f.id;
};
async function newCase(lawFirmId: string) {
  n++;
  const lastName = `Co${tag}${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(65 + Math.floor(n / 26))}`;
  const vsnr = `${10 + (n % 80)}080880C${100 + n}`;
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
  const form = new FormData();
  form.append('firmId', firmId);
  form.append('file', new File([text], name));
  const { json } = await call('case_manager', 'POST', '/statements', form);
  files.set(json.id, Buffer.from(text));
  return json as { id: string; state: string; repeat: boolean };
};
const HEAD = 'Valuta;Zweck;Betrag;Saldo';
const MAP = {
  valueDate: 'Valuta',
  reference: 'Zweck',
  amount: 'Betrag',
  amountSigned: true,
};
const see = async (id: string, columnMap: object = MAP) =>
  (
    await call('case_manager', 'POST', `/statements/${id}/columns`, {
      columnMap,
    })
  ).json.preview;
const confirm = (who: Who, id: string, body: object) =>
  call(who, 'POST', `/statements/${id}/process`, body);
const receipts = async (...claimIds: string[]) =>
  (
    await db
      .select()
      .from(fundsReceipts)
      .where(inArray(fundsReceipts.claimId, claimIds))
  ).length;
const good = (text: string, i = 1) => [
  HEAD,
  `01.12.26;${text};4.00${i},00;9.00${i},00`,
  `02.12.26;Rent ${i} ${tag};-7,00;8.99${i + 3},00`,
];

beforeAll(async () => {
  setInvoiceProviderForTests({
    name: 'none',
    createInvoice: async () => ({
      status: 'pending',
      providerId: null,
      invoiceNumber: null,
    }),
  } as never);
  vi.spyOn(s3, 'downloadFile').mockImplementation(async (key: string) => {
    const id = [...files.keys()].find((k) => key.includes(k));
    return files.get(id!)!;
  });
  for (const who of ROLES) {
    const [u] = await db
      .insert(users)
      .values({
        email: `confirm-${who}-${tag}@example.com`.toLowerCase(),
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
afterAll(async () => {
  vi.restoreAllMocks();
  setInvoiceProviderForTests(null);
  await db.delete(opsSettings).where(eq(opsSettings.key, 'statement_import'));
  clearOpsSettingsCache();
});

describe('confirming a bank statement', () => {
  it('shows a summary and books only what was confirmed', async () => {
    const firm = await newFirm();
    const [a, b, c] = [
      await newCase(firm),
      await newCase(firm),
      await newCase(firm),
    ];
    const { id, state } = await upload(
      firm,
      'first.csv',
      ...good(a.text),
      ';Summe;-9,00;'
    );
    expect(state).toBe('needs_columns');
    const p = await see(id);
    expect(p.effect).toMatchObject({
      incoming: {
        count: 1,
        total: 4001,
        rows: [
          { valueDate: '2026-12-01', written: '4.001,00', reference: a.text },
        ],
      },
      outgoing: { count: 1, total: 7, rows: [{ written: '-7,00' }] },
      unclear: {
        count: 1,
        reasons: [{ count: 1, reason: expect.stringContaining('value date') }],
      },
    });
    // The oldest row has no balance before it.
    expect(p.summary).toMatchObject({
      confirmBy: 'manager',
      balance: {
        status: 'not_checked',
        text: expect.stringContaining('oldest row'),
      },
      why: [
        expect.stringContaining('first file'),
        expect.stringContaining('balance could not be checked'),
      ],
    });

    const hash = p.summary.hash;
    const send = (who: Who, more: object = {}) =>
      confirm(who, id, { columnMap: MAP, confirm: hash, ...more });
    expect((await send('caller')).status).toBe(403);
    const refused = await send('case_manager');
    expect(refused.status).toBe(403);
    // Nothing is booked yet, so it is not about money that moves.
    expect(refused.json.error).toContain(
      'Only a manager can confirm this bank statement.'
    );
    expect(refused.json.error).not.toMatch(/already booked|reassign/);
    for (const who of ['caller', 'case_manager'] as const)
      await expect(
        StatementImportService.process(id, ids[who], {
          columnMap: { ...MAP, payer: null },
          confirm: hash,
        })
      ).rejects.toMatchObject({ status: 403 });
    // Without a summary, with another one, with other answers, another file.
    expect((await send('manager', { confirm: undefined })).status).toBe(409);
    expect((await send('manager', { confirm: 'a'.repeat(64) })).status).toBe(
      409
    );
    expect((await send('manager', { confirm: 'yes' })).status).toBe(400);
    const other = await send('manager', {
      columnMap: { ...MAP, payer: 'Zweck' },
    });
    expect(other.status).toBe(409);
    expect(other.json.error).toContain('not the ones of the summary');
    const file = files.get(id)!;
    files.set(id, Buffer.from(file.toString().replace('4.001,00', '4.002,00')));
    expect((await send('manager', {})).status).toBe(409);
    files.set(id, file);
    expect(await receipts(a.id)).toBe(0);

    expect((await send('manager')).status).toBe(200);
    expect(await receipts(a.id)).toBe(1);
    const { statement } = (await call('manager', 'GET', `/statements/${id}`))
      .json;
    expect(statement).toMatchObject({
      state: 'done',
      confirmed: {
        by: `confirm-manager-${tag}@example.com`.toLowerCase(),
        at: expect.any(String),
      },
      counts: { matched: 1, debit: 1, invalid: 1 },
      override: null,
    });
    const log = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'statement_confirmed'),
          eq(auditLogs.resourceId, firm)
        )
      );
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      userId: ids.manager,
      details: { importId: id, summary: hash, incoming: { total: 4001 } },
    });
    // Twice changes nothing; the file again is the same upload.
    expect((await send('manager')).status).toBe(200);
    expect(
      (await upload(firm, 'x.csv', ...file.toString().split('\n'))).repeat
    ).toBe(true);
    expect(await receipts(a.id)).toBe(1);

    // The next one waits as well. Its balance is not checked: a manager.
    const open = await upload(firm, 'open.csv', ...good(b.text, 2));
    const unchecked = (await see(open.id)).summary;
    expect(unchecked).toMatchObject({
      confirmBy: 'manager',
      why: ['The balance could not be checked.'],
    });
    expect(
      (
        await confirm('case_manager', open.id, {
          columnMap: MAP,
          confirm: unchecked.hash,
        })
      ).status
    ).toBe(403);
    // With an opening balance it matches, and a case manager may confirm it.
    const two = await upload(
      firm,
      'second.csv',
      'Anfangssaldo: 5.000,00 EUR',
      ...good(b.text, 2)
    );
    expect(two.state).toBe('needs_columns');
    expect(await receipts(b.id)).toBe(0);
    const next = await see(two.id);
    expect(next.summary).toMatchObject({ confirmBy: 'staff', why: [] });
    const body = { columnMap: MAP, confirm: next.summary.hash };
    expect((await confirm('caller', two.id, body)).status).toBe(403);
    expect((await confirm('case_manager', two.id, body)).status).toBe(200);
    expect(await receipts(b.id)).toBe(1);

    // Withdrawn after the screen was opened: the old summary is void.
    const three = await upload(firm, 'third.csv', ...good(c.text, 3));
    const old = (await see(three.id)).summary;
    const [layout] = await db
      .select()
      .from(statementLayouts)
      .where(eq(statementLayouts.lawFirmId, firm));
    expect(layout.managerConfirmed).toBe(true);
    await call('manager', 'POST', `/layouts/${layout.id}/withdraw`, {
      reason: 'wrong',
    });
    const late = { columnMap: MAP, confirm: old.hash };
    expect((await confirm('case_manager', three.id, late)).status).toBe(403);
    expect((await confirm('manager', three.id, late)).status).toBe(409);
    expect(await receipts(c.id)).toBe(0);
  });

  it('lists every row, also an outgoing one in row 8', async () => {
    const firm = await newFirm();
    const rows = Array.from(
      { length: 7 },
      (_, i) => `0${i + 1}.12.26;In ${i} ${tag};Payer ${i};1.00${i},00;E`
    );
    const file = (...more: string[]) => [
      'Valuta;Zweck;Zahler;Betrag;Code',
      ...rows,
      ...more,
      `09.12.26;Fee ${tag};Bank;-3,50;A`,
      ...Array.from({ length: 6 }, () => ';Summe;;1,00;'),
    ];
    const out = `08.12.26;To client ${tag};Client;3.100,00;A`;
    const map = { ...MAP, payer: 'Zahler', meanings: { Code: 'none' } };
    const { id } = await upload(firm, 'eight.csv', ...file(out));
    const { effect, summary } = await see(id, map);
    expect(effect.incoming).toMatchObject({ count: 8, total: 10121 });
    expect(effect.incoming.rows.map((r: any) => r.line)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(effect.incoming.rows[7]).toEqual({
      line: 8,
      valueDate: '2026-12-08',
      amount: 3100,
      written: '3.100,00',
      reference: `To client ${tag}`,
      payer: 'Client',
      other: 'Code: A',
      reason: null,
    });
    expect(effect.outgoing.rows).toHaveLength(1);
    expect(effect.unclear.rows).toHaveLength(6);

    // Any listed value that changes makes another summary.
    const stored = files.get(id)!;
    const hashes = new Set([summary.hash]);
    const changes: [string, string][] = [
      ['08.12.26', '07.12.26'],
      ['3.100,00', '3.100,01'],
      ['To client', 'To customer'],
      [';Client;', ';Clienta;'],
      ['3.100,00;A', '3.100,00;B'],
      ['-3,50', '-3,51'],
      ['Fee', 'Fees'],
      [';Summe;;1,00;', ';Summen;;1,00;'],
    ];
    for (const [from, to] of changes) {
      expect(stored.toString()).toContain(from);
      files.set(id, Buffer.from(stored.toString().replace(from, to)));
      hashes.add((await see(id, map)).summary.hash);
      const old = { columnMap: map, confirm: summary.hash };
      expect((await confirm('manager', id, old)).status, to).toBe(409);
    }
    expect(hashes.size).toBe(changes.length + 1);
    files.set(id, stored);
    expect((await see(id, map)).summary.hash).toBe(summary.hash);

    // The same rows at another firm are another summary.
    const twin = await upload(await newFirm(), 'eight.csv', ...file(out));
    expect((await see(twin.id, map)).summary.hash).not.toBe(summary.hash);
  });

  it('a file that lost something, or is refused, is one for a manager', async () => {
    const firm = await newFirm();
    const cases = [];
    for (let i = 0; i < 7; i++) cases.push(await newCase(firm));
    const head = 'Valuta;Zweck;Betrag;S/H;Saldo';
    const map = { ...MAP, amountSigned: undefined };
    const rows = (i: number) => [
      head,
      `01.12.26;${cases[i].text};4.10${i},00;H;9.000,00`,
      `02.12.26;Rent ${i} ${tag};7,00;S;8.993,00`,
    ];
    const first = await upload(firm, 'a0.csv', ...rows(0));
    const { summary } = await see(first.id, map);
    expect(
      (
        await confirm('manager', first.id, {
          columnMap: map,
          confirm: summary.hash,
        })
      ).status
    ).toBe(200);

    const changed: [string, (row: string) => string, RegExp][] = [
      ['balance', (r) => r.replace(/;[^;]*$/, ';'), /no balance/],
      [
        'decimals',
        (r) => r.replace(/(\d)\.(\d{3}),/g, '$1,$2.').replace(/,00/g, '.00'),
        /decimals/,
      ],
      ['minus', (r) => r.replace(';7,00;', ';-7,00;'), /have a minus/],
    ];
    for (const [i, [name, change, why]] of changed.entries()) {
      const [h, ...data] = rows(i + 1);
      const { id } = await upload(firm, `${name}.csv`, h, ...data.map(change));
      const p = await see(id, map);
      expect(p.summary.confirmBy, name).toBe('manager');
      expect(p.summary.why.join(' '), name).toMatch(why);
      const body = { columnMap: map, confirm: p.summary.hash };
      expect((await confirm('case_manager', id, body)).status).toBe(403);
      expect(await receipts(cases[i + 1].id)).toBe(0);
    }

    // The balance disagrees: also with the hash only with a reason.
    const bad = await upload(
      firm,
      'bad.csv',
      ...rows(5).map((r) => r.replace('8.993,00', '9.007,00'))
    );
    const p = await see(bad.id, map);
    expect(p.summary.balance).toMatchObject({
      status: 'differs',
      text: expect.stringContaining('a difference of EUR 14.00'),
    });
    const body = { columnMap: map, confirm: p.summary.hash };
    expect((await confirm('manager', bad.id, body)).status).toBe(409);
    expect(await receipts(cases[5].id)).toBe(0);
    const incoming = { count: 1, total: 4105 };
    const reason = 'Typing error of the bank';
    const done = await confirm('manager', bad.id, {
      ...body,
      override: { reason, incoming },
    });
    expect(done.status).toBe(200);
    expect(await receipts(cases[5].id)).toBe(1);
  });

  it('says that the balance matches only when it covers every row', async () => {
    const firm = await newFirm();
    const c = await newCase(firm);
    const balance = async (...rows: string[]) => {
      const { id } = await upload(firm, `b${++n}.csv`, ...rows);
      return (await see(id)).summary.balance;
    };
    const [h, one, two] = good(c.text);
    const opening = 'Anfangssaldo: 5.000,00 EUR';
    expect(await balance(opening, h, one, two)).toEqual({
      status: 'matches',
      text: null,
    });
    // Newest first, and the closing balance written twice.
    expect(
      await balance(
        opening,
        'Endsaldo: 8.994,00',
        h,
        two,
        one,
        ';Endsaldo;;8.994,00'
      )
    ).toMatchObject({ status: 'matches' });
    // The oldest row could be the wrong one.
    expect(await balance(h, one, two)).toMatchObject({ status: 'not_checked' });
    expect(await balance(h, two, one)).toMatchObject({ status: 'not_checked' });
    // Only the last row has a balance.
    expect(await balance(h, one.replace('9.001,00', ''), two)).toMatchObject({
      status: 'not_checked',
    });
    // An unclear row could hide a wrong one.
    expect(
      await balance(opening, h, one, two.replace('-7,00', '(7,00)'))
    ).toMatchObject({ status: 'not_checked' });
    expect(
      await balance(
        opening,
        h,
        one,
        two.replace('-7,00', '7,00'),
        `03.12.26;Odd ${tag};(14,00);`,
        ';Endsaldo;;8.994,00'
      )
    ).toMatchObject({ status: 'differs' });
  });

  it('the setting relaxes it: a known layout books on its own', async () => {
    const firm = await newFirm();
    const [a, b, c] = [
      await newCase(firm),
      await newCase(firm),
      await newCase(firm),
    ];
    const set = async (on: boolean) => {
      await db
        .insert(opsSettings)
        .values({ key: 'statement_import', value: { confirm_every_file: on } })
        .onConflictDoUpdate({
          target: opsSettings.key,
          set: { value: { confirm_every_file: on } },
        });
      clearOpsSettingsCache();
    };
    await set(false);
    const first = await upload(firm, 's1.csv', ...good(a.text, 4));
    expect(first.state).toBe('needs_columns');
    await confirm('case_manager', first.id, { columnMap: MAP });
    expect(await receipts(a.id)).toBe(1);
    expect((await upload(firm, 's2.csv', ...good(b.text, 5))).state).toBe(
      'done'
    );
    expect(await receipts(b.id)).toBe(1);

    // On again: what a case manager confirmed is not a manager's word.
    await set(true);
    const third = await upload(firm, 's3.csv', ...good(c.text, 6));
    expect(third.state).toBe('needs_columns');
    expect((await see(third.id)).summary).toMatchObject({
      confirmBy: 'manager',
      why: [
        expect.stringContaining('No manager'),
        expect.stringContaining('balance could not be checked'),
      ],
    });
    expect(await receipts(c.id)).toBe(0);
  });
});

it('losing something is a difference', () => {
  const f = (...x: string[]) => JSON.stringify(x);
  const saved = [f('suffix', 'S/H'), f('rule', 'suffix'), f('balance', 'yes')];
  expect(misfits(saved, saved)).toEqual([]);
  expect(
    misfits(saved, [
      f('suffix', 'none'),
      f('rule', 'signed'),
      f('balance', 'no'),
    ])
  ).toHaveLength(3);
});
