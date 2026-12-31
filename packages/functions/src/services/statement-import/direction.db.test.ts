/**
 * Money that went out is never booked as received, whatever columns staff
 * chose for an earlier file.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { lawFirms, users } from '../../drizzle/schema/shared';
import { claimsTable } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import {
  fundsReceipts,
  statementImports,
} from '../../drizzle/schema/payout-queue';
import { setInvoiceProviderForTests } from '../invoicing';
import { StatementImportService } from '.';
import { listStatements } from './overview';
import { confirmLayout, trustFiles } from './test-layout';

const tag = Math.random().toString(36).slice(2, 8).toUpperCase();
let firmId = '';
let userId = '';
let n = 0;

async function newCase() {
  n++;
  const lastName = `Dd${tag}${String.fromCharCode(64 + n)}`;
  const vsnr = `${40 + n}040480D${800 + n}`;
  const lawFirmRef = `${20000 + n}-26`;
  const [c] = await db
    .insert(claimsTable)
    .values({
      userId,
      caseType: 'drv_refund',
      status: 'submitted',
      firstName: 'Test',
      lastName,
      vsnr,
      lawFirmRef,
      lawFirmId: firmId,
      handlingRoute: 'law_firm',
    })
    .returning();
  return { id: c.id, text: `AZ ${lawFirmRef} ${vsnr} Test ${lastName}` };
}
const csv = (header: string, ...rows: string[]) =>
  Buffer.from([header, ...rows].join('\n'));
const upload = (buf: Buffer) =>
  StatementImportService.importStatement({
    firmId,
    userId,
    fileName: 'konto.csv',
    buf,
  });
const booked = async (claimId: string) => [
  ...(await db
    .select()
    .from(fundsReceipts)
    .where(eq(fundsReceipts.claimId, claimId))),
  ...(await db
    .select()
    .from(payoutReleases)
    .where(eq(payoutReleases.claimId, claimId))),
];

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
  const [u] = await db
    .insert(users)
    .values({
      email: `direction-${tag}@example.com`.toLowerCase(),
      emailVerified: true,
      role: 'admin',
    })
    .returning();
  userId = u.id;
  const [f] = await db
    .insert(lawFirms)
    .values({ name: `Direction ${tag}`, active: true })
    .returning();
  firmId = f.id;
});
afterAll(() => setInvoiceProviderForTests(null));

describe('direction of a payment', () => {
  it('is read from the file again after staff chose the columns once', async () => {
    const HEAD = 'Valuta;Verwendungszweck;Zahler;Betrag;Soll/Haben';
    const [paid, out, unclear] = [
      await newCase(),
      await newCase(),
      await newCase(),
    ];
    const first = csv(HEAD, `01.12.26;ERSTE ${tag};X;1,00;H`);
    const waiting = await upload(first);
    expect(waiting.state).toBe('needs_columns');
    await StatementImportService.process(waiting.id, userId, {
      buf: first,
      columnMap: {
        valueDate: 'Valuta',
        amount: 'Betrag',
        reference: 'Verwendungszweck',
        payer: 'Zahler',
      },
    });

    // The next file is processed without asking anybody.
    const next = await upload(
      csv(
        HEAD,
        `02.12.26;AUSZAHLUNG ${out.text};X;5.000,00;S`,
        `02.12.26;ERSTATTUNG ${paid.text};DRV;4.100,00;H`,
        `02.12.26;ERSTATTUNG ${unclear.text};DRV;4.200,00;?`
      )
    );
    expect(next.state).toBe('done');
    expect(next.lines.map((l) => [l.status, l.amount])).toEqual([
      ['debit', -5000],
      ['matched', 4100],
      ['invalid', null],
    ]);
    expect(await booked(out.id)).toEqual([]);
    expect(await booked(unclear.id)).toEqual([]);
    expect(await booked(paid.id)).toHaveLength(2);

    // Staff see the unclear row and the reason; it cannot be booked.
    const row = (await StatementImportService.listReconciliation(firmId)).find(
      (l) => l.id === next.lines[2].id
    )!;
    expect(row.matchedCase).toBeNull();
    expect(row.resolutionNote).toMatch(/EUR 4200\.00 came in or went out/);
    await expect(
      StatementImportService.assign({
        lineId: row.id,
        claimId: unclear.id,
        adminId: userId,
      })
    ).rejects.toThrow(/Invalid state/);
    const seen = async () =>
      (await listStatements({ id: next.id, withTotals: true }))[0];
    expect((await seen()).check.reasons).toEqual(['1 row could not be read.']);
    await StatementImportService.dismiss({
      lineId: row.id,
      adminId: userId,
      note: 'went out',
    });
    expect(await seen()).toMatchObject({
      check: { complete: true },
      totals: { credits: 4100, booked: 4100 },
    });
  });

  it('is read from separate columns for debit and credit', async () => {
    const [inc, out] = [await newCase(), await newCase()];
    const HEAD = 'Valuta;Verwendungszweck;Zahler;Betrag;Soll;Haben';
    await confirmLayout(firmId, HEAD, {});
    const r = await upload(
      csv(
        HEAD,
        `03.12.26;${inc.text};X;4.300,00;;4.300,00`,
        `03.12.26;${out.text};X;4.400,00;4.400,00;`
      )
    );
    expect(r.state).toBe('done');
    expect(r.lines.map((l) => l.status)).toEqual(['matched', 'debit']);
    expect(await booked(out.id)).toEqual([]);
  });
});

describe('a confirmed layout', () => {
  it('is asked about again when a new column value may tell the direction', async () => {
    const HEAD = 'Valuta;Verwendungszweck;Betrag;Info';
    await confirmLayout(firmId, HEAD);
    const good = await upload(csv(HEAD, `05.12.26;F1 ${tag};1,00;Beleg 17`));
    expect(good.state).toBe('done');
    const c = await newCase();
    const next = await upload(
      csv(HEAD, `06.12.26;${c.text};4.600,00;Ausgehende Zahlung`)
    );
    expect(next).toMatchObject({
      state: 'needs_columns',
      error: expect.stringContaining(
        'Say what the column "Info" means (Ausgehende Zahlung).'
      ),
    });
    expect(await booked(c.id)).toEqual([]);
  });

  it('does not count for other columns, nor for another firm', async () => {
    const HEAD = 'Valuta;Verwendungszweck;Zahler;Betrag';
    await confirmLayout(firmId, HEAD);
    const row = `07.12.26;G1 ${tag};X;1,00`;
    const more = await upload(csv(`${HEAD};Filiale`, `${row};Mitte`));
    expect(more.state).toBe('needs_columns');
    const [other] = await db
      .insert(lawFirms)
      .values({ name: `Other ${tag}`, active: true })
      .returning();
    const theirs = await StatementImportService.importStatement({
      firmId: other.id,
      userId,
      fileName: 'konto.csv',
      buf: csv(HEAD, row),
    });
    expect(theirs.state).toBe('needs_columns');
  });
});

describe('the check against the file', () => {
  it('stays open when the parser loses rows', async () => {
    const HEAD = 'Valuta;Verwendungszweck;Zahler;Betrag';
    await confirmLayout(firmId, HEAD);
    // A stray quote swallows the rows up to the next one.
    const r = await upload(
      csv(
        HEAD,
        `04.12.26;"E1 ${tag};X;1,00`,
        `04.12.26;E2 ${tag};X;2,00`,
        `04.12.26;E3" ${tag};X;3,00`
      )
    );
    expect(r.lines).toHaveLength(1);
    const [stored] = await db
      .select()
      .from(statementImports)
      .where(eq(statementImports.id, r.id));
    expect(stored).toMatchObject({ fileRows: 3, fileTotal: '6.00' });
    const [s] = await listStatements({ id: r.id, withTotals: false });
    expect(s.check).toEqual({
      complete: false,
      reasons: [
        '2 rows of the file are missing here.',
        'The amounts of the rows do not add up to those in the file.',
      ],
    });
  });
});
